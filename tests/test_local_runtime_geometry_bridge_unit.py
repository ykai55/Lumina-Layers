"""Bridge transport tests for geometry and auxiliary converter features."""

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
from PIL import Image, ImageDraw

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
    monkeypatch.setattr("api.routers.converter.model_surface.TEMP_DIR", str(tmp_path))


def _write_raster(tmp_path: Path) -> Path:
    image = Image.new("RGB", (40, 30), (255, 255, 255))
    draw = ImageDraw.Draw(image)
    draw.rectangle((4, 4, 24, 20), fill=(220, 40, 40))
    draw.ellipse((16, 8, 34, 26), fill=(40, 80, 220))
    path = tmp_path / "art.png"
    image.save(path)
    return path


def _write_lut(tmp_path: Path) -> Path:
    path = tmp_path / "lut.zip"
    path.write_bytes(pack_lut_source(str(_LUT)))
    return path


def _preview_fields(*, extra: list[list[str]] | None = None) -> list[list[str]]:
    fields = [
        ["source_kind", "legacy_single"],
        ["lut_name", "Aliz PLA 4c RYBW"],
        ["target_width_mm", "24"],
        ["color_mode", "4-Color (RYBW)"],
        ["modeling_mode", "high-fidelity"],
        ["color_layers", "5"],
        ["layer_height_mm", "0.08"],
        ["quantize_colors", "16"],
        ["is_dark", "true"],
    ]
    return fields + (extra or [])


def _files(image: Path, lut: Path) -> list[dict]:
    return [
        {
            "field": "image",
            "filename": image.name,
            "content_type": "image/png",
            "path": str(image),
        },
        {
            "field": "project_lut",
            "filename": lut.name,
            "content_type": "application/zip",
            "path": str(lut),
        },
    ]


def _generate_params(**overrides) -> dict:
    params = {
        "source_kind": "legacy_single",
        "lut_name": "Aliz PLA 4c RYBW",
        "target_width_mm": 24,
        "spacer_thick": 1.2,
        "structure_mode": "Double-sided",
        "color_mode": "4-Color (RYBW)",
        "modeling_mode": "high-fidelity",
        "color_layers": 5,
        "layer_height_mm": 0.08,
        "quantize_colors": 16,
        "enable_cleanup": True,
    }
    params.update(overrides)
    return params


def _generate(app, responses: Path, session_id: str, params: dict) -> dict:
    return _call(
        app,
        _payload(
            "POST",
            "/api/convert/generate",
            responses,
            headers=[["content-type", "application/json"]],
            body=json.dumps({"session_id": session_id, "params": params}),
        ),
    )


def _assert_3mf(download: dict) -> bytes:
    assert download["status"] == 200, _body(download).decode("utf-8", "replace")
    archive_bytes = _body(download)
    assert archive_bytes[:2] == b"PK"
    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        names = set(archive.namelist())
        assert "3D/3dmodel.model" in names
        assert "<object " in archive.read("3D/3dmodel.model").decode("utf-8")
    return archive_bytes


