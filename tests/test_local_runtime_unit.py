"""Contract tests for the generic browser-local ASGI transport."""

from __future__ import annotations

import asyncio
import io
import json
import time
import uuid
import zipfile
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI, File, Form, UploadFile
from PIL import Image, ImageDraw

from api.app import app as shared_app
from api.dependencies import (
    file_registry,
    get_file_registry,
    get_session_store,
    get_worker_pool,
    session_store,
)
from api.local_runtime import (
    DESKTOP_ONLY_DETAIL,
    create_local_app,
    handle_asgi_request,
)
from core.single_stage.kit import SingleStageSpec


@pytest.fixture(autouse=True)
def _local_runtime_dependencies():
    """Keep the local runtime on its own store, registry and inline pool.

    Other route suites install module-level dependency overrides during
    collection; the shared app would otherwise resolve the transport against
    their stores or a mocked worker pool.
    """

    app = create_local_app()
    local_pool = app.state.local_worker_pool
    previous = {
        dependency: shared_app.dependency_overrides.get(dependency)
        for dependency in (get_session_store, get_file_registry, get_worker_pool)
    }
    shared_app.dependency_overrides[get_session_store] = lambda: session_store
    shared_app.dependency_overrides[get_file_registry] = lambda: file_registry
    shared_app.dependency_overrides[get_worker_pool] = lambda: local_pool
    try:
        yield
    finally:
        for dependency, value in previous.items():
            if value is None:
                shared_app.dependency_overrides.pop(dependency, None)
            else:
                shared_app.dependency_overrides[dependency] = value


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


def test_desktop_only_routes_are_blocked_while_browser_safe_routes_run(
    tmp_path: Path,
) -> None:
    app = create_local_app()
    responses = tmp_path / "responses"
    blocked = [
        ("GET", "/api/slicer/detect", ""),
        ("POST", "/api/slicer/launch", ""),
        ("POST", "/api/slicer/custom-path/validate", ""),
        ("GET", "/api/workshop/v1/catalog", ""),
        ("GET", "/api/system/machine-registry/bed-model", "device_profile_id=fixture"),
        ("GET", "/api/system/3mf-templates", ""),
        ("DELETE", "/api/system/3mf-templates/fixture", ""),
    ]
    for method, path, query in blocked:
        response = _run(
            handle_asgi_request(
                app,
                _payload(method, path, responses, query=query),
            )
        )
        assert response["status"] == 501
        assert response["desktop_only"] is True
        assert json.loads(_body(response)) == {
            "detail": DESKTOP_ONLY_DETAIL,
            "code": "desktop_only",
        }

    for path in ("/api/health", "/api/system/slicers"):
        response = _run(
            handle_asgi_request(app, _payload("GET", path, responses))
        )
        assert response["status"] == 200, _body(response)
        assert not response.get("desktop_only")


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


