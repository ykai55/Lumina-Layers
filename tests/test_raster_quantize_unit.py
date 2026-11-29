"""Shared high-fidelity raster quantize and scale regression tests."""

from __future__ import annotations

from pathlib import Path
from unittest import mock

import numpy as np
import pytest
from PIL import Image

from config import ModelingMode, PrinterConfig
from core.image_processing import LuminaImageProcessor
from core.material_color_solver import MaterialParams
from core.pipeline.p03_core_processing import _run_material_archive_branch
from core.pipeline.processing_ops.bilateral_filter import apply_bilateral_filter
from core.pipeline.processing_ops.kmeans_quantizer import quantize_colors
from core.pipeline.processing_ops.lut_loader import load_lut
from core.pipeline.processing_ops.median_filter import apply_median_filter
from core.pipeline.processing_ops.raster_quantize import (
    quantize_high_fidelity_raster,
)
from core.pipeline.processing_ops.raster_scale import (
    HIGH_FIDELITY_PIXEL_SCALE_MM,
    HIGH_FIDELITY_PIXELS_PER_MM,
    high_fidelity_target_size,
)


def _noisy_rgb(height: int = 48, width: int = 64, seed: int = 20261130) -> np.ndarray:
    rng = np.random.default_rng(seed)
    base = rng.integers(0, 256, size=(height, width, 3), dtype=np.uint8)
    base[4:16, 6:22] = (230, 40, 60)
    base[24:36, 38:58] = (20, 70, 210)
    return base


def test_quantize_high_fidelity_raster_matches_inline_sequence() -> None:
    rgb = _noisy_rgb()

    expected = apply_bilateral_filter(rgb, 10)
    expected = apply_median_filter(expected, 0)
    expected = quantize_colors(expected, 8)

    actual = quantize_high_fidelity_raster(rgb, 8)

    assert actual.dtype == np.uint8
    assert actual.shape == rgb.shape
    np.testing.assert_array_equal(actual, expected)


EIGHT_COLOR_LUT = (
    "tests/fixtures/frozen_assets/luts/8c/"
    "Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy"
)


def test_quantize_high_fidelity_raster_keeps_unconstrained_output_with_lut_tables() -> None:
    rgb = _noisy_rgb()
    lut = load_lut(EIGHT_COLOR_LUT, "8-Color Max", color_layers=5)

    unconstrained = quantize_high_fidelity_raster(rgb, 8)
    with_inactive_tables = quantize_high_fidelity_raster(
        rgb,
        8,
        lut_lab=lut["lut_lab"],
        lut_rgb=lut["lut_rgb"],
        lut_tree=lut["kdtree"],
        use_lut_constrained=False,
    )

    np.testing.assert_array_equal(with_inactive_tables, unconstrained)
    unique = np.unique(unconstrained.reshape(-1, 3), axis=0)
    assert unique.shape[0] <= 8


def test_quantize_high_fidelity_raster_matches_lut_constrained_processor() -> None:
    rgb = _noisy_rgb()
    lut = load_lut(EIGHT_COLOR_LUT, "8-Color Max", color_layers=5)
    processor = LuminaImageProcessor(
        EIGHT_COLOR_LUT,
        "8-Color Max",
        color_layers=5,
        use_lut_constrained=True,
    )

    expected, _unique_colors, _processed = processor._prepare_high_fidelity_images(
        rgb,
        8,
        0,
        10,
    )
    actual = quantize_high_fidelity_raster(
        rgb,
        8,
        lut_lab=lut["lut_lab"],
        lut_rgb=lut["lut_rgb"],
        lut_tree=lut["kdtree"],
        use_lut_constrained=True,
    )

    np.testing.assert_array_equal(actual, expected)
    assert processor.use_lut_constrained is True
    assert np.unique(actual.reshape(-1, 3), axis=0).shape[0] <= 8
    lut_rows = {tuple(row) for row in lut["lut_rgb"].tolist()}
    assert {tuple(row) for row in actual.reshape(-1, 3).tolist()} <= lut_rows


def test_high_fidelity_scale_matches_backend_calc_dimensions() -> None:
    image = Image.new("RGBA", (64, 48), (255, 255, 255, 255))

    target_w, target_h, pixel_scale = LuminaImageProcessor._calc_dimensions(
        object(),
        image,
        12.3,
        ModelingMode.HIGH_FIDELITY,
    )

    expected_w, expected_h = high_fidelity_target_size(12.3, 64, 48)
    assert (target_w, target_h) == (expected_w, expected_h)
    assert target_w == int(12.3 * HIGH_FIDELITY_PIXELS_PER_MM)
    assert target_h == int(target_w * 48 / 64)
    assert pixel_scale == pytest.approx(HIGH_FIDELITY_PIXEL_SCALE_MM)
    assert pixel_scale == pytest.approx(0.1)