def test_plain_raster_lut_preview_glb_and_layers_through_bridge(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    _isolate_dirs(monkeypatch, tmp_path)
    responses = tmp_path / "responses"
    image = _write_raster(tmp_path)
    lut = _write_lut(tmp_path)

    preview = _call(
        app,
        _payload(
            "POST",
            "/api/convert/preview",
            responses,
            fields=_preview_fields(),
            files=_files(image, lut),
        ),
    )
    assert preview["status"] == 200, _body(preview).decode("utf-8", "replace")
    created = json.loads(_body(preview))
    session_id = created["session_id"]
    try:
        preview_file = _call(app, _payload("GET", created["preview_url"], responses))
        assert preview_file["status"] == 200
        assert _body(preview_file)[:8] == b"\x89PNG\r\n\x1a\n"

        layers_response = _call(
            app,
            _payload("GET", f"/api/convert/layer-images/{session_id}", responses),
        )
        assert layers_response["status"] == 200
        layers = json.loads(_body(layers_response))["layers"]
        assert len(layers) == 5
        assert layers[0]["layer_index"] == 0
        layer_file = _call(app, _payload("GET", layers[0]["url"], responses))
        assert layer_file["status"] == 200
        assert _body(layer_file)[:8] == b"\x89PNG\r\n\x1a\n"

        deadline = time.monotonic() + 60
        glb_status: dict = {}
        while time.monotonic() < deadline:
            status_response = _call(
                app,
                _payload(
                    "GET",
                    f"/api/convert/glb-status/{session_id}",
                    responses,
                ),
            )
            assert status_response["status"] == 200
            glb_status = json.loads(_body(status_response))
            if glb_status["status"] in {"ready", "error"}:
                break
            time.sleep(0.05)
        assert glb_status["status"] == "ready", glb_status
        assert glb_status["glb_url"].startswith("/api/files/")
        glb_file = _call(
            app,
            _payload("GET", glb_status["glb_url"], responses),
        )
        assert glb_file["status"] == 200
        assert _body(glb_file)[:4] == b"glTF"
    finally:
        file_registry.cleanup_session(session_id)
        session_store.close(session_id)


def test_outline_coating_and_loop_generate_through_bridge(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    _isolate_dirs(monkeypatch, tmp_path)
    responses = tmp_path / "responses"
    image = _write_raster(tmp_path)
    lut = _write_lut(tmp_path)

    preview = _call(
        app,
        _payload(
            "POST",
            "/api/convert/preview",
            responses,
            fields=_preview_fields(
                extra=[
                    ["enable_outline", "true"],
                    ["outline_width", "2"],
                    ["enable_coating", "true"],
                    ["coating_height_mm", "0.08"],
                    ["add_loop", "true"],
                ]
            ),
            files=_files(image, lut),
        ),
    )
    assert preview["status"] == 200, _body(preview).decode("utf-8", "replace")
    created = json.loads(_body(preview))
    session_id = created["session_id"]
    try:
        preview_file = _call(app, _payload("GET", created["preview_url"], responses))
        assert preview_file["status"] == 200
        assert _body(preview_file)[:8] == b"\x89PNG\r\n\x1a\n"

        generated = _generate(
            app,
            responses,
            session_id,
            _generate_params(
                enable_outline=True,
                outline_width=2,
                enable_coating=True,
                coating_height_mm=0.08,
                add_loop=True,
                loop_width=6,
                loop_length=10,
                loop_hole=3,
            ),
        )
        assert generated["status"] == 200, _body(generated).decode("utf-8", "replace")
        result = json.loads(_body(generated))
        _assert_3mf(_call(app, _payload("GET", result["download_url"], responses)))
    finally:
        file_registry.cleanup_session(session_id)
        session_store.close(session_id)


def test_large_format_preview_and_zip_generate_through_bridge(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    _isolate_dirs(monkeypatch, tmp_path)
    responses = tmp_path / "responses"
    image = _write_raster(tmp_path)
    lut = _write_lut(tmp_path)

    preview = _call(
        app,
        _payload(
            "POST",
            "/api/convert/preview",
            responses,
            fields=_preview_fields(extra=[["large_format_enabled", "true"]]),
            files=_files(image, lut),
        ),
    )
    assert preview["status"] == 200, _body(preview).decode("utf-8", "replace")
    created = json.loads(_body(preview))
    session_id = created["session_id"]
    try:
        generated = _call(
            app,
            _payload(
                "POST",
                "/api/convert/generate-large-format",
                responses,
                headers=[["content-type", "application/json"]],
                body=json.dumps(
                    {
                        "session_id": session_id,
                        "params": {
                            "tile_width_mm": 50,
                            "tile_height_mm": 50,
                            "params": _generate_params(),
                        },
                    }
                ),
            ),
        )
        assert generated["status"] == 200, _body(generated).decode("utf-8", "replace")
        result = json.loads(_body(generated))
        assert result["tile_count"] >= 1
        download = _call(app, _payload("GET", result["download_url"], responses))
        assert download["status"] == 200
        archive_bytes = _body(download)
        assert archive_bytes[:2] == b"PK"
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
            assert any(name.lower().endswith(".3mf") for name in archive.namelist())
    finally:
        file_registry.cleanup_session(session_id)
        session_store.close(session_id)


def test_model_surface_upload_select_preview_and_generate_through_bridge(
    tmp_path: Path,
    monkeypatch,
) -> None:
    app = create_local_app()
    _isolate_dirs(monkeypatch, tmp_path)
    responses = tmp_path / "responses"
    image = _write_raster(tmp_path)
    lut = _write_lut(tmp_path)
    model_path = tmp_path / "plate.stl"
    trimesh.creation.box(extents=(20.0, 10.0, 2.0)).export(model_path)

    uploaded = _call(
        app,
        _payload(
            "POST",
            "/api/convert/model-surface/upload",
            responses,
            files=[
                {
                    "field": "model",
                    "filename": model_path.name,
                    "content_type": "application/octet-stream",
                    "path": str(model_path),
                }
            ],
        ),
    )
    assert uploaded["status"] == 200, _body(uploaded).decode("utf-8", "replace")
    upload = json.loads(_body(uploaded))
    model_file_id = upload["model_file_id"]
    candidate = upload["surface_candidates"][0]
    try:
        selected = _call(
            app,
            _payload(
                "POST",
                "/api/convert/model-surface/select",
                responses,
                headers=[["content-type", "application/json"]],
                body=json.dumps(
                    {
                        "model_file_id": model_file_id,
                        "hit": {"candidate_id": candidate["id"]},
                    }
                ),
            ),
        )
        assert selected["status"] == 200, _body(selected).decode("utf-8", "replace")
        selection = json.loads(_body(selected))

        surface_fields = [
            ["surface_model_file_id", model_file_id],
            ["surface_selection_json", json.dumps(selection["selection"])],
            ["surface_footprint_json", json.dumps(selection["footprint"])],
            [
                "surface_placement_json",
                json.dumps(
                    {
                        "mode": "edge_to_edge",
                        "offset_x_mm": 0,
                        "offset_y_mm": 0,
                        "scale": 1,
                        "rotation_deg": 0,
                        "inset_mm": 0,
                    }
                ),
            ],
            [
                "surface_model_transform_json",
                json.dumps({"rotation_deg": {"x": 0, "y": 0, "z": 0}}),
            ],
        ]
        preview = _call(
            app,
            _payload(
                "POST",
                "/api/convert/preview",
                responses,
                fields=_preview_fields(extra=surface_fields),
                files=_files(image, lut),
            ),
        )
        assert preview["status"] == 200, _body(preview).decode("utf-8", "replace")
        created = json.loads(_body(preview))
        session_id = created["session_id"]
        try:
            generated = _generate(
                app,
                responses,
                session_id,
                _generate_params(
                    structure_mode="Single-sided",
                    surface_model_file_id=model_file_id,
                    surface_selection_json=surface_fields[1][1],
                    surface_footprint_json=surface_fields[2][1],
                    surface_placement_json=surface_fields[3][1],
                    surface_model_transform_json=surface_fields[4][1],
                ),
            )
            assert generated["status"] == 200, _body(generated).decode(
                "utf-8", "replace"
            )
            result = json.loads(_body(generated))
            _assert_3mf(
                _call(app, _payload("GET", result["download_url"], responses))
            )
        finally:
            file_registry.cleanup_session(session_id)
            session_store.close(session_id)
    finally:
        file_registry.cleanup_session(f"model-surface-{model_file_id}")
        file_registry.cleanup_session(model_file_id)