def test_preview_editing_routes_through_transport(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    fixtures = Path(__file__).parent / "fixtures" / "dynamic_material_materials"
    for module in (
        "config",
        "core.single_stage.material_files",
        "core.material_lut_provider",
        "core.material_lut_synthesis",
        "core.material_cache",
    ):
        monkeypatch.setattr(f"{module}.MATERIALS_DIR", str(fixtures))
    monkeypatch.setattr("config.TEMP_DIR", str(tmp_path))
    monkeypatch.setattr("api.file_registry.TEMP_DIR", str(tmp_path))
    monkeypatch.setattr("api.preview_cache_artifacts.TEMP_DIR", str(tmp_path))
    monkeypatch.setattr("api.routers.converter.preview.TEMP_DIR", str(tmp_path))

    def json_request(method: str, path: str, value: dict | None = None, **overrides):
        return _run(
            handle_asgi_request(
                app,
                _payload(
                    method,
                    path,
                    tmp_path / "responses",
                    headers=[["content-type", "application/json"]],
                    body=None if value is None else json.dumps(value).encode("utf-8"),
                    **overrides,
                ),
            )
        )

    def preview():
        return _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/convert/preview",
                    tmp_path / "responses",
                    fields=[
                        ["source_kind", "legacy_single"],
                        ["lut_name", "__material_archive__"],
                        ["material_source", "material_archive"],
                        ["selected_materials", "white"],
                        ["selected_materials", "red"],
                        ["selected_materials", "yellow"],
                        ["selected_materials", "blue"],
                        ["material_layer_count", "5"],
                        ["material_layer_height_mm", "0.08"],
                        ["target_width_mm", "48"],
                        ["color_mode", "4-Color (RYBW)"],
                        ["quantize_colors", "16"],
                        ["modeling_mode", "high-fidelity"],
                        ["is_dark", "true"],
                    ],
                    files=[_write_upload(tmp_path, "image.png", _png_bytes())],
                ),
            )
        )

    session_ids: list[str] = []
    try:
        preview_response = preview()
        assert preview_response["status"] == 200
        created = json.loads(_body(preview_response))
        session_id = created["session_id"]
        session_ids.append(session_id)
        assert created["preview_url"].startswith("/api/files/")
        preview_file = _run(
            handle_asgi_request(
                app,
                _payload("GET", created["preview_url"], tmp_path / "responses"),
            )
        )
        assert preview_file["status"] == 200
        assert _body(preview_file)[:8] == b"\x89PNG\r\n\x1a\n"

        deadline = time.monotonic() + 60
        glb_status: dict = {}
        while time.monotonic() < deadline:
            status_response = _run(
                handle_asgi_request(
                    app,
                    _payload(
                        "GET",
                        f"/api/convert/glb-status/{session_id}",
                        tmp_path / "responses",
                    ),
                )
            )
            assert status_response["status"] == 200
            glb_status = json.loads(_body(status_response))
            if glb_status["status"] in {"ready", "error"}:
                break
            time.sleep(0.05)
        assert glb_status["status"] == "ready", glb_status
        assert glb_status["glb_url"].startswith("/api/files/")
        glb_file = _run(
            handle_asgi_request(
                app,
                _payload("GET", glb_status["glb_url"], tmp_path / "responses"),
            )
        )
        assert glb_file["status"] == 200
        assert _body(glb_file)[:4] == b"glTF"

        crop = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/convert/crop",
                    tmp_path / "responses",
                    fields=[
                        ["x", "10"],
                        ["y", "10"],
                        ["width", "80"],
                        ["height", "60"],
                    ],
                    files=[_write_upload(tmp_path, "crop.png", _png_bytes())],
                ),
            )
        )
        assert crop["status"] == 200
        cropped = json.loads(_body(crop))
        cropped_file = _run(
            handle_asgi_request(
                app,
                _payload("GET", cropped["cropped_url"], tmp_path / "responses"),
            )
        )
        assert cropped_file["status"] == 200
        assert _body(cropped_file)[:8] == b"\x89PNG\r\n\x1a\n"

        auto = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    "/api/convert/auto-detect-colors",
                    tmp_path / "responses",
                    fields=[["target_width_mm", "48"]],
                    files=[_write_upload(tmp_path, "auto.png", _png_bytes())],
                ),
            )
        )
        assert auto["status"] == 200
        assert json.loads(_body(auto))["recommended"] >= 1

        replaced = json_request(
            "POST",
            "/api/convert/replace-color",
            {
                "session_id": session_id,
                "selected_color": created["palette"][0]["matched_hex"],
                "replacement_color": "#00ff00",
            },
        )
        assert replaced["status"] == 200
        replaced_body = json.loads(_body(replaced))
        assert replaced_body["replacement_count"] == 1
        replaced_file = _run(
            handle_asgi_request(
                app,
                _payload("GET", replaced_body["preview_url"], tmp_path / "responses"),
            )
        )
        assert replaced_file["status"] == 200
        assert _body(replaced_file)[:8] == b"\x89PNG\r\n\x1a\n"

        detected = json_request(
            "POST",
            "/api/convert/region-detect",
            {"session_id": session_id, "x": 100, "y": 100},
        )
        assert detected["status"] == 200
        detected_body = json.loads(_body(detected))
        assert detected_body["pixel_count"] > 0
        region_replaced = json_request(
            "POST",
            "/api/convert/region-replace",
            {
                "session_id": session_id,
                "replacement_color": "#0000ff",
            },
        )
        assert region_replaced["status"] == 200
        assert json.loads(_body(region_replaced))["preview_url"].startswith("/api/files/")

        selection_response = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    f"/api/convert/selection/{session_id}",
                    tmp_path / "responses",
                ),
            )
        )
        assert selection_response["status"] == 200
        selection = json.loads(_body(selection_response))
        selected = json_request(
            "POST",
            "/api/convert/selection/mutate",
            {
                "session_id": session_id,
                "operation": "point-toggle",
                "base_selection_revision": selection["selection_revision"],
                "content_revision": selection["content_revision"],
                "x": 100,
                "y": 50,
            },
        )
        assert selected["status"] == 200
        selected_body = json.loads(_body(selected))
        assert selected_body["selected_component_count"] == 1
        batch_replaced = json_request(
            "POST",
            "/api/convert/region-replace-batch",
            {
                "session_id": session_id,
                "items": [
                    {
                        "click_x": 100,
                        "click_y": 50,
                        "replacement_color": "#ff00ff",
                    }
                ],
            },
        )
        assert batch_replaced["status"] == 200
        assert json.loads(_body(batch_replaced))["preview_url"].startswith(
            "/api/files/"
        )

        history = json_request(
            "POST",
            "/api/convert/replacement-history",
            {"session_id": session_id, "action": "undo"},
        )
        assert history["status"] == 200
        assert json.loads(_body(history))["can_redo"] is True

        free = json_request(
            "POST",
            "/api/convert/free-colors",
            {
                "session_id": session_id,
                "action": "toggle",
                "color_hexes": [created["palette"][0]["matched_hex"]],
            },
        )
        assert free["status"] == 200
        assert json.loads(_body(free))["free_color_set"]

        reset = json_request(
            "POST",
            "/api/convert/reset-replacements",
            {"session_id": session_id},
        )
        assert reset["status"] == 200
        assert json.loads(_body(reset))["preview_url"].startswith("/api/files/")

        gradient = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    f"/api/convert/gradient-groups/{session_id}",
                    tmp_path / "responses",
                ),
            )
        )
        assert gradient["status"] == 200
        assert json.loads(_body(gradient))["status"] in {"ok", "unavailable"}

        layers = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    f"/api/convert/layer-images/{session_id}",
                    tmp_path / "responses",
                ),
            )
        )
        assert layers["status"] == 200
        layers_body = json.loads(_body(layers))
        assert len(layers_body["layers"]) == 5
        layer_file = _run(
            handle_asgi_request(
                app,
                _payload("GET", layers_body["layers"][0]["url"], tmp_path / "responses"),
            )
        )
        assert layer_file["status"] == 200
        assert _body(layer_file)[:8] == b"\x89PNG\r\n\x1a\n"

        editor = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    f"/api/convert/editor-project/{session_id}",
                    tmp_path / "responses",
                    headers=[["accept", "application/gzip"]],
                ),
            )
        )
        assert editor["status"] == 200
        editor_bytes = _body(editor)
        assert editor_bytes[:2] == b"\x1f\x8b"
        editor_path = tmp_path / "editor.json.gz"
        editor_path.write_bytes(editor_bytes)

        fresh_preview = preview()
        assert fresh_preview["status"] == 200
        fresh = json.loads(_body(fresh_preview))
        session_ids.append(fresh["session_id"])
        restored = _run(
            handle_asgi_request(
                app,
                _payload(
                    "POST",
                    f"/api/convert/editor-project/{fresh['session_id']}/restore",
                    tmp_path / "responses",
                    fields=[["operation_id", uuid.uuid4().hex]],
                    files=[
                        {
                            "field": "file",
                            "filename": "editor.json.gz",
                            "content_type": "application/gzip",
                            "path": str(editor_path),
                        }
                    ],
                ),
            )
        )
        assert restored["status"] == 200
        restored_body = json.loads(_body(restored))
        assert restored_body["status"] == "committed"
        assert restored_body["result"]["preview_url"].startswith("/api/files/")

        cleanup = json_request(
            "POST",
            "/api/convert/cleanup-session-files",
            {"session_id": session_id, "keep_file_ids": []},
        )
        assert cleanup["status"] == 200
        assert json.loads(_body(cleanup))["status"] == "success"
        # The preview PNG is ephemeral; the editable cache and source image are
        # kept so the session can still produce fresh layer images.
        cleaned_preview = _run(
            handle_asgi_request(
                app,
                _payload("GET", created["preview_url"], tmp_path / "responses"),
            )
        )
        assert cleaned_preview["status"] == 404
        layers_after_cleanup = _run(
            handle_asgi_request(
                app,
                _payload(
                    "GET",
                    f"/api/convert/layer-images/{session_id}",
                    tmp_path / "responses",
                ),
            )
        )
        assert layers_after_cleanup["status"] == 200
        assert len(json.loads(_body(layers_after_cleanup))["layers"]) == 5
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


