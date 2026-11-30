"""Contract tests for the generic browser-local ASGI transport."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, Form, UploadFile

from api.local_runtime import create_local_app, handle_asgi_request
from api.dependencies import file_registry, session_store


def _run(coro):
    return asyncio.run(coro)


def _payload(method: str, path: str, response_dir: Path, **overrides):
    payload = {
        "request_id": "contract-1",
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
