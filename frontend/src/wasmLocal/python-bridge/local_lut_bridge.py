"""Browser bridge glue for the shared LUT loader and matcher.

All parsing, recipe reconstruction and color matching stays in
``utils/lut_manager.py`` and ``lut_color_matcher.py``. This module only adapts
one MEMFS path to the subset the local page needs: canonical mode/palette
metadata, the RGB/recipe tables and a small cache of matcher-ready tables.
Keep it free of browser and MEMFS access so it can run in Pyodide and in the
Node bridge tests with the original modules.
"""

from __future__ import annotations

import hashlib
import re
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.spatial import KDTree

from config import ColorSystem
from core.color_matching_hue_aware import HueAwareColorMatcher
from core.pipeline.processing_ops.lut_color_matcher import (
    _rgb_to_lab,
    match_db_colors,
)
from utils.lut_manager import LUTManager

LOCAL_LUT_COLOR_LAYERS = 5
LOCAL_FIVE_COLOR_LAYERS = 6
_MAX_SWATCHES = 12
_LUT_RUNTIME_CACHE_LIMIT = 4
_SUPPORTED_RUNTIME_PREFIXES = ("4-Color", "5-Color", "6-Color", "8-Color")
_SUPPORTED_FORMATS = frozenset({"json", "npy", "npz", "msgpack"})


def local_lut_layer_count(color_mode: str) -> int:
    """Colour layers a supported local LUT mode prints."""
    return LOCAL_FIVE_COLOR_LAYERS if color_mode.startswith("5-Color") else LOCAL_LUT_COLOR_LAYERS


@dataclass(frozen=True)
class _LutRuntime:
    """Matcher-ready tables for one loaded LUT."""

    rgb: np.ndarray
    stacks: np.ndarray
    lut_lab: np.ndarray
    kdtree: KDTree
    slot_names: tuple[str, ...]
    slot_colors: tuple[str, ...]
    base_channel_index: int


_LUT_RUNTIME_CACHE: OrderedDict[str, _LutRuntime] = OrderedDict()


def _lut_cache_key(file_name: str, raw_bytes: bytes) -> str:
    digest = hashlib.sha256()
    digest.update(raw_bytes)
    digest.update(b"\x00")
    digest.update(str(file_name).encode("utf-8"))
    return digest.hexdigest()


def _remember_lut_runtime(handle: str, runtime: _LutRuntime) -> None:
    _LUT_RUNTIME_CACHE.pop(handle, None)
    _LUT_RUNTIME_CACHE[handle] = runtime
    while len(_LUT_RUNTIME_CACHE) > _LUT_RUNTIME_CACHE_LIMIT:
        _LUT_RUNTIME_CACHE.popitem(last=False)