def _point_material_workbench_at_fixtures(monkeypatch, tmp_path: Path) -> Path:
    fixtures = Path(__file__).parent / "fixtures" / "dynamic_material_materials"
    monkeypatch.setenv("LUMINA_RUNTIME_CACHE_DIR", str(tmp_path / "cache"))
    for module in (
        "config",
        "api.routers.single_stage",
        "core.single_stage.material_files",
        "core.material_lut_synthesis",
        "core.material_cache",
    ):
        monkeypatch.setattr(f"{module}.MATERIALS_DIR", str(fixtures))
    return fixtures


def test_material_workbench_recipe_gamut_and_cache_through_transport(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    _point_material_workbench_at_fixtures(monkeypatch, tmp_path)
    materials = ["white", "red", "yellow", "blue"]

    palette = _run(
        handle_asgi_request(
            app,
            _payload(
                "GET",
                "/api/extractor/gradient-card-materials",
                tmp_path / "responses",
            ),
        )
    )
    assert palette["status"] == 200
    palette_body = json.loads(_body(palette))
    assert {item["directory_name"] for item in palette_body["materials"]} == {
        "blue",
        "red",
        "white",
        "yellow",
    }

    recipe = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/material-recipe-preview",
                tmp_path / "responses",
                headers=[["content-type", "application/json"]],
                body=json.dumps(
                    {
                        "directory_names": materials,
                        "layer_height_mm": 0.08,
                        "substrate": "white",
                    }
                ).encode("utf-8"),
            ),
        )
    )
    assert recipe["status"] == 200
    recipe_body = json.loads(_body(recipe))
    assert recipe_body["status"] == "ok"
    assert recipe_body["layer_count"] == 4
    assert len(recipe_body["layers"]) == 4
    assert recipe_body["predicted_hex"].startswith("#")
    assert len(recipe_body["predicted_rgb"]) == 3

    coverage = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/material-gamut/coverage",
                tmp_path / "responses",
                fields=[
                    ["material_directory_names", json.dumps(materials)],
                    ["layer_mode", "fixed"],
                    ["layer_count", "5"],
                    ["layer_height_mm", "0.08"],
                    ["substrate", "white"],
                    ["max_points", "128"],
                ],
            ),
        )
    )
    assert coverage["status"] == 200
    coverage_body = json.loads(_body(coverage))
    assert coverage_body["status"] == "ok"
    assert coverage_body["source"]["kind"] == "quick_sample"
    assert coverage_body["coverage"]["percent"] > 0
    assert coverage_body["color_count"] == coverage_body["coverage_stats"]["entry_count"]
    assert len(coverage_body["lab_points_3d"]) == coverage_body["coverage_stats"]["plotted_point_count"]
    assert len(coverage_body["lab_points"]) <= 128

    contributions = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/material-gamut/contributions",
                tmp_path / "responses",
                fields=[
                    ["material_directory_names", json.dumps(materials)],
                    ["layer_mode", "fixed"],
                    ["layer_count", "5"],
                    ["layer_height_mm", "0.08"],
                    ["substrate", "white"],
                ],
            ),
        )
    )
    assert contributions["status"] == 200
    contributions_body = json.loads(_body(contributions))
    assert contributions_body["status"] == "ok"
    assert [item["directory_name"] for item in contributions_body["items"]] == materials

    overview = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/material-cache/overview",
                tmp_path / "responses",
                fields=[
                    ["material_directory_names", json.dumps(materials)],
                    ["layer_mode", "fixed"],
                    ["layer_count", "5"],
                    ["layer_height_mm", "0.08"],
                    ["substrate", "white"],
                ],
            ),
        )
    )
    assert overview["status"] == 200
    overview_body = json.loads(_body(overview))
    assert overview_body["layer_mode"] == "fixed"
    assert overview_body["fixed"]["saved_runtime_budgets"] == []
    assert overview_body["dynamic"] is None

    cache_status = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/material-solver-cache/status",
                tmp_path / "responses",
                fields=[
                    ["material_directory_names", json.dumps(materials)],
                    ["layer_count", "5"],
                    ["layer_height_mm", "0.08"],
                    ["substrate", "white"],
                ],
            ),
        )
    )
    assert cache_status["status"] == 200
    cache_status_body = json.loads(_body(cache_status))
    assert cache_status_body["cached"] is False
    assert cache_status_body["entry"] is None
    assert cache_status_body["palette_hash"]

    runtime_status = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/material-solver-runtime/status",
                tmp_path / "responses",
                fields=[
                    ["material_directory_names", json.dumps(materials)],
                    ["layer_count", "5"],
                    ["layer_height_mm", "0.08"],
                    ["substrate", "white"],
                ],
            ),
        )
    )
    assert runtime_status["status"] == 200
    assert json.loads(_body(runtime_status))["cached"] is False


