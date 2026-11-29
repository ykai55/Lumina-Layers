"""Unit tests for LUT runtime loading helpers."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

import numpy as np
import pytest

from core.pipeline.processing_ops.dynamic_range_compressor import rgb_to_true_lab


def test_load_lut_reuses_runtime_cache_for_unchanged_file(tmp_path, monkeypatch):
    """Repeated identical LUT loads should avoid reparsing the source file."""
    from core.pipeline.processing_ops import lut_loader

    lut_path = tmp_path / "tiny_merged.npy"
    np.save(
        lut_path,
        np.array(
            [
                [255, 255, 255],
                [255, 0, 0],
                [0, 255, 0],
                [0, 0, 255],
            ],
            dtype=np.uint8,
        ),
    )
    original_loader = lut_loader.LUTManager.load_lut_with_metadata
    calls = {"count": 0}

    def _counting_loader(path: str):
        calls["count"] += 1
        return original_loader(path)

    monkeypatch.setattr(lut_loader.LUTManager, "load_lut_with_metadata", _counting_loader)

    first = lut_loader.load_lut(str(lut_path), "Merged")
    second = lut_loader.load_lut(str(lut_path), "Merged")

    assert calls["count"] == 1
    assert first is not second
    np.testing.assert_array_equal(first["lut_rgb"], second["lut_rgb"])
    np.testing.assert_array_equal(first["ref_stacks"], second["ref_stacks"])


def test_load_lut_runtime_cache_invalidates_when_file_changes(tmp_path, monkeypatch):
    """A changed LUT file at the same path must be parsed again."""
    from core.pipeline.processing_ops import lut_loader

    lut_path = tmp_path / "bw.npy"
    first_rgb = np.zeros((32, 3), dtype=np.uint8)
    second_rgb = first_rgb.copy()
    second_rgb[0] = [255, 128, 0]
    np.save(lut_path, first_rgb)
    first_mtime_ns = os.stat(lut_path).st_mtime_ns

    original_loader = lut_loader.LUTManager.load_lut_with_metadata
    calls = {"count": 0}

    def _counting_loader(path: str):
        calls["count"] += 1
        return original_loader(path)

    monkeypatch.setattr(lut_loader.LUTManager, "load_lut_with_metadata", _counting_loader)

    first = lut_loader.load_lut(str(lut_path), "BW")
    np.save(lut_path, second_rgb)
    changed_mtime_ns = first_mtime_ns + 1_000_000_000
    os.utime(lut_path, ns=(changed_mtime_ns, changed_mtime_ns))
    second = lut_loader.load_lut(str(lut_path), "BW")

    assert calls["count"] == 2
    np.testing.assert_array_equal(first["lut_rgb"][0], [0, 0, 0])
    np.testing.assert_array_equal(second["lut_rgb"][0], [255, 128, 0])


def test_load_lut_reports_true_lstar_for_dynamic_range(tmp_path):
    """Dynamic range needs true L* 0-100, not the OpenCV 0-255 lut_lab."""
    from core.pipeline.processing_ops.lut_loader import load_lut

    rgb = np.array([[64, 64, 64], [200, 200, 200]], dtype=np.uint8)
    lut_path = tmp_path / "dynamic_range.npy"
    np.save(lut_path, rgb)

    loaded = load_lut(str(lut_path), "Merged")

    np.testing.assert_allclose(loaded["lut_true_lab"], rgb_to_true_lab(rgb))
    assert 0.0 <= float(loaded["lut_true_lab"][:, 0].min())
    assert float(loaded["lut_true_lab"][:, 0].max()) <= 100.0
    assert float(loaded["lut_lab"][:, 0].max()) > 100.0


LUT_FIXTURES = Path(__file__).resolve().parent / "fixtures/frozen_assets/luts"
FIVE_COLOR_FIXTURE = (
    Path(__file__).resolve().parent
    / "fixtures/lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy"
)


@pytest.mark.parametrize(
    ("label", "relative_path", "color_mode", "rgb_sha256", "stacks_sha256"),
    [
        (
            "4c-cmyw",
            "4c/Aliz&PLA&4色CMYW&20260223.npy",
            "4-Color (CMYW)",
            "7ad4a4fc1088a4930cca47383621be94b9a2d63790a48b4605cd66c8b8607ee9",
            "865a4708302d96c8814a2572c7266ec863018bf2147fa7dabb6f3cfd0e836906",
        ),
        (
            "4c-rybw",
            "4c/Aliz&PLA&4色RYBW&20260211.npy",
            "4-Color (RYBW)",
            "d5a4e7d225ec5f6b5fddf64ee50b358303268a3b27113cb8ca4acec34ea94273",
            "865a4708302d96c8814a2572c7266ec863018bf2147fa7dabb6f3cfd0e836906",
        ),
        (
            "6c-cmyw",
            "6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy",
            "6-Color (CMYWGK 1296)",
            "e79b5eb07c7461e5f99b98c33bf0c5c8b2690ca549b8f1d6701d6d18e8d31a88",
            "e0b829dd96c8afd101dd2959e33ae17440a20af8a6ec1e3dde3a21e6ea266c63",
        ),
        (
            "6c-rybw",
            "6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy",
            "6-Color (RybwGK 1296)",
            "d65bdebb5fbbeb516c6047f1d3d586cc54a2ac16862deee4c48ba6f3bd159ee8",
            "e0b829dd96c8afd101dd2959e33ae17440a20af8a6ec1e3dde3a21e6ea266c63",
        ),
        (
            "8c",
            "8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
            "8-Color Max",
            "a23e79f411900ee99cf20136102997cae5a19d9545ef6509c605634700bf9d8e",
            "688a08fd9d162c26e51b4a56ac65ec7ed3b65b162a76e79e068e8e9dedaef7d2",
        ),
    ],
)
def test_load_lut_fixture_hashes(
    label: str,
    relative_path: str,
    color_mode: str,
    rgb_sha256: str,
    stacks_sha256: str,
) -> None:
    """Frozen runtime fixtures keep the backend RGB/recipe bytes stable."""
    from core.pipeline.processing_ops.lut_loader import load_lut

    loaded = load_lut(str(LUT_FIXTURES / relative_path), color_mode)
    rgb = np.ascontiguousarray(loaded["lut_rgb"], dtype=np.uint8)
    stacks = np.ascontiguousarray(loaded["ref_stacks"], dtype=np.int32)
    assert hashlib.sha256(rgb.tobytes()).hexdigest() == rgb_sha256, label
    assert hashlib.sha256(stacks.tobytes()).hexdigest() == stacks_sha256, label


def test_legacy_1296_helper_matches_calibration_selection() -> None:
    """The shared asset helper returns the calibration selection byte-for-byte."""
    from core import calibration
    from core.recipe_order import convert_recipe_between_orders
    from utils.lut_manager import LUTManager

    expected = np.asarray(
        [
            convert_recipe_between_orders(row, "Bottom2Top", "Top2Bottom")
            for row in calibration.get_top_1296_colors()
        ],
        dtype=np.int32,
    )
    actual = LUTManager._legacy_standard_stacks_for_count(1296)
    assert actual is not None
    np.testing.assert_array_equal(actual, expected)


def test_legacy_2468_asset_matches_calibration_selection(monkeypatch) -> None:
    """The bundled 2468 asset equals the extended selection, without importing it."""
    import sys

    from core import calibration
    from core.recipe_order import convert_recipe_between_orders
    from utils.lut_manager import LUTManager
    from config import get_asset_path

    base_5layer = [
        tuple(
            convert_recipe_between_orders(
                [index // 4**position % 4 for position in range(5)],
                "Bottom2Top",
                "Top2Bottom",
            )
        )
        for index in range(1024)
    ]
    expected = np.asarray(
        [(-1,) + row for row in base_5layer]
        + [tuple(row) for row in calibration.select_extended_1444_colors(base_5layer)],
        dtype=np.int32,
    )
    asset = np.load(get_asset_path("smart_5color_stacks.npy"))
    np.testing.assert_array_equal(asset, expected)
    assert asset.shape == (2468, 6)
    assert int(asset.min()) == -1

    monkeypatch.setitem(sys.modules, "core.calibration", None)
    actual = LUTManager._legacy_standard_stacks_for_count(2468)
    assert actual is not None
    np.testing.assert_array_equal(actual, expected)


def test_load_lut_five_color_fixture_matches_frozen_runtime(monkeypatch) -> None:
    """The 5-color fixture keeps its six-layer runtime tables without calibration."""
    import sys

    from core.pipeline.processing_ops.lut_loader import load_lut

    monkeypatch.setitem(sys.modules, "core.calibration", None)
    loaded = load_lut(str(FIVE_COLOR_FIXTURE), "5-Color Extended")

    rgb = np.ascontiguousarray(loaded["lut_rgb"], dtype=np.uint8)
    stacks = np.ascontiguousarray(loaded["ref_stacks"], dtype=np.int32)
    assert loaded["layer_count"] == 6
    assert rgb.shape == (2468, 3)
    assert stacks.shape == (2468, 6)
    assert hashlib.sha256(rgb.tobytes()).hexdigest() == (
        "8847ba31d7ac646a3532caef1741445705334740ab3562065103f78ccc09a1fc"
    )
    assert hashlib.sha256(stacks.tobytes()).hexdigest() == (
        "17719a8da0b5d4b9b2e784b402ccec7a458f31844e28c9a2ba7ffc96e56e351f"
    )
    np.testing.assert_array_equal(stacks[:1024, 0], -1)
    assert bool((stacks[1024:, 0] >= 0).all())


@pytest.mark.parametrize(
    ("relative_path", "color_mode"),
    [
        ("4c/Aliz&PLA&4色CMYW&20260223.npy", "4-Color (CMYW)"),
        ("4c/Aliz&PLA&4色RYBW&20260211.npy", "4-Color (RYBW)"),
    ],
)
def test_legacy_4color_helper_matches_loader(
    relative_path: str,
    color_mode: str,
) -> None:
    """The shared 4-color helper returns the loader's filtered RGB and recipes."""
    from core.pipeline.processing_ops.lut_loader import load_lut
    from utils.lut_manager import LUTManager

    path = LUT_FIXTURES / relative_path
    measured_rgb, _stacks, metadata = LUTManager.load_lut_with_metadata(str(path))
    helper_rgb, helper_stacks, channel_remap, dropped = (
        LUTManager._legacy_4color_runtime_rows(
            measured_rgb.reshape(-1, 3),
            color_mode,
        )
    )
    loaded = load_lut(str(path), color_mode)

    np.testing.assert_array_equal(helper_rgb, loaded["lut_rgb"])
    np.testing.assert_array_equal(helper_stacks, loaded["ref_stacks"])
    assert dropped == 0
    assert channel_remap.tolist() == [0, 1, 2, 3]
    assert metadata.color_mode == color_mode
