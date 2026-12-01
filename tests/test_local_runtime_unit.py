"""Contract tests for the generic browser-local ASGI transport."""

from __future__ import annotations

import asyncio
import io
import json
import uuid
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, Form, UploadFile
from PIL import Image

from api.local_runtime import create_local_app, handle_asgi_request
from api.dependencies import file_registry, session_store


def _run(coro):
    return asyncio.run(coro)


def _payload(method: str, path: str, response_dir: Path, **overrides):
    payload = {
        "request_id": uuid.uuid4().hex,
        "method": method,
        "path": path,
        "query": "",
        "headers": [],
        "response_dir": str(response_dir),
    }
    payload.update(overrides)
    return payload


def _body(response: dict) -> bytes:
    path = response.get("body_path")
    if not path:
        return str(response.get("body_text") or "").encode("utf-8")
    return Path(path).read_bytes()


def test_asgi_transport_json_multipart_and_files(tmp_path: Path) -> None:
    app = FastAPI()

    @app.post("/api/echo/{item_id}")
    async def echo(
        item_id: str,
        name: str = Form(...),
        upload: UploadFile = File(...),
    ):
        data = await upload.read()
        return {"item_id": item_id, "name": name, "filename": upload.filename, "size": len(data)}

    @app.get("/api/plain")
    def plain():
        return {"ok": True}

    upload_path = tmp_path / "payload.bin"
    upload_path.write_bytes(b"\x00local-bytes\xff")
    response = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/echo/42",
                tmp_path / "responses",
                fields=[["name", "puzzle"]],
                files=[
                    {
                        "field": "upload",
                        "filename": "payload.bin",
                        "content_type": "application/octet-stream",
                        "path": str(upload_path),
                    }
                ],
            ),
        )
    )
    assert response["status"] == 200
    assert json.loads(_body(response)) == {
        "item_id": "42",
        "name": "puzzle",
        "filename": "payload.bin",
        "size": len(b"\x00local-bytes\xff"),
    }

    plain = _run(
        handle_asgi_request(
            app,
            _payload("GET", "/api/plain", tmp_path / "responses", headers=[["accept", "application/json"]]),
        )
    )
    assert plain["status"] == 200
    assert json.loads(_body(plain)) == {"ok": True}


def test_puzzle_layout_route_and_file_registry_through_transport(tmp_path: Path) -> None:
    app = create_local_app()
    session_id = session_store.create()
    matched = np.zeros((20, 30, 3), dtype=np.uint8)
    matched[:, :15] = (255, 0, 0)
    matched[:, 15:] = (0, 0, 255)
    mask = np.ones((20, 30), dtype=bool)
    preview_rgba = np.dstack([matched, np.full((20, 30), 255, dtype=np.uint8)])
    session_store.put(
        session_id,
        "preview_cache",
        {
            "matched_rgb": matched,
            "mask_solid": mask,
            "backing_mask": mask,
            "preview_rgba": preview_rgba,
        },
    )
    try:
        response = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/convert/puzzle-layout-preview",
                    tmp_path / "responses",
                    headers=[["content-type", "application/json"]],
                    body_path=None,
                    fields=[],
                    files=[],
                    body=json.dumps(
                        {
                            "session_id": session_id,
                            "params": {
                                "target_height_mm": 20.0,
                                "puzzle_style": "regular",
                                "sizing_mode": "piece_size",
                                "piece_width_mm": 10.0,
                                "piece_height_mm": 10.0,
                                "rows": 2,
                                "cols": 3,
                                "target_piece_count": 6,
                                "seed": 7,
                                "connector_style": "classic",
                                "labels_enabled": True,
                            },
                        }
                    ).encode("utf-8"),
                ),
            )
        )
        assert response["status"] == 200
        parsed = json.loads(_body(response))
        assert parsed["piece_count"] == 6
        assert parsed["overlay_url"].startswith("/api/files/")

        overlay = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    parsed["overlay_url"],
                    tmp_path / "responses",
                    headers=[["accept", "image/png"]],
                ),
            )
        )
        assert overlay["status"] == 200
        assert _body(overlay)[:8] == b"\x89PNG\r\n\x1a\n"
    finally:
        file_registry.cleanup_session(session_id)
        session_store.close(session_id)