def test_material_swatch_reports_the_native_writer_error_through_transport(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    _point_material_workbench_at_fixtures(monkeypatch, tmp_path)

    def _missing_native_writer():
        raise ModuleNotFoundError("No module named 'neroued_3mf'")

    monkeypatch.setattr(
        "utils.bambu_3mf_writer._get_n3mf",
        _missing_native_writer,
    )
    response = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/generate-material-swatch",
                tmp_path / "responses",
                headers=[["content-type", "application/json"]],
                body=json.dumps(
                    {
                        "recipes": [
                            {
                                "directory_names": ["white", "red", "yellow", "blue"],
                                "result_hex": "#667363",
                                "layer_height_mm": 0.08,
                                "substrate": "white",
                            }
                        ],
                        "block_size_mm": 15,
                        "gap_mm": 2,
                        "cols": 0,
                        "structure_mode": "Single-sided",
                        "printer_id": "bambu-h2d",
                        "slicer": "BambuStudio",
                        "nozzle_size": "0.4",
                    }
                ).encode("utf-8"),
            ),
        )
    )
    assert response["status"] == 500
    body = json.loads(_body(response))
    assert "neroued_3mf" in body["detail"]
    assert "download_url" not in body


def _colorchecker_chart_bytes() -> bytes:
    from core.colorchecker.reference import load_reference_patches

    patches = load_reference_patches()
    cell_w, cell_h, gap, margin = 120, 100, 8, 40
    cols, rows = 6, 4
    width = margin * 2 + cols * cell_w + (cols - 1) * gap
    height = margin * 2 + rows * cell_h + (rows - 1) * gap
    image = Image.new("RGB", (width, height), (245, 245, 245))
    draw = ImageDraw.Draw(image)
    for index, patch in enumerate(patches):
        row, col = divmod(index, cols)
        left = margin + col * (cell_w + gap)
        top = margin + row * (cell_h + gap)
        color = tuple(int(value) for value in patch["sRGB"])
        draw.rectangle(
            [left, top, left + cell_w - 1, top + cell_h - 1],
            fill=color,
            outline=(0, 0, 0),
            width=10,
        )
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def test_colorchecker_routes_and_previews_through_transport(tmp_path: Path) -> None:
    app = create_local_app()
    chart = tmp_path / "colorchecker-chart.png"
    chart.write_bytes(_colorchecker_chart_bytes())

    references = _run(
        handle_asgi_request(
            app,
            _payload("GET", "/api/extractor/colorchecker-references", tmp_path / "responses"),
        )
    )
    assert references["status"] == 200
    references_body = json.loads(_body(references))
    assert references_body["defaultReferenceId"] == "dafan"
    assert any(item["id"] == "dafan" for item in references_body["references"])

    source = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/system/preview-resources",
                tmp_path / "responses",
                fields=[["context", "colorchecker"]],
                files=[
                    {
                        "field": "file",
                        "filename": "chart.png",
                        "content_type": "image/png",
                        "path": str(chart),
                    }
                ],
            ),
        )
    )
    assert source["status"] == 200
    source_body = json.loads(_body(source))
    source_id = source_body["resource_id"]
    assert source_body["source_type"] == "standard"
    assert source_body["full_width"] == 840
    assert source_body["full_height"] == 504
    assert source_body["preview_url"].startswith("/api/files/")

    source_preview = _run(
        handle_asgi_request(
            app,
            _payload("GET", source_body["preview_url"], tmp_path / "responses"),
        )
    )
    assert source_preview["status"] == 200
    assert _body(source_preview)[:2] == b"\xff\xd8"

    detect = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/colorchecker-detect-chart",
                tmp_path / "responses",
                fields=[
                    ["colorchecker_source_file_id", source_id],
                    ["patch_layout", "4x6"],
                    ["reference_id", "dafan"],
                ],
            ),
        )
    )
    assert detect["status"] == 200
    detect_body = json.loads(_body(detect))
    assert detect_body["detected"] is True
    assert detect_body["mode"] == "auto"
    assert detect_body["patchOrientation"] == "normal"
    assert int(detect_body["candidateCount"]) > 0
    corners = [[point["x"], point["y"]] for point in detect_body["corners"]]
    assert len(corners) == 4

    warp = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/colorchecker-warp-preview",
                tmp_path / "responses",
                fields=[
                    ["colorchecker_source_file_id", source_id],
                    ["corner_points", json.dumps(corners)],
                    ["corner_points_width", str(source_body["preview_width"])],
                    ["corner_points_height", str(source_body["preview_height"])],
                    ["patch_layout", "4x6"],
                    ["patch_orientation", detect_body["patchOrientation"]],
                ],
            ),
        )
    )
    assert warp["status"] == 200
    warp_body = json.loads(_body(warp))
    assert warp_body["preview_url"].startswith("/api/files/")
    assert len(warp_body["auto_patch_points"]) == 24

    warp_preview = _run(
        handle_asgi_request(
            app,
            _payload("GET", warp_body["preview_url"], tmp_path / "responses"),
        )
    )
    assert warp_preview["status"] == 200
    assert _body(warp_preview)[:4] == b"\x89PNG"

    calibrate = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/colorchecker-calibrate",
                tmp_path / "responses",
                fields=[
                    ["colorchecker_source_file_id", source_id],
                    ["corner_points", json.dumps(corners)],
                    ["corner_points_width", str(source_body["preview_width"])],
                    ["corner_points_height", str(source_body["preview_height"])],
                    ["patch_points", json.dumps(warp_body["auto_patch_points"])],
                    ["patch_layout", "4x6"],
                    ["patch_orientation", detect_body["patchOrientation"]],
                    ["reference_id", "dafan"],
                ],
            ),
        )
    )
    assert calibrate["status"] == 200
    calibrate_body = json.loads(_body(calibrate))
    assert calibrate_body["calibrated_preview_url"].startswith("/api/files/")
    assert calibrate_body["overlay_url"].startswith("/api/files/")
    summary = calibrate_body["display_summary"]
    assert set(summary["deltaE00"]) == {"mean", "median", "p95", "max"}
    assert len(summary["luminanceCurve"]) == 24
    assert summary["deltaE00"]["mean"] < 3.0

    for path in (
        calibrate_body["calibrated_preview_url"],
        calibrate_body["overlay_url"],
    ):
        preview = _run(
            handle_asgi_request(
                app,
                _payload("GET", path, tmp_path / "responses"),
            )
        )
        assert preview["status"] == 200
        assert _body(preview)[:2] == b"\xff\xd8"

    full_id = calibrate_body["calibrated_full_file_id"]
    private_full = _run(
        handle_asgi_request(
            app,
            _payload("GET", f"/api/files/{full_id}", tmp_path / "responses"),
        )
    )
    assert private_full["status"] == 404

    confirm = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/colorchecker-confirm",
                tmp_path / "responses",
                fields=[
                    ["file_id", full_id],
                    ["preview_file_id", calibrate_body["calibrated_preview_file_id"]],
                ],
            ),
        )
    )
    assert confirm["status"] == 200
    confirm_body = json.loads(_body(confirm))
    assert confirm_body["confirmed"] is True
    assert confirm_body["calibrated_preview_url"].startswith("/api/files/")

    released_full = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/colorchecker-release",
                tmp_path / "responses",
                fields=[["file_id", full_id]],
            ),
        )
    )
    assert released_full["status"] == 200
    released_source = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/colorchecker-release",
                tmp_path / "responses",
                fields=[["file_id", source_id]],
            ),
        )
    )
    assert released_source["status"] == 200


