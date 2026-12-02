"""Parity checks for the RAW and vectorizer native dependencies.

The browser-local runtime loads real Pyodide side-module wheels for
``rawpy``/LibRaw and ``neroued_vectorizer``. These tests exercise the same
host modules and record the hashes the wasm wheels produced for the checked-in
fixtures, so a host dependency change or a built-wheel drift is visible.
"""

from __future__ import annotations

import hashlib
import io
from pathlib import Path

from fastapi.testclient import TestClient

from api.app import app
from core.colorchecker.image_io import decode_raw_image_bytes
from core.colorchecker.raw_strict import decode_strict_raw_bytes

FIXTURES = Path(__file__).parent / "fixtures" / "raw"
RAW_FIXTURE = FIXTURES / "RAW_KODAK_DC50.raw"
VECTOR_FIXTURE = FIXTURES / "vectorizer-input.png"

# Captured from the Pyodide 0.28 side-module wheels and reproduced by the host
# modules from the same upstream versions (rawpy 0.28.0 / LibRaw 0.22.2 and
# neroued_vectorizer 0.2.0).
RAW_BGR_SHA256 = "d45dd419d5c329394362e8e6f9a933f3b289a474f8ac84c65b59a7e5607142dd"
STRICT_PREVIEW_SHA256 = "786382cb203a33b272382ee62436f2b88663825fc063b77ba1452923e7fa9c76"
VECTOR_SVG_SHA256 = "eb962b00164df535df547001f3645800653d2c5305bba622cf39a04db85bcaed"


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def test_rawpy_decodes_camera_raw_fixture_like_the_wasm_wheel() -> None:
    raw = RAW_FIXTURE.read_bytes()
    image = decode_raw_image_bytes(raw, file_name=RAW_FIXTURE.name)

    assert image.shape == (512, 768, 3)
    assert image.dtype.name == "uint8"
    assert _sha256_bytes(image.tobytes()) == RAW_BGR_SHA256


def test_rawpy_strict_decode_matches_the_wasm_wheel() -> None:
    raw = RAW_FIXTURE.read_bytes()
    decoded = decode_strict_raw_bytes(raw, file_name=RAW_FIXTURE.name)

    assert decoded.linear_rgb.shape == (512, 768, 3)
    assert decoded.preview_bgr.shape == (512, 768, 3)
    assert decoded.metadata["decoder"] == "rawpy/libraw"
    assert decoded.metadata["rawpy_version"] == "0.28.0"
    assert _sha256_bytes(decoded.preview_bgr.tobytes()) == STRICT_PREVIEW_SHA256


def test_vectorizer_svg_matches_the_wasm_wheel() -> None:
    import neroued_vectorizer as nv

    config = nv.VectorizerConfig()
    for key, value in {
        "num_colors": 0,
        "smoothness": 0.5,
        "detail_level": -1.0,
        "svg_enable_stroke": True,
        "svg_stroke_width": 0.5,
        "thin_line_max_radius": 2.5,
        "enable_coverage_fix": True,
        "min_coverage_ratio": 0.998,
        "smoothing_spatial": 15.0,
        "smoothing_color": 25.0,
        "max_working_pixels": 3_000_000,
        "slic_region_size": 20,
        "edge_sensitivity": 0.8,
        "refine_passes": 6,
        "enable_antialias_detect": False,
        "aa_tolerance": 10.0,
        "curve_fit_error": 0.8,
        "contour_simplify": 0.45,
        "merge_segment_tolerance": 0.05,
        "min_region_area": 50,
        "max_merge_color_dist": 200.0,
        "min_contour_area": 10.0,
        "min_hole_area": 4.0,
    }.items():
        setattr(config, key, value)

    result = nv.vectorize(str(VECTOR_FIXTURE), config)

    assert result.width == 64
    assert result.height == 64
    assert result.num_shapes == 17
    assert result.resolved_num_colors == 4
    assert _sha256_bytes(result.svg_content.encode("utf-8")) == VECTOR_SVG_SHA256


def test_raw_upload_route_decodes_through_rawpy() -> None:
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post(
            "/api/system/image-preview",
            files={
                "file": (
                    RAW_FIXTURE.name,
                    RAW_FIXTURE.read_bytes(),
                    "application/octet-stream",
                )
            },
        )
        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload["width"] == 768
        assert payload["height"] == 512

        preview = client.get(payload["preview_url"])
        assert preview.status_code == 200
        assert preview.content.startswith(b"\x89PNG\r\n\x1a\n")


def test_vectorize_route_returns_a_real_svg() -> None:
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post(
            "/api/vectorize",
            files={
                "image": (
                    VECTOR_FIXTURE.name,
                    VECTOR_FIXTURE.read_bytes(),
                    "image/png",
                )
            },
            data={"params": "{}"},
        )
        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload["width"] == 64
        assert payload["height"] == 64
        assert payload["num_shapes"] > 0
        assert payload["palette"]

        svg = client.get(payload["svg_url"])
        assert svg.status_code == 200
        assert svg.content.startswith(b"<?xml")
        assert b"data-lumina-origin=\"image-vectorizer\"" in svg.content