def test_pixel_mode_dimensions_stay_on_nozzle_width() -> None:
    image = Image.new("RGBA", (64, 48), (255, 255, 255, 255))

    target_w, target_h, pixel_scale = LuminaImageProcessor._calc_dimensions(
        object(),
        image,
        12.6,
        ModelingMode.PIXEL,
    )

    assert pixel_scale == PrinterConfig.NOZZLE_WIDTH
    assert target_w == max(1, int(12.6 / PrinterConfig.NOZZLE_WIDTH))
    assert target_h == max(1, int(target_w * 48 / 64))


class _FakeCache:
    def __init__(self, layer_count: int) -> None:
        self.layer_count = layer_count
        self.valid_cell_count = 1
        self.metadata = {
            "palette_hash": "test",
            "grid_resolution": 64,
            "layer_count": layer_count,
            "mean_delta_e": 0.0,
            "max_delta_e": 0.0,
            "built_at": "2026-01-01T00:00:00Z",
        }

    @property
    def palette_hash(self) -> str:
        return self.metadata["palette_hash"]

    @property
    def grid_resolution(self) -> int:
        return int(self.metadata["grid_resolution"])

    def lookup(self, target_srgb: np.ndarray, _materials) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        count = target_srgb.shape[0]
        matched = np.broadcast_to(np.array([[200, 30, 40]], dtype=np.uint8), (count, 3)).copy()
        recipes = np.broadcast_to(np.array([[0, 1, 2, 3, 4]], dtype=np.int32), (count, self.layer_count)).copy()
        delta_e = np.zeros((count,), dtype=np.float64)
        return matched, recipes, delta_e


def _material(name: str, rgb: tuple[float, float, float]) -> MaterialParams:
    return MaterialParams(
        name=name,
        directory_name=name.lower(),
        E=np.asarray(rgb, dtype=np.float64),
        k=np.full(3, 4.0, dtype=np.float64),
        C0_white=np.ones(3, dtype=np.float64),
        estimated_rgb=np.asarray([int(round(255 * c)) for c in rgb], dtype=np.uint8),
    )


def test_p03_high_fidelity_raster_branch_calls_shared_quantizer(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import core.pipeline.processing_ops.raster_quantize as raster_quantize

    image_path = tmp_path / "art.png"
    _noisy_rgb(24, 24).astype(np.uint8)
    rgba = np.dstack([_noisy_rgb(24, 24), np.full((24, 24), 255, dtype=np.uint8)])
    Image.fromarray(rgba, mode="RGBA").save(image_path)

    materials = [
        _material("m0", (0.9, 0.1, 0.1)),
        _material("m1", (0.1, 0.9, 0.1)),
        _material("m2", (0.1, 0.1, 0.9)),
        _material("m3", (0.8, 0.8, 0.1)),
    ]
    fake_cache = _FakeCache(layer_count=5)
    calls: list[tuple[tuple[int, ...], int]] = []
    original_quantize = raster_quantize.quantize_high_fidelity_raster

    def spy(rgb: np.ndarray, n_colors: int) -> np.ndarray:
        calls.append((rgb.shape, int(n_colors)))
        return original_quantize(rgb, n_colors)

    monkeypatch.setattr(raster_quantize, "quantize_high_fidelity_raster", spy)
    monkeypatch.setattr(
        "core.material_lut_provider.load_solver_cache",
        lambda **_kwargs: (None, None),
    )
    monkeypatch.setattr(
        "core.material_lut_provider.load_solver_runtime",
        lambda **_kwargs: (fake_cache, 64),
    )

    ctx = {
        "image_path": str(image_path),
        "target_width_mm": 2.4,
        "modeling_mode": ModelingMode.HIGH_FIDELITY,
        "quantize_colors": 4,
        "_material_params": materials,
        "color_layers": 5,
        "layer_height_mm": 0.08,
        "material_substrate": "white",
        "material_source": "material_archive",
        "enable_cleanup": False,
    }

    result = _run_material_archive_branch(ctx)

    assert result.get("error") is None
    assert calls == [((24, 24, 3), 4)]
    quantized = result["quantized_image"]
    assert quantized.shape == (24, 24, 3)
    assert np.unique(quantized.reshape(-1, 3), axis=0).shape[0] <= 4
