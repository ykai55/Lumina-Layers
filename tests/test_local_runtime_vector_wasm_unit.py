"""End-to-end vector/SVG generation and GLB preview through the local bridge."""

from __future__ import annotations

import asyncio
import io
import json
import time
import uuid
import zipfile
from pathlib import Path

import pytest
import trimesh

from api.app import app as shared_app
from api.dependencies import (
    file_registry,
    get_file_registry,
    get_session_store,
    get_worker_pool,
    session_store,
)
from api.local_runtime import create_local_app, handle_asgi_request
from core.projects.dependencies import pack_lut_source

pytest.importorskip("lumina_svg_core")
pytest.importorskip("mapbox_earcut")
pytest.importorskip("manifold3d")
pytest.importorskip("resvg_py")

_LUT = (
    Path(__file__).parent
    / "fixtures"
    / "frozen_assets"
    / "luts"
    / "4c"
    / "Aliz&PLA&4色RYBW&20260211.npy"
)


@pytest.fixture(autouse=True)
def _local_runtime_dependencies():
    app = create_local_app()
    local_pool = app.state.local_worker_pool
    shared_app.dependency_overrides[get_session_store] = lambda: session_store
    shared_app.dependency_overrides[get_file_registry] = lambda: file_registry
    shared_app.dependency_overrides[get_worker_pool] = lambda: local_pool
    try:
        yield
    finally:
        shared_app.dependency_overrides.pop(get_session_store, None)
        shared_app.dependency_overrides.pop(get_file_registry, None)
        shared_app.dependency_overrides.pop(get_worker_pool, None)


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


def _call(app, payload):
    return asyncio.run(handle_asgi_request(app, payload))


def _write_fixtures(tmp_path: Path) -> tuple[Path, Path]:
    svg = tmp_path / "vector.svg"
    svg.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="80mm" '
        'viewBox="0 0 100 80">'
        '<rect x="5" y="5" width="60" height="50" fill="#cc2222"/>'
        '<rect x="35" y="25" width="60" height="50" fill="#22aa44" opacity="0.6"/>'
        '<circle cx="50" cy="40" r="10" fill="#2244cc"/>'
        "</svg>",
        encoding="utf-8",
    )
    lut = tmp_path / "lut.zip"
    lut.write_bytes(pack_lut_source(str(_LUT)))
    return svg, lut


def _isolate_dirs(monkeypatch, tmp_path: Path) -> None:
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


def _preview_fields(modeling_mode: str = "vector") -> list[list[str]]:
    return [
        ["source_kind", "legacy_single"],
        ["lut_name", "Aliz PLA 4c RYBW"],
        ["target_width_mm", "48"],
        ["color_mode", "4-Color (RYBW)"],
        ["modeling_mode", modeling_mode],
        ["quantize_colors", "16"],
        ["is_dark", "true"],
        ["enable_smooth_vector_preview", "true"],
    ]


def _files(svg: Path, lut: Path) -> list[dict]:
    return [
        {
            "field": "image",
            "filename": svg.name,
            "content_type": "image/svg+xml",
            "path": str(svg),
        },
        {
            "field": "project_lut",
            "filename": lut.name,
            "content_type": "application/zip",
            "path": str(lut),
        },
    ]


def test_vector_preview_generates_glb_and_3mf(tmp_path, monkeypatch):
    app = create_local_app()
    _isolate_dirs(monkeypatch, tmp_path)
    svg, lut = _write_fixtures(tmp_path)
    responses = tmp_path / "responses"

    preview = _call(
        app,
        _payload(
            "POST",
            "/api/convert/preview",
            responses,
            fields=_preview_fields(),
            files=_files(svg, lut),
        ),
    )
    assert preview["status"] == 200, _body(preview).decode("utf-8", "replace")
    created = json.loads(_body(preview))
    session_id = created["session_id"]
    try:
        assert created["preview_url"].startswith("/api/files/")

        # The 2D/GLB work is scheduled on the shared executor. Poll the same
        # status route the frontend uses until the GLB is registered.
        glb_url = created.get("preview_glb_url")
        deadline = time.monotonic() + 20.0
        while not glb_url and time.monotonic() < deadline:
            status_response = _call(
                app,
                _payload(
                    "GET",
                    f"/api/convert/glb-status/{session_id}",
                    responses,
                ),
            )
            assert status_response["status"] == 200
            status = json.loads(_body(status_response))
            assert status["status"] != "error", status
            glb_url = status.get("glb_url")
            if not glb_url:
                time.sleep(0.05)
        assert glb_url, "vector preview did not register a GLB"

        glb_response = _call(
            app, _payload("GET", glb_url, responses)
        )
        assert glb_response["status"] == 200
        glb_bytes = _body(glb_response)
        assert glb_bytes[:4] == b"glTF"
        scene = trimesh.load(io.BytesIO(glb_bytes), file_type="glb", force="scene")
        assert len(scene.geometry) >= 1

        params = {
            "source_kind": "legacy_single",
            "lut_name": "Aliz PLA 4c RYBW",
            "target_width_mm": 48,
            "spacer_thick": 1.2,
            "structure_mode": "Double-sided",
            "color_mode": "4-Color (RYBW)",
            "modeling_mode": "vector",
            "color_layers": 5,
            "layer_height_mm": 0.08,
            "quantize_colors": 16,
            "enable_cleanup": True,
            "svg_pixels_per_mm": 10,
            "enable_smooth_vector_preview": True,
        }
        generate = _call(
            app,
            _payload(
                "POST",
                "/api/convert/generate",
                responses,
                headers=[["content-type", "application/json"]],
                body=json.dumps({"session_id": session_id, "params": params}),
            ),
        )
        assert generate["status"] == 200, _body(generate).decode("utf-8", "replace")
        generated = json.loads(_body(generate))
        download = _call(
            app, _payload("GET", generated["download_url"], responses)
        )
        assert download["status"] == 200
        archive_bytes = _body(download)
        assert archive_bytes[:2] == b"PK"
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
            names = set(archive.namelist())
            assert "3D/3dmodel.model" in names
            model = archive.read("3D/3dmodel.model").decode("utf-8")
            assert model.count("<object ") >= 1
            assert model.count("<component ") >= 4

        high_fidelity = _call(
            app,
            _payload(
                "POST",
                "/api/convert/preview",
                responses,
                fields=_preview_fields("high-fidelity"),
                files=_files(svg, lut),
            ),
        )
        assert high_fidelity["status"] == 200, _body(high_fidelity).decode(
            "utf-8", "replace"
        )
        hf_created = json.loads(_body(high_fidelity))
        hf_file = _call(
            app,
            _payload("GET", hf_created["preview_url"], responses),
        )
        assert hf_file["status"] == 200
        assert _body(hf_file)[:8] == b"\x89PNG\r\n\x1a\n"
        file_registry.cleanup_session(hf_created["session_id"])
        session_store.close(hf_created["session_id"])
    finally:
        file_registry.cleanup_session(session_id)
        session_store.close(session_id)
