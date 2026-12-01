"""Browser-local transport tests for the native SVG vector path."""

from __future__ import annotations

import asyncio
import json
import uuid
from pathlib import Path

import pytest

from api.app import app as shared_app
from api.dependencies import (
    file_registry,
    get_file_registry,
    get_session_store,
    get_worker_pool,
    session_store,
)
from api.local_runtime import create_local_app, handle_asgi_request

pytest.importorskip("lumina_svg_core")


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


def _write_svg(tmp_path: Path) -> Path:
    path = tmp_path / "native-vector.svg"
    path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="80mm" '
        'viewBox="0 0 100 80">'
        '<rect x="5" y="5" width="60" height="50" fill="#cc2222"/>'
        '<rect x="35" y="25" width="60" height="50" fill="#22aa44" opacity="0.6"/>'
        '<circle cx="50" cy="40" r="10" fill="#2244cc"/>'
        "</svg>",
        encoding="utf-8",
    )
    return path


def test_vector_preview_uses_the_native_svg_geometry(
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

    svg_path = _write_svg(tmp_path)
    response = _run(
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
                    ["modeling_mode", "vector"],
                    ["is_dark", "true"],
                ],
                files=[
                    {
                        "field": "image",
                        "filename": "native-vector.svg",
                        "content_type": "image/svg+xml",
                        "path": str(svg_path),
                    }
                ],
            ),
        )
    )
    assert response["status"] == 200, _body(response).decode("utf-8", "replace")
    created = json.loads(_body(response))
    session_id = created["session_id"]
    try:
        assert created["preview_url"].startswith("/api/files/")
        preview_file = _run(
            handle_asgi_request(
                app,
                _payload("GET", created["preview_url"], tmp_path / "responses"),
            )
        )
        assert preview_file["status"] == 200
        assert _body(preview_file)[:8] == b"\x89PNG\r\n\x1a\n"

        cache = session_store.get(session_id)["preview_cache"]
        metadata = cache.get("metadata", cache)
        from core.vector_engine import (
            _load_vector_parse_clip_cache_artifact_by_provenance,
        )

        parse_cache = _load_vector_parse_clip_cache_artifact_by_provenance(
            metadata["vector_parse_clip_cache_path"],
            metadata["vector_parse_clip_cache_provenance"],
        )
        assert parse_cache is not None
        timings = parse_cache["geometry_stage_timings"]
        assert timings["geometry_backend"] == "native"
        assert int(timings["native_schema_version"]) == 4
        assert int(timings["native_raw_paint_count"]) >= 3
        assert int(timings["native_output_paint_count"]) >= 3
        assert timings["native_fallback_reason"] == ""
    finally:
        file_registry.cleanup_session(session_id)
        session_store.close(session_id)