def test_calibration_native_writer_error_is_visible_through_transport(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    monkeypatch.setattr(
        "api.routers.calibration.validate_export_device_selection",
        lambda **_kwargs: None,
    )

    def _missing_native_writer(**_kwargs):
        raise ModuleNotFoundError("No module named 'neroued_3mf'")

    monkeypatch.setattr(
        "api.routers.calibration.generate_calibration_board",
        _missing_native_writer,
    )
    response = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/calibration/generate",
                tmp_path / "responses",
                headers=[["content-type", "application/json"]],
                body=json.dumps(
                    {
                        "color_mode": "4-Color (RYBW)",
                        "block_size": 5,
                        "gap": 0.84,
                        "backing_thickness": 1.2,
                    }
                ).encode("utf-8"),
            ),
        )
    )
    assert response["status"] == 500
    body = json.loads(_body(response))
    assert body["detail"] == "ModuleNotFoundError: No module named 'neroued_3mf'"
    assert "download_url" not in body
    assert "preview_url" not in body


def _linear_to_srgb_uint8(arr: np.ndarray) -> np.ndarray:
    clipped = np.clip(arr.astype(np.float64), 0.0, 1.0)
    srgb = np.where(
        clipped <= 0.0031308,
        12.92 * clipped,
        1.055 * np.power(clipped, 1.0 / 2.4) - 0.055,
    )
    return np.clip(np.round(srgb * 255.0), 0, 255).astype(np.uint8)