class LocalLutBridgeError(ValueError):
    """A local-page LUT failure with a stable code for the TypeScript UI."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = str(code)


def _file_format(file_path: str) -> str:
    suffix = Path(file_path).suffix.lower().lstrip(".")
    if suffix not in _SUPPORTED_FORMATS:
        raise LocalLutBridgeError(
            "unsupported-format",
            f"Unsupported LUT extension {suffix or '(none)'}",
        )
    return suffix


def _channel_count_for_mode(color_mode: str) -> int | None:
    if color_mode.startswith("BW"):
        return 2
    for prefix, count in (
        ("4-Color", 4),
        ("5-Color", 5),
        ("6-Color", 6),
        ("8-Color", 8),
    ):
        if color_mode.startswith(prefix):
            return count
    return None


def _reconcile_npy_color_mode(color_mode: str, color_count: int) -> str:
    """Pick the mode variant from the row count when an NPY name is ambiguous.

    Legacy NPYs carry no metadata. The manager infers a mode from the file name,
    which can miss directory-only markers such as ``6c/``; the canonical row
    count still identifies the mode and its RYBW/CMYW variant.
    """
    upper = color_mode.upper()
    if color_count == 1296:
        return (
            "6-Color (RYBWGK 1296)"
            if "RYBW" in upper
            else "6-Color (CMYWGK 1296)"
        )
    if color_count == 2738:
        return "8-Color Max"
    if color_count == 2468:
        return "5-Color Extended"
    if color_count == 32 or 30 <= color_count <= 36:
        return "BW (Black & White)"
    if color_count == 1024:
        return "4-Color (RYBW)" if "RYBW" in upper else "4-Color (CMYW)"
    return color_mode


def _canonical_slot_definition(
    color_mode: str,
) -> tuple[list[str], list[str]]:
    color_conf = ColorSystem.get(color_mode)
    slots = [str(slot) for slot in (color_conf.get("slots") or [])]
    preview = color_conf.get("preview") or {}
    colors: list[str] = []
    for index in range(len(slots)):
        rgba = preview.get(index)
        if rgba and len(rgba) >= 3:
            colors.append(
                "#{:02x}{:02x}{:02x}".format(
                    int(rgba[0]),
                    int(rgba[1]),
                    int(rgba[2]),
                )
            )
        else:
            colors.append("#ffffff")
    return slots, colors


def _normalize_hex(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})", value.strip())
    if not match:
        return None
    raw = match.group(1).lower()
    if len(raw) == 3:
        raw = "".join(part + part for part in raw)
    return f"#{raw}"


def _hex_from_rgb(rgb: np.ndarray) -> str:
    return "#{:02x}{:02x}{:02x}".format(
        int(max(0, min(255, round(float(rgb[0]))))),
        int(max(0, min(255, round(float(rgb[1]))))),
        int(max(0, min(255, round(float(rgb[2]))))),
    )


def _canonical_slot_index(slots: list[str], color: str) -> int:
    lowered = color.strip().lower()
    exact = next(
        (index for index, slot in enumerate(slots) if slot.lower() == lowered),
        -1,
    )
    if exact >= 0:
        return exact
    parenthetical = re.search(r"\(([^()]*)\)", lowered)
    if parenthetical:
        inner = parenthetical.group(1).strip()
        by_parenthetical = next(
            (index for index, slot in enumerate(slots) if slot.lower() == inner),
            -1,
        )
        if by_parenthetical >= 0:
            return by_parenthetical
    return next(
        (index for index, slot in enumerate(slots) if lowered in slot.lower()),
        -1,
    )


def _palette_entries(metadata) -> list[dict[str, object]]:
    entries: list[dict[str, object]] = []
    for entry in metadata.palette:
        color = str(entry.color or "").strip()
        if not color:
            continue
        entries.append(
            {
                "color": color,
                "material": str(entry.material or "PLA Basic"),
                "hexColor": _normalize_hex(entry.hex_color),
                "colorName": (
                    str(entry.color_name).strip()
                    if entry.color_name is not None and str(entry.color_name).strip()
                    else None
                ),
            }
        )
    return entries


def _slot_definition(
    color_mode: str,
    palette: list[dict[str, object]],
    *,
    use_palette: bool,
) -> tuple[list[str], list[str], int]:
    canonical_slots, canonical_colors = _canonical_slot_definition(color_mode)
    if not use_palette or not palette:
        return canonical_slots, canonical_colors, 0

    names = [str(entry["color"]) for entry in palette]
    colors: list[str] = []
    for index, entry in enumerate(palette):
        hex_color = _normalize_hex(entry.get("hexColor"))
        if hex_color:
            colors.append(hex_color)
            continue
        canonical_index = _canonical_slot_index(canonical_slots, names[index])
        if canonical_index < 0:
            canonical_index = index if index < len(canonical_colors) else -1
        colors.append(
            canonical_colors[canonical_index]
            if 0 <= canonical_index < len(canonical_colors)
            else "#ffffff"
        )
    backing_index = next(
        (index for index, name in enumerate(names) if "white" in name.lower()),
        0,
    )
    return names, colors, backing_index


def _swatches(
    palette: list[dict[str, object]],
    rgb: np.ndarray,
) -> list[str]:
    result: list[str] = []

    def add(value: object) -> None:
        hex_color = _normalize_hex(value)
        if hex_color and hex_color not in result and len(result) < _MAX_SWATCHES:
            result.append(hex_color)

    for entry in palette:
        add(entry.get("hexColor"))

    color_count = int(rgb.shape[0])
    limit = min(_MAX_SWATCHES, color_count)
    for slot in range(limit):
        index = 0 if limit == 1 else (slot * (color_count - 1)) // (limit - 1)
        add(_hex_from_rgb(rgb[index]))
    return result


def _stack_rows(
    color_mode: str,
    measured_rgb: np.ndarray,
    stacks: np.ndarray | None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    """Return runtime RGB, Top2Bottom stacks, channel remap and dropped rows."""
    if stacks is not None:
        stack_array = np.asarray(stacks, dtype=np.int32)
        if (
            stack_array.ndim != 2
            or stack_array.shape[0] != measured_rgb.shape[0]
            or stack_array.shape[1] <= 0
        ):
            raise LocalLutBridgeError(
                "lut-recipes-missing",
                "LUT RGB and recipe rows disagree",
            )
        return (
            measured_rgb,
            stack_array,
            np.arange(stack_array.shape[1], dtype=np.int32),
            0,
        )

    if color_mode.startswith("4-Color"):
        runtime_rgb, runtime_stacks, channel_remap, dropped = (
            LUTManager._legacy_4color_runtime_rows(measured_rgb, color_mode)
        )
        return runtime_rgb, runtime_stacks, channel_remap, dropped

    if color_mode.startswith("5-Color"):
        standard = LUTManager._legacy_standard_stacks_for_count(2468)
    elif color_mode.startswith("6-Color"):
        standard = LUTManager._legacy_standard_stacks_for_count(1296)
    elif color_mode.startswith("8-Color"):
        standard = LUTManager._legacy_standard_stacks_for_count(2738)
    else:
        standard = None
    if standard is None:
        raise LocalLutBridgeError(
            "lut-recipes-missing",
            f"No shared legacy recipes exist for {color_mode}",
        )

    row_count = min(
        int(standard.shape[0]),
        int(measured_rgb.shape[0]),
    )
    if row_count <= 0:
        raise LocalLutBridgeError("lut-empty", "LUT has no usable rows")
    return (
        measured_rgb[:row_count],
        np.asarray(standard[:row_count], dtype=np.int32),
        np.arange(int(standard.shape[1]), dtype=np.int32),
        0,
    )


def _validate_runtime(
    *,
    file_format: str,
    color_mode: str,
    measured_rgb: np.ndarray,
    stacks: np.ndarray | None,
    metadata,
    slot_names: list[str],
    channel_count: int | None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, int, int]:
    if not color_mode.startswith(_SUPPORTED_RUNTIME_PREFIXES):
        raise LocalLutBridgeError(
            "lut-mode-unsupported",
            f"Local LUT generation supports 4-, 5-, 6- and 8-color lookup tables; {color_mode or 'unknown'} is not supported yet",
        )
    if file_format == "npz" and stacks is None:
        raise LocalLutBridgeError(
            "lut-recipes-missing",
            "NPZ LUTs must include a stacks array for the local mesh path",
        )
    if channel_count is None or len(slot_names) != channel_count:
        raise LocalLutBridgeError(
            "lut-palette",
            f"Local LUT generation needs exactly {channel_count or 0} palette entries for {color_mode}; this LUT has {len(slot_names)}",
        )

    runtime_rgb, runtime_stacks, channel_remap, dropped = _stack_rows(
        color_mode,
        measured_rgb,
        stacks,
    )
    if stacks is not None:
        channel_remap = np.arange(len(slot_names), dtype=np.int32)
    layer_count = int(runtime_stacks.shape[1])
    expected_layers = local_lut_layer_count(color_mode)
    if layer_count != expected_layers:
        raise LocalLutBridgeError(
            "lut-layer-count",
            f"Local {color_mode} generation needs {expected_layers}-layer recipes; this LUT has {layer_count}",
        )
    if str(getattr(metadata, "layer_order", "Top2Bottom") or "Top2Bottom") != "Top2Bottom":
        raise LocalLutBridgeError(
            "lut-layer-order",
            f"Local LUT generation supports Top2Bottom recipes only; this LUT declares {metadata.layer_order}",
        )
    if runtime_stacks.size and int(runtime_stacks.min()) < -1:
        raise LocalLutBridgeError(
            "lut-recipe-member",
            f"Recipe member {int(runtime_stacks.min())} is below the Air sentinel (-1)",
        )
    if runtime_stacks.size and int(runtime_stacks.max()) >= len(slot_names):
        raise LocalLutBridgeError(
            "lut-recipe-member",
            f"Recipe member {int(runtime_stacks.max())} is outside the {len(slot_names)}-slot palette",
        )
    if runtime_stacks.shape[0] * 3 != runtime_rgb.size:
        raise LocalLutBridgeError(
            "lut-table-unsupported",
            "LUT RGB and recipe row counts disagree",
        )
    return (
        runtime_rgb,
        runtime_stacks,
        channel_remap,
        dropped,
        layer_count,
    )


def get_lut_runtime(handle: str) -> _LutRuntime:
    """Return the cached matcher-ready tables for a loaded LUT handle."""
    runtime = _LUT_RUNTIME_CACHE.get(str(handle))
    if runtime is None:
        raise LocalLutBridgeError(
            "lut-cache-miss",
            "The LUT runtime cache no longer holds this LUT; reload it before generating",
        )
    return runtime


def match_centers(
    handle: str,
    centers_u8,
    *,
    hue_weight: float = 0.0,
    chroma_gate: float = 0.0,
    use_lut_constrained: bool = False,
) -> np.ndarray:
    """Match RGB centres against the cached LUT through the shared DB matcher.

    ``handle`` is the digest returned by ``load_local_lut`` for the same raw
    bytes and filename. Returns one LUT row index per centre, with the backend
    tie-break and neutral-preference behavior. A positive ``hue_weight`` builds
    the same ``HueAwareColorMatcher`` as ``LuminaImageProcessor`` from the
    cached filtered RGB/Lab rows; LUT-constrained matching disables it first,
    matching ``_disable_hue_protection_for_lut_matching``.
    """
    runtime = get_lut_runtime(handle)
    matcher = None
    if use_lut_constrained:
        hue_weight = 0.0
    if hue_weight > 0:
        matcher = HueAwareColorMatcher(
            runtime.rgb,
            runtime.lut_lab,
            hue_weight=hue_weight,
            chroma_gate=chroma_gate,
        )
    centers = np.ascontiguousarray(centers_u8, dtype=np.uint8).reshape(-1, 3)
    indices, _distances = match_db_colors(
        centers,
        runtime.lut_lab,
        runtime.kdtree,
        lut_rgb=runtime.rgb,
        hue_matcher=matcher,
    )
    return np.asarray(indices, dtype=np.int32)


def load_local_lut(file_path: str, require_runtime: bool = False) -> dict:
    """Load one LUT through ``LUTManager`` and return the local-page payload.

    With ``require_runtime=False`` this is metadata-only and accepts unsupported
    color modes so the library can list them with an explicit warning. With
    ``require_runtime=True`` the 4/5/6/8-color recipes are validated, returned and
    cached for ``match_centers``.
    """
    path = Path(file_path)
    try:
        file_format = _file_format(str(path))
        raw_bytes = path.read_bytes()
        measured, stacks, metadata = LUTManager.load_lut_with_metadata(str(path))
    except LocalLutBridgeError as exc:
        return {"ok": False, "code": exc.code, "message": str(exc)}
    except Exception as exc:
        return {
            "ok": False,
            "code": "read-failed",
            "message": f"LUT file could not be loaded: {type(exc).__name__}: {exc}",
        }

    measured_rgb = np.asarray(
        measured if measured is not None else np.zeros((0, 3), dtype=np.uint8),
        dtype=np.uint8,
    ).reshape(-1, 3)
    if measured_rgb.shape[0] == 0:
        empty_codes = {
            "json": "invalid-json",
            "npy": "invalid-npy",
            "npz": "invalid-npz",
            "msgpack": "invalid-json-entries",
        }
        return {
            "ok": False,
            "code": empty_codes.get(file_format, "lut-empty"),
            "message": "LUT file contains no color rows",
        }

    color_mode = metadata.color_mode or LUTManager.infer_color_mode(
        path.stem,
        str(path),
    )
    color_mode = (
        LUTManager._canonicalize_legacy_color_mode(color_mode) or color_mode
    )
    if file_format == "npy":
        color_mode = _reconcile_npy_color_mode(
            color_mode,
            int(measured_rgb.shape[0]),
        )
    channel_count = _channel_count_for_mode(color_mode)
    palette = _palette_entries(metadata) if file_format != "npy" else []
    slot_names, slot_colors, backing_index = _slot_definition(
        color_mode,
        palette,
        use_palette=file_format != "npy",
    )

    result = {
        "ok": True,
        "name": path.stem,
        "format": file_format,
        "color_mode": color_mode,
        "channel_count": channel_count,
        "color_count": int(measured_rgb.shape[0]),
        "row_count": int(measured_rgb.shape[0]),
        "layer_count": (
            local_lut_layer_count(color_mode)
            if color_mode.startswith(_SUPPORTED_RUNTIME_PREFIXES)
            else int(metadata.max_color_layers or LOCAL_LUT_COLOR_LAYERS)
        ),
        "palette": palette,
        "swatches": _swatches(palette, measured_rgb),
        "base_channel_index": int(metadata.base_channel_idx or 0),
        "slot_names": slot_names,
        "slot_colors": slot_colors,
        "backing_index": int(backing_index),
        "dropped_rows": 0,
        "channel_remap": [],
        "layer_order": str(
            getattr(metadata, "layer_order", "Top2Bottom") or "Top2Bottom"
        ),
        "has_rgb": False,
        "has_stacks": False,
    }

    if not require_runtime:
        return result

    try:
        (
            runtime_rgb,
            runtime_stacks,
            channel_remap,
            dropped,
            layer_count,
        ) = _validate_runtime(
            file_format=file_format,
            color_mode=color_mode,
            measured_rgb=measured_rgb,
            stacks=stacks,
            metadata=metadata,
            slot_names=slot_names,
            channel_count=channel_count,
        )
    except LocalLutBridgeError as exc:
        return {"ok": False, "code": exc.code, "message": str(exc)}

    runtime_rgb = np.ascontiguousarray(runtime_rgb, dtype=np.uint8)
    runtime_stacks = np.ascontiguousarray(runtime_stacks, dtype=np.int32)
    handle = _lut_cache_key(path.name, raw_bytes)
    lut_lab = _rgb_to_lab(runtime_rgb)
    _remember_lut_runtime(
        handle,
        _LutRuntime(
            rgb=runtime_rgb,
            stacks=runtime_stacks,
            lut_lab=lut_lab,
            kdtree=KDTree(lut_lab),
            slot_names=tuple(slot_names),
            slot_colors=tuple(slot_colors),
            base_channel_index=int(metadata.base_channel_idx or 0),
        ),
    )
    result.update(
        {
            "handle": handle,
            "row_count": int(runtime_stacks.shape[0]),
            "layer_count": int(layer_count),
            "dropped_rows": int(dropped),
            "channel_remap": [int(value) for value in channel_remap],
            "has_rgb": True,
            "has_stacks": True,
        }
    )
    result["_rgb"] = runtime_rgb
    result["_stacks"] = runtime_stacks
    return result
