"""Shared LUT mode/slot metadata used by the backend and the local bridge."""

from pathlib import Path

import pytest

from api.services.lut_presentation import build_lut_info_from_path
from config import ColorSystem
from core.pipeline.preview_color_utils import build_palette_preview_colors
from utils.lut_manager import LUTManager

FIXTURES = Path(__file__).resolve().parent / "fixtures"

CASES = [
    (
        "4c-cmyw",
        FIXTURES / "frozen_assets/luts/4c/Aliz&PLA&4色CMYW&20260223.npy",
        "4-Color (CMYW)",
        ["White", "Cyan", "Magenta", "Yellow"],
        ["#ffffff", "#0086d6", "#ec008c", "#f4ee2a"],
    ),
    (
        "4c-rybw",
        FIXTURES / "frozen_assets/luts/4c/Aliz&PLA&4色RYBW&20260211.npy",
        "4-Color (RYBW)",
        ["White", "Red", "Yellow", "Blue"],
        ["#ffffff", "#dc143c", "#ffe600", "#0064f0"],
    ),
    (
        "5c-extended",
        FIXTURES
        / "lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy",
        "5-Color Extended",
        ["White", "Red", "Yellow", "Blue", "Black"],
        ["#ffffff", "#dc143c", "#ffe600", "#0064f0", "#141414"],
    ),
    (
        "6c-cmyw",
        FIXTURES
        / "frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy",
        "6-Color (CMYWGK 1296)",
        ["White", "Cyan", "Magenta", "Green", "Yellow", "Black"],
        ["#ffffff", "#0086d6", "#ec008c", "#00ae42", "#f4ee2a", "#000000"],
    ),
    (
        "6c-rybw",
        FIXTURES
        / "frozen_assets/luts/6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy",
        "6-Color (RYBWGK 1296)",
        ["White", "Red", "Yellow", "Blue", "Green", "Black"],
        ["#ffffff", "#dc143c", "#ffe600", "#0064f0", "#00ae42", "#000000"],
    ),
    (
        "8c",
        FIXTURES
        / "frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
        "8-Color Max",
        [
            "Slot 1 (White)",
            "Slot 2 (Cyan)",
            "Slot 3 (Magenta)",
            "Slot 4 (Yellow)",
            "Slot 5 (Black)",
            "Slot 6 (Red)",
            "Slot 7 (Deep Blue)",
            "Slot 8 (Green)",
        ],
        [
            "#ffffff",
            "#0086d6",
            "#ec008c",
            "#f4ee2a",
            "#000000",
            "#c12e1f",
            "#0a2989",
            "#00ae42",
        ],
    ),
    (
        "4c-keyed-json",
        FIXTURES / "lut_regression/Custom/lumina_lut.json",
        "4-Color (RYBW)",
        ["White", "Red", "Yellow", "Blue"],
        ["#ffffff", "#dc143c", "#ffe600", "#0064f0"],
    ),
]


@pytest.mark.parametrize(
    (
        "label",
        "path",
        "expected_mode",
        "expected_slots",
        "expected_colors",
    ),
    CASES,
    ids=[case[0] for case in CASES],
)
def test_shared_slot_definition_matches_backend_lut_info(
    label: str,
    path: Path,
    expected_mode: str,
    expected_slots: list[str],
    expected_colors: list[str],
) -> None:
    rgb, _stacks, metadata = LUTManager.load_lut_with_metadata(str(path))
    color_count = int(rgb.reshape(-1, 3).shape[0])
    color_mode = metadata.color_mode
    if path.suffix.lower() == ".npy":
        color_mode = LUTManager.reconcile_npy_color_mode(color_mode, color_count)
    assert color_mode == expected_mode
    assert LUTManager.channel_count_for_color_mode(color_mode) == len(expected_slots)

    palette = list(metadata.palette) if path.suffix.lower() != ".npy" else None
    slot_names, slot_colors, backing_index = LUTManager.resolve_slot_definition(
        color_mode,
        palette,
    )
    assert slot_names == expected_slots
    assert slot_colors == expected_colors
    assert backing_index == 0

    if palette:
        palette_names, preview_colors = build_palette_preview_colors(
            palette,
            ColorSystem.get(color_mode),
        )
        assert palette_names == slot_names
        assert [
            LUTManager._rgba_to_hex(preview_colors[index])
            for index in range(len(palette_names))
        ] == slot_colors

    info = build_lut_info_from_path(str(path), label)
    assert info.color_mode == expected_mode
    assert [entry.color for entry in info.palette] == expected_slots
    assert info.base_channel_idx == 0


@pytest.mark.parametrize(
    ("color_mode", "color_count", "expected"),
    [
        ("4-Color (CMYW)", 1024, "4-Color (CMYW)"),
        ("4-Color (RYBW)", 1024, "4-Color (RYBW)"),
        ("4-Color (CMYW)", 1296, "6-Color (CMYWGK 1296)"),
        ("4-Color (RYBW)", 1296, "6-Color (RYBWGK 1296)"),
        ("Merged", 2468, "5-Color Extended"),
        ("Merged", 2738, "8-Color Max"),
        ("Merged", 32, "BW (Black & White)"),
        ("Merged", 33, "BW (Black & White)"),
    ],
)
def test_reconcile_npy_color_mode(
    color_mode: str,
    color_count: int,
    expected: str,
) -> None:
    assert LUTManager.reconcile_npy_color_mode(color_mode, color_count) == expected


def test_npy_lut_info_uses_the_reconciled_mode() -> None:
    path = FIXTURES / "frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy"
    info = build_lut_info_from_path(str(path), path.stem)
    assert info.color_mode == "6-Color (CMYWGK 1296)"
    assert [entry.color for entry in info.palette] == [
        "White",
        "Cyan",
        "Magenta",
        "Green",
        "Yellow",
        "Black",
    ]
