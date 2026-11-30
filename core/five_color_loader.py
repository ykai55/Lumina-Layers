"""Shared LUT-to-ColorQueryEngine loading for five-color callers.

The API router and the browser bridge both need the same NPZ/keyed-JSON/NPY
loading, palette application and engine construction. This module owns that
path; callers keep their transport-specific response shaping, caching and
error translation.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from config import LUTMetadata
from core.five_color_combination import (
    ColorCountDetector,
    ColorQueryEngine,
    StackFileManager,
    StackLUTLoader,
)
from utils.lut_manager import LUTManager

LUT_LOAD_FAILED_DETAIL = (
    "Unable to load the selected LUT. Check that the file exists and uses a "
    "supported LUT format."
)
JSON_LUT_MISSING_RGB_DETAIL = (
    "The selected JSON LUT does not include readable RGB color data."
)
_SUPPORTED_FORMATS = frozenset({"json", "npy", "npz", "msgpack"})


class FiveColorLutError(ValueError):
    """A shared five-color load failure with a transport-neutral code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = str(code)
        self.message = str(message)


@dataclass(frozen=True)
class FiveColorEngineLoad:
    """One loaded engine and the metadata the swatch path needs."""

    engine: ColorQueryEngine
    metadata: LUTMetadata | None
    file_format: str


def _file_format(file_path: str) -> str:
    suffix = Path(file_path).suffix.lower().lstrip(".")
    if suffix not in _SUPPORTED_FORMATS:
        raise FiveColorLutError(
            "unsupported-format",
            f"Unsupported LUT extension {suffix or '(none)'}",
        )
    return suffix


def _load_npz_color_count(path: str, rgb_data: np.ndarray) -> int | None:
    try:
        with np.load(path, allow_pickle=False) as data:
            has_metadata = "metadata_json" in data.files
    except (OSError, ValueError):
        has_metadata = False

    if has_metadata:
        _, _, metadata = LUTManager.load_lut_with_metadata(path)
        return len(metadata.palette) if metadata.palette else None

    detected_count, _ = ColorCountDetector.detect_color_count(rgb_data)
    return detected_count if detected_count > 0 else None


def extract_sources_from_keyed_json(json_path: str) -> list[str]:
    """Extract per-entry ``source`` fields from a keyed JSON LUT file."""
    try:
        with open(json_path, "r", encoding="utf-8") as source:
            data = json.load(source)
        if isinstance(data, list):
            entries: list = data
        elif isinstance(data, dict):
            entries = data.get("entries", [])
        else:
            return []
        return [
            entry.get("source", "") if isinstance(entry, dict) else ""
            for entry in entries
        ]
    except (OSError, TypeError, ValueError):
        return []


def _apply_json_palette(
    engine: ColorQueryEngine,
    metadata: LUTMetadata,
) -> None:
    if not metadata.palette:
        return
    engine._palette_names = [entry.color for entry in metadata.palette]
    base_from_palette: list[tuple[int, int, int]] = []
    for entry in metadata.palette:
        if entry.hex_color:
            value = entry.hex_color.lstrip("#")
            if len(value) == 6:
                base_from_palette.append(
                    (int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16))
                )
            else:
                base_from_palette.append((128, 128, 128))
        else:
            base_from_palette.append((128, 128, 128))
    engine.base_colors = base_from_palette


def _build_engine(
    file_path: str,
    file_format: str,
) -> tuple[ColorQueryEngine, LUTMetadata | None]:
    if file_format == "npz":
        success, _message, stack_data, rgb_data = StackLUTLoader.load_npz_file(
            file_path
        )
        if not success:
            raise FiveColorLutError("invalid-npz", LUT_LOAD_FAILED_DETAIL)
        sources = StackLUTLoader.load_sources_from_json(file_path)
        engine = ColorQueryEngine(
            stack_lut=stack_data,
            lut_rgb=rgb_data,
            color_count=_load_npz_color_count(file_path, rgb_data),
            sources=sources,
        )
        return engine, None

    if file_format in {"json", "msgpack"}:
        rgb_data, stack_data, metadata = LUTManager.load_lut_with_metadata(
            file_path
        )
        if rgb_data is None or len(rgb_data) == 0:
            raise FiveColorLutError(
                "invalid-json" if file_format == "json" else "lut-empty",
                (
                    JSON_LUT_MISSING_RGB_DETAIL
                    if file_format == "json"
                    else LUT_LOAD_FAILED_DETAIL
                ),
            )
        color_count = len(metadata.palette) if metadata.palette else None
        if color_count is None:
            inferred_color_count = metadata.extensions.get("inferred_color_count")
            if isinstance(inferred_color_count, int):
                color_count = inferred_color_count
        sources = (
            extract_sources_from_keyed_json(file_path)
            if file_format == "json"
            else StackLUTLoader.load_sources_from_json(file_path)
        )
        stack_recipe_widths = metadata.extensions.get("stack_recipe_widths")
        if not isinstance(stack_recipe_widths, list):
            stack_recipe_widths = None
        engine = ColorQueryEngine(
            stack_lut=stack_data,
            lut_rgb=rgb_data,
            color_count=color_count,
            sources=sources,
            stack_recipe_widths=stack_recipe_widths,
        )
        engine._lut_metadata = metadata
        _apply_json_palette(engine, metadata)
        return engine, metadata

    success, _message, rgb_data = StackLUTLoader.load_lut_rgb(file_path)
    if not success:
        raise FiveColorLutError("invalid-npy", LUT_LOAD_FAILED_DETAIL)

    color_count, combination_count = ColorCountDetector.detect_color_count(rgb_data)
    if color_count == 0:
        raise FiveColorLutError(
            "lut-mode-unsupported",
            f"Unrecognized LUT format: {combination_count} combinations",
        )

    stack_path = StackFileManager.find_stack_file(color_count)
    stack_data = None
    if stack_path is not None:
        ok, _message, loaded_stack = StackLUTLoader.load_stack_lut(stack_path)
        if ok:
            stack_data = loaded_stack

    engine = ColorQueryEngine(
        stack_lut=stack_data,
        lut_rgb=rgb_data,
        color_count=color_count,
        sources=StackLUTLoader.load_sources_from_json(file_path),
    )
    return engine, None


def load_five_color_engine(file_path: str) -> FiveColorEngineLoad:
    """Load one supported LUT into the shared query engine."""
    file_format = _file_format(file_path)
    engine, metadata = _build_engine(file_path, file_format)
    return FiveColorEngineLoad(
        engine=engine,
        metadata=metadata,
        file_format=file_format,
    )
