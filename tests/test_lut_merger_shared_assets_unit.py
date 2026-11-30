"""LUT merger uses the shared recipe assets without importing calibration."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

from core.lut_merger import LUTMerger
from utils.lut_manager import LUTManager

FIXTURES = Path(__file__).resolve().parent / "fixtures"
FIVE_COLOR_LUT = (
    FIXTURES
    / "lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy"
)
SIX_COLOR_LUT = (
    FIXTURES
    / "frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy"
)


@pytest.fixture
def calibration_blocked():
    """Make ``core.calibration`` unimportable for the duration of one test."""
    previous = sys.modules.get("core.calibration")
    sys.modules["core.calibration"] = None
    try:
        yield
    finally:
        if previous is None:
            sys.modules.pop("core.calibration", None)
        else:
            sys.modules["core.calibration"] = previous


def test_five_color_reconstruction_uses_shared_asset(calibration_blocked):
    """The 2468-row NPY rebuilds from smart_5color_stacks.npy alone."""
    rgb, stacks = LUTMerger.load_lut_with_stacks(
        str(FIVE_COLOR_LUT),
        "5-Color Extended",
    )

    expected = LUTManager._legacy_standard_stacks_for_count(2468)
    assert rgb.shape == (2468, 3)
    assert expected is not None
    expected_canonical = LUTMerger.normalize_stacks_for_compare(
        expected,
        "5-Color Extended",
        str(FIVE_COLOR_LUT),
    )
    np.testing.assert_array_equal(stacks, expected_canonical)
    assert sys.modules.get("core.calibration") is None


def test_five_color_merge_round_trips_without_calibration(calibration_blocked):
    """Merge and compare keep the exact shared recipes when calibration is unavailable."""
    rgb, stacks = LUTMerger.load_lut_with_stacks(
        str(FIVE_COLOR_LUT),
        "5-Color Extended",
    )
    merged_rgb, merged_stacks, stats = LUTMerger.merge_luts(
        [(rgb, stacks, "5-Color Extended")],
        dedup_threshold=0.0,
    )

    unique_rows = {}
    for rgb_row, stack_row in zip(rgb.tolist(), stacks.tolist(), strict=True):
        unique_rows.setdefault(tuple(rgb_row), tuple(stack_row))
    expected_rgb = np.asarray(list(unique_rows.keys()), dtype=np.uint8)
    expected_stacks = np.asarray(list(unique_rows.values()), dtype=np.int32)

    np.testing.assert_array_equal(merged_rgb, expected_rgb)
    np.testing.assert_array_equal(merged_stacks, expected_stacks)
    assert stats["total_before"] == 2468
    assert stats["total_after"] == len(unique_rows)
    assert stats["exact_dupes"] == 2468 - len(unique_rows)
    assert stats["similar_removed"] == 0

    comparison = LUTMerger.compare_luts_by_recipe(
        rgb,
        stacks,
        rgb,
        stacks,
        top_n=10,
    )
    matched = len({tuple(row) for row in stacks.tolist()})
    assert comparison["stats"]["matched_recipe_count"] == matched
    assert comparison["stats"]["identical_rgb_count"] == matched
    assert comparison["stats"]["max_delta_e00"] == 0.0
    assert all(item["delta_e00"] == 0.0 for item in comparison["worst_diffs"])


def test_six_color_reconstruction_uses_shared_asset(calibration_blocked):
    """The 1296-row NPY rebuilds from smart_6color_stacks.npy alone."""
    rgb, stacks = LUTMerger.load_lut_with_stacks(
        str(SIX_COLOR_LUT),
        "6-Color",
    )

    expected = LUTManager._legacy_standard_stacks_for_count(1296)
    assert rgb.shape == (1296, 3)
    assert expected is not None
    expected_canonical = LUTMerger.normalize_stacks_for_compare(
        expected,
        "6-Color",
        str(SIX_COLOR_LUT),
    )
    np.testing.assert_array_equal(stacks, expected_canonical)