def _gradient_card_spec() -> SingleStageSpec:
    return SingleStageSpec(
        grid_cols=3,
        grid_rows=2,
        block_mm=10.0,
        gap_mm=0.0,
        margin_mm=0.0,
        pixel_mm=1.0,
        layer_height_mm=0.1,
        base_mm=1.0,
        max_step_layers=6,
        step_layers=(0, 1, 2, 3, 4, 6),
        shrink_xy_mm=0.0,
    )


def _write_gradient_card_manifest(zip_path: Path, spec: SingleStageSpec) -> None:
    manifest = {
        "schema_version": "1.0",
        "workflow": "single-stage-kit",
        "material_default": "PLA Basic",
        "substrate_id": "white",
        "substrate_display_name": "White",
        "spec": {
            "grid_cols": spec.grid_cols,
            "grid_rows": spec.grid_rows,
            "block_mm": spec.block_mm,
            "gap_mm": spec.gap_mm,
            "margin_mm": spec.margin_mm,
            "pixel_mm": spec.pixel_mm,
            "layer_height_mm": spec.layer_height_mm,
            "base_mm": spec.base_mm,
            "max_step_layers": spec.max_step_layers,
            "step_layers": list(spec.step_layers),
            "shrink_xy_mm": spec.shrink_xy_mm,
        },
    }
    with zipfile.ZipFile(zip_path, "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))


def _build_gradient_card_capture(
    spec: SingleStageSpec,
    substrate_linear: np.ndarray,
    e_linear: np.ndarray,
    k_linear: np.ndarray,
) -> np.ndarray:
    pixels_per_mm = 20
    width = int(round(spec.board_width_mm * pixels_per_mm))
    height = int(round(spec.board_height_mm * pixels_per_mm))
    image = np.tile(
        _linear_to_srgb_uint8(substrate_linear.reshape(1, 3)),
        (height, width, 1),
    )
    step_matrix = np.asarray(spec.step_layers, dtype=np.float64).reshape(
        spec.grid_rows,
        spec.grid_cols,
    )
    for row in range(spec.grid_rows):
        for col in range(spec.grid_cols):
            thickness_mm = step_matrix[row, col] * spec.layer_height_mm
            linear_rgb = e_linear + (substrate_linear - e_linear) * np.exp(
                -k_linear * thickness_mm,
            )
            srgb = _linear_to_srgb_uint8(linear_rgb.reshape(1, 3))[0]
            x0 = int(
                round(
                    (spec.margin_mm + col * (spec.block_mm + spec.gap_mm))
                    * pixels_per_mm
                )
            )
            y0 = int(
                round(
                    (spec.margin_mm + row * (spec.block_mm + spec.gap_mm))
                    * pixels_per_mm
                )
            )
            x1 = int(
                round(
                    (
                        spec.margin_mm
                        + col * (spec.block_mm + spec.gap_mm)
                        + spec.block_mm
                    )
                    * pixels_per_mm
                )
            )
            y1 = int(
                round(
                    (
                        spec.margin_mm
                        + row * (spec.block_mm + spec.gap_mm)
                        + spec.block_mm
                    )
                    * pixels_per_mm
                )
            )
            image[y0:y1, x0:x1] = srgb
    return image


def _gradient_card_fixture(tmp_path: Path) -> dict[str, object]:
    spec = _gradient_card_spec()
    zip_path = tmp_path / "kit.zip"
    _write_gradient_card_manifest(zip_path, spec)
    white_capture = _build_gradient_card_capture(
        spec,
        np.array([0.86, 0.88, 0.9], dtype=np.float64),
        np.array([0.22, 0.18, 0.15], dtype=np.float64),
        np.array([1.7, 1.4, 1.2], dtype=np.float64),
    )
    black_capture = _build_gradient_card_capture(
        spec,
        np.array([0.08, 0.09, 0.1], dtype=np.float64),
        np.array([0.22, 0.18, 0.15], dtype=np.float64),
        np.array([1.7, 1.4, 1.2], dtype=np.float64),
    )
    white_path = tmp_path / "white.png"
    black_path = tmp_path / "black.png"
    white_path.write_bytes(_image_bytes(white_capture))
    black_path.write_bytes(_image_bytes(black_capture))
    corners = [
        [0, 0],
        [white_capture.shape[1] - 1, 0],
        [white_capture.shape[1] - 1, white_capture.shape[0] - 1],
        [0, white_capture.shape[0] - 1],
    ]
    return {
        "zip_path": zip_path,
        "white_path": white_path,
        "black_path": black_path,
        "corners": corners,
    }


def _image_bytes(image: np.ndarray) -> bytes:
    buffer = io.BytesIO()
    Image.fromarray(image, mode="RGB").save(buffer, format="PNG")
    return buffer.getvalue()


def test_gradient_card_stage_a_and_material_save_through_transport(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    materials_root = tmp_path / "materials"
    monkeypatch.setattr(
        "core.single_stage.material_files.MATERIALS_DIR",
        str(materials_root),
    )
    monkeypatch.setenv("LUMINA_RUNTIME_CACHE_DIR", str(tmp_path / "cache"))
    fixture = _gradient_card_fixture(tmp_path)

    extracted = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/extract-gradient-card-stage-a",
                tmp_path / "responses",
                fields=[
                    ["white_corner_points", json.dumps(fixture["corners"])],
                    ["black_corner_points", json.dumps(fixture["corners"])],
                ],
                files=[
                    {
                        "field": "dataset_zip",
                        "filename": "kit.zip",
                        "content_type": "application/zip",
                        "path": str(fixture["zip_path"]),
                    },
                    {
                        "field": "white_image",
                        "filename": "white.png",
                        "content_type": "image/png",
                        "path": str(fixture["white_path"]),
                    },
                    {
                        "field": "black_image",
                        "filename": "black.png",
                        "content_type": "image/png",
                        "path": str(fixture["black_path"]),
                    },
                ],
            ),
        )
    )
    assert extracted["status"] == 200
    extracted_body = json.loads(_body(extracted))
    assert extracted_body["status"] == "ok"
    assert extracted_body["session_id"]
    assert extracted_body["material_summary"]["sample_count"] == 12
    assert extracted_body["material_summary"]["warp_width_px"] == 600
    assert extracted_body["material_summary"]["warp_height_px"] == 400
    assert np.allclose(
        extracted_body["material_summary"]["estimated_rgb"],
        [129, 117, 108],
        atol=2,
    )
    assert extracted_body["fit_summary"]["overall_validation"]["mean_delta_e"] < 0.2

    stage_a = _run(
        handle_asgi_request(
            app,
            _payload(
                "GET",
                extracted_body["stage_a_params_url"],
                tmp_path / "responses",
            ),
        )
    )
    assert stage_a["status"] == 200
    stage_a_body = json.loads(_body(stage_a))
    assert stage_a_body["parameters"]["channels"][0]["color_name"] == "PLA Basic"
    assert len(stage_a_body["parameters"]["channels"][0]["E"]) == 3

    for key in ("white_warp_preview_url", "black_warp_preview_url"):
        warp = _run(
            handle_asgi_request(
                app,
                _payload("GET", extracted_body[key], tmp_path / "responses"),
            )
        )
        assert warp["status"] == 200
        assert _body(warp)[:8] == b"\x89PNG\r\n\x1a\n"

    saved = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/extractor/save-gradient-card-material",
                tmp_path / "responses",
                fields=[
                    ["session_id", extracted_body["session_id"]],
                    ["material_name", "Synthetic PLA"],
                    ["brand", "Bridge Lab"],
                ],
            ),
        )
    )
    assert saved["status"] == 200
    saved_body = json.loads(_body(saved))
    assert saved_body["material_summary"]["directory_name"] == (
        "Bridge Lab/Synthetic PLA"
    )
    assert saved_body["material_summary"]["verification_count"] == 1
    assert saved_body["contribution"] is None
    material_file = _run(
        handle_asgi_request(
            app,
            _payload("GET", saved_body["material_file_url"], tmp_path / "responses"),
        )
    )
    assert material_file["status"] == 200
    assert json.loads(_body(material_file))["material_name"] == "Synthetic PLA"

    listed = _run(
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
    assert listed["status"] == 200
    listed_body = json.loads(_body(listed))
    assert [item["directory_name"] for item in listed_body["materials"]] == [
        "Bridge Lab/Synthetic PLA"
    ]
    assert listed_body["materials"][0]["estimated_rgb"] == [129, 117, 108]
    archive = _run(
        handle_asgi_request(
            app,
            _payload(
                "GET",
                listed_body["materials"][0]["material_file_url"],
                tmp_path / "responses",
            ),
        )
    )
    assert archive["status"] == 200
    assert json.loads(_body(archive))["material_name"] == "Synthetic PLA"

    closed = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/session/close",
                tmp_path / "responses",
                headers=[["content-type", "application/json"]],
                body=json.dumps({"session_id": extracted_body["session_id"]}).encode(
                    "utf-8"
                ),
            ),
        )
    )
    assert closed["status"] == 200
    assert _run(
        handle_asgi_request(
            app,
            _payload(
                "GET",
                extracted_body["stage_a_params_url"],
                tmp_path / "responses",
            ),
        )
    )["status"] == 200