def _png_bytes(width: int = 160, height: int = 120) -> bytes:
    image = Image.new("RGB", (width, height), (250, 250, 250))
    pixels = image.load()
    for y in range(height // 2):
        for x in range(width // 2):
            pixels[x, y] = (220, 30, 40)
            pixels[x + width // 2, y] = (250, 230, 20)
            pixels[x, y + height // 2] = (30, 90, 240)
            pixels[x + width // 2, y + height // 2] = (20, 20, 20)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _write_upload(tmp_path: Path, name: str, data: bytes) -> dict[str, str]:
    path = tmp_path / name
    path.write_bytes(data)
    return {
        "field": "image",
        "filename": name,
        "content_type": "image/png",
        "path": str(path),
    }


def _write_material_archive(root: Path, directory_name: str = "pla-basic") -> None:
    material_dir = root / directory_name
    material_dir.mkdir(parents=True, exist_ok=True)
    (material_dir / "material.json").write_text(
        json.dumps(
            {
                "material_name": "PLA Basic",
                "brand": "Bambu Lab",
                "created_at": "2025-01-01T00:00:00+00:00",
                "updated_at": "2025-01-01T00:00:00+00:00",
                "stage_a_params_file": "stage_A_parameters.json",
                "fit_summary": {
                    "colors": ["PLA Basic"],
                    "overall_validation": {"mean_delta_e": 0.5},
                },
                "material_summary": {"estimated_rgb": [120, 130, 140]},
            }
        ),
        encoding="utf-8",
    )
    (material_dir / "stage_A_parameters.json").write_text(
        json.dumps(
            {
                "meta": {"material_name": "PLA Basic", "warnings": []},
                "parameters": {
                    "channels": [
                        {
                            "color_name": "PLA Basic",
                            "E": [0.1, 0.2, 0.3],
                            "k": [1.0, 1.1, 1.2],
                        }
                    ],
                    "substrates": [
                        {"substrate_id": "white", "C0": [1.0, 1.0, 1.0]}
                    ],
                },
            }
        ),
        encoding="utf-8",
    )


def test_extractor_routes_and_files_through_transport(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    monkeypatch.setenv("LUMINA_CUSTOM_LUT_DIR", str(tmp_path / "custom_luts"))
    monkeypatch.setattr(
        "core.single_stage.material_files.MATERIALS_DIR",
        str(tmp_path / "materials"),
    )
    (tmp_path / "materials").mkdir()
    image_upload = _write_upload(tmp_path, "board.png", _png_bytes())
    session_ids: list[str] = []
    try:
        rotated = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/extractor/rotate",
                    tmp_path / "responses",
                    query="direction=cw",
                    fields=[],
                    files=[image_upload],
                ),
            )
        )
        assert rotated["status"] == 200
        rotated_body = json.loads(_body(rotated))
        assert rotated_body["width"] == 120
        assert rotated_body["height"] == 160
        assert rotated_body["preview_url"].startswith("/api/files/")

        rotated_file = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    rotated_body["preview_url"],
                    tmp_path / "responses",
                    headers=[["accept", "image/png"]],
                ),
            )
        )
        assert rotated_file["status"] == 200
        assert _body(rotated_file)[:8] == b"\x89PNG\r\n\x1a\n"

        white_balance = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/extractor/preview-wb",
                    tmp_path / "responses",
                    fields=[],
                    files=[_write_upload(tmp_path, "wb.png", _png_bytes())],
                ),
            )
        )
        assert white_balance["status"] == 200
        white_balance_body = json.loads(_body(white_balance))
        assert white_balance_body["width"] == 160
        assert white_balance_body["height"] == 120
        white_balance_file = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    white_balance_body["preview_url"],
                    tmp_path / "responses",
                    headers=[["accept", "image/png"]],
                ),
            )
        )
        assert white_balance_file["status"] == 200
        assert _body(white_balance_file)[:8] == b"\x89PNG\r\n\x1a\n"

        extract = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/extractor/extract",
                    tmp_path / "responses",
                    fields=[
                        ["workspace_session_id", "new"],
                        ["corner_points", json.dumps([[0, 0], [160, 0], [160, 120], [0, 120]])],
                        ["color_mode", "4-Color (RYBW)"],
                        ["page", "Page 1"],
                        ["eight_color_full_export", "false"],
                        ["offset_x", "0"],
                        ["offset_y", "0"],
                        ["zoom", "1.0"],
                        ["distortion", "0.0"],
                        ["vignette_correction", "false"],
                        ["auto_wb", "false"],
                    ],
                    files=[image_upload],
                ),
            )
        )
        assert extract["status"] == 200
        extracted = json.loads(_body(extract))
        session_ids.extend(
            [
                extracted["session_id"],
                *([extracted["workspace_session_id"]] if extracted.get("workspace_session_id") else []),
            ]
        )
        assert extracted["lut_download_url"].startswith("/api/files/")
        assert extracted["warp_view_url"].startswith("/api/files/")
        assert extracted["lut_preview_url"].startswith("/api/files/")
        assert len(extracted["default_palette"]) == 4

        lut_file = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    extracted["lut_download_url"],
                    tmp_path / "responses",
                    headers=[["accept", "application/json"]],
                ),
            )
        )
        assert lut_file["status"] == 200
        lut_payload = json.loads(_body(lut_file))
        assert lut_payload["color_mode"] == "4-Color (RYBW)"
        assert len(lut_payload["entries"]) == 1024

        warp_file = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    extracted["warp_view_url"],
                    tmp_path / "responses",
                ),
            )
        )
        preview_file = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    extracted["lut_preview_url"],
                    tmp_path / "responses",
                ),
            )
        )
        assert warp_file["status"] == 200 and preview_file["status"] == 200
        assert _body(warp_file)[:8] == b"\x89PNG\r\n\x1a\n"
        assert _body(preview_file)[:8] == b"\x89PNG\r\n\x1a\n"

        resolved = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/extractor/resolve-cell",
                    tmp_path / "responses",
                    headers=[["content-type", "application/json"]],
                    body=json.dumps(
                        {
                            "session_id": extracted["session_id"],
                            "x": 0.1,
                            "y": 0.1,
                            "card_index": 0,
                        }
                    ).encode("utf-8"),
                ),
            )
        )
        assert resolved["status"] == 200
        resolved_payload = json.loads(_body(resolved))
        assert resolved_payload["hex"].startswith("#")
        fixed_row_index = int(resolved_payload["cell"]["row_index"])

        manual_fix = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/extractor/manual-fix",
                    tmp_path / "responses",
                    headers=[["content-type", "application/json"]],
                    body=json.dumps(
                        {
                            "session_id": extracted["session_id"],
                            "row_index": fixed_row_index,
                            "override_color": "#123456",
                        }
                    ).encode("utf-8"),
                ),
            )
        )
        assert manual_fix["status"] == 200
        fixed = json.loads(_body(manual_fix))
        fixed_preview = _run(
            handle_asgi_request(
                app,
                _payload("GET", fixed["lut_preview_url"], tmp_path / "responses"),
            )
        )
        assert fixed_preview["status"] == 200
        assert _body(fixed_preview)[:8] == b"\x89PNG\r\n\x1a\n"

        resolved_after_fix = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/extractor/resolve-cell",
                    tmp_path / "responses",
                    headers=[["content-type", "application/json"]],
                    body=json.dumps(
                        {
                            "session_id": extracted["session_id"],
                            "x": 0.1,
                            "y": 0.1,
                            "card_index": 0,
                        }
                    ).encode("utf-8"),
                ),
            )
        )
        assert resolved_after_fix["status"] == 200
        assert json.loads(_body(resolved_after_fix))["hex"] == "#123456"

        confirmed = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/extractor/confirm-palette",
                    tmp_path / "responses",
                    headers=[["content-type", "application/json"]],
                    body=json.dumps(
                        {
                            "session_id": extracted["session_id"],
                            "manufacturer": "Bambu Lab",
                            "type": "PLA Basic",
                            "palette": extracted["default_palette"],
                        }
                    ).encode("utf-8"),
                ),
            )
        )
        assert confirmed["status"] == 200

        installed = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    f"/api/extractor/{extracted['session_id']}/install-lut",
                    tmp_path / "responses",
                ),
            )
        )
        assert installed["status"] == 200
        installed_body = json.loads(_body(installed))
        assert installed_body["name"].startswith("Custom - ")
        installed_files = list((tmp_path / "custom_luts").glob("*.json"))
        assert len(installed_files) == 1
        assert installed_files[0].read_text(encoding="utf-8")
    finally:
        for session_id in session_ids:
            file_registry.cleanup_session(session_id)
            session_store.close(session_id)