def test_single_stage_kit_reports_the_native_writer_error_through_transport(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()

    def _missing_native_writer():
        raise ModuleNotFoundError("No module named 'neroued_3mf'")

    monkeypatch.setattr("utils.bambu_3mf_writer._n3mf", None)
    monkeypatch.setattr(
        "utils.bambu_3mf_writer._get_n3mf",
        _missing_native_writer,
    )
    response = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/calibration/generate-single-stage-kit",
                tmp_path / "responses",
                headers=[["content-type", "application/json"]],
                body=json.dumps(
                    {
                        "palette": [
                            {
                                "color": "Sample",
                                "material": "PLA Basic",
                                "hex_color": "#808080",
                                "color_name": "Sample",
                            }
                        ],
                        "substrate_id": "white",
                        "substrate_display_name": "White",
                        "material_default": "PLA Basic",
                        "layer_height_mm": 0.08,
                        "printer_id": "bambu-h2d",
                        "slicer": "BambuStudio",
                        "nozzle_size": "0.4",
                        "device_profile_id": (
                            "BambuStudio:bbl:bambu-lab-h2d:0.4"
                        ),
                    }
                ).encode("utf-8"),
            ),
        )
    )
    assert response["status"] == 500
    body = json.loads(_body(response))
    assert body["detail"] == "ModuleNotFoundError: No module named 'neroued_3mf'"
    assert "kit_download_url" not in body
    assert "preview_url" not in body
    assert "manifest_url" not in body