def test_material_library_list_and_file_urls_through_transport(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    materials_root = tmp_path / "materials"
    _write_material_archive(materials_root)
    monkeypatch.setattr(
        "core.single_stage.material_files.MATERIALS_DIR",
        str(materials_root),
    )
    response = _run(
        handle_asgi_request(
            app,
            _payload(
                "GET",
                "/api/extractor/gradient-card-materials",
                tmp_path / "responses",
                query="include_file_urls=true",
            ),
        )
    )
    assert response["status"] == 200
    payload = json.loads(_body(response))
    assert payload["materials"][0]["directory_name"] == "pla-basic"
    material_url = payload["materials"][0]["material_file_url"]
    stage_url = payload["materials"][0]["stage_a_params_url"]
    assert material_url.startswith("/api/files/")
    assert stage_url.startswith("/api/files/")

    material_file = _run(
        handle_asgi_request(
            app,
            _payload("GET", material_url, tmp_path / "responses"),
        )
    )
    stage_file = _run(
        handle_asgi_request(
            app,
            _payload("GET", stage_url, tmp_path / "responses"),
        )
    )
    assert material_file["status"] == 200
    assert stage_file["status"] == 200
    assert json.loads(_body(material_file))["material_name"] == "PLA Basic"
    assert json.loads(_body(stage_file))["meta"]["material_name"] == "PLA Basic"
    assert json.loads(_body(stage_file))["meta"]["material_name"] == "PLA Basic"