def test_project_templates_revisions_and_workflow_checkpoints_through_transport(
    tmp_path: Path,
) -> None:
    """Project data and checkpoint files use the same ASGI/file contract."""

    from api.project_workflows import pack_workflow_session
    from config import SUPPORTED_SLICERS
    from core.projects.container import build_project_bytes
    from core.projects.schema import ProjectSnapshot, WorkflowDocument

    app = create_local_app()
    responses = tmp_path / "responses"

    template_path = tmp_path / "template.json"
    template_path.write_text(
        json.dumps(
            {
                "_lumina_template_slicer": SUPPORTED_SLICERS[0]["id"],
                "layer_height": "0.12",
            }
        ),
        encoding="utf-8",
    )
    captured = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/projects/templates",
                responses,
                files=[
                    {
                        "field": "template",
                        "filename": "template.json",
                        "content_type": "application/json",
                        "path": str(template_path),
                    }
                ],
            ),
        )
    )
    assert captured["status"] == 200
    template = json.loads(_body(captured))
    assert template["template_id"].startswith("project:")

    loaded = _run(
        handle_asgi_request(
            app,
            _payload(
                "GET",
                f"/api/projects/templates/{template['template_id']}",
                responses,
            ),
        )
    )
    assert loaded["status"] == 200
    assert json.loads(_body(loaded))["layer_height"] == "0.12"

    snapshot = ProjectSnapshot.new(
        name="Bridge project",
        workflow_kinds=("converter",),
        documents=(
            WorkflowDocument(
                document_id="converter.main",
                kind="converter",
                schema_version=2,
                payload={"name": "Bridge project"},
            ),
        ),
    )
    project_bytes = build_project_bytes(snapshot)
    revision_path = tmp_path / "revision.lum"
    revision_path.write_bytes(project_bytes)
    frozen = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/projects/revisions",
                responses,
                files=[
                    {
                        "field": "project",
                        "filename": "revision.lum",
                        "content_type": "application/zip",
                        "path": str(revision_path),
                    }
                ],
            ),
        )
    )
    assert frozen["status"] == 200
    revision = json.loads(_body(frozen))
    assert revision["project_id"] == snapshot.project_id
    assert revision["revision_id"] == snapshot.revision_id

    from api.project_export import revision_bytes

    assert revision_bytes(revision["file_id"], file_registry) == project_bytes

    params_path = tmp_path / "stage_a_params.json"
    params_path.write_text('{"version": 1}', encoding="utf-8")
    checkpoint = pack_workflow_session(
        "single-stage",
        {
            "single_stage_dataset_summary": {"files": 1},
            "stage_a_params_path": str(params_path),
        },
    )
    checkpoint_path = tmp_path / "checkpoint.zip"
    checkpoint_path.write_bytes(checkpoint)
    restored = _run(
        handle_asgi_request(
            app,
            _payload(
                "POST",
                "/api/projects/workflows/single-stage",
                responses,
                files=[
                    {
                        "field": "checkpoint",
                        "filename": "checkpoint.zip",
                        "content_type": "application/zip",
                        "path": str(checkpoint_path),
                    }
                ],
            ),
        )
    )
    assert restored["status"] == 200
    restored_data = json.loads(_body(restored))
    assert restored_data["session_id"]
    params_download = _run(
        handle_asgi_request(
            app,
            _payload(
                "GET",
                restored_data["urls"]["stage_a_params_path"],
                responses,
            ),
        )
    )
    assert params_download["status"] == 200
    assert _body(params_download) == params_path.read_bytes()

    recaptured = _run(
        handle_asgi_request(
            app,
            _payload(
                "GET",
                f"/api/projects/workflows/single-stage/{restored_data['session_id']}",
                responses,
            ),
        )
    )
    assert recaptured["status"] == 200
    with zipfile.ZipFile(io.BytesIO(_body(recaptured))) as archive:
        header = json.loads(archive.read("checkpoint.json"))
        assert header["kind"] == "single-stage"
        assert header["fields"]["single_stage_dataset_summary"] == {"files": 1}
