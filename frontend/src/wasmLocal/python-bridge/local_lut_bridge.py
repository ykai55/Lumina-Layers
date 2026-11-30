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
import time
from collections import OrderedDict
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np
from scipy.spatial import KDTree

from config import ColorSystem, get_asset_path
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


def _lut_merger_class():
    """Import the shared merger lazily so plain LUT reads skip colormath."""
    from core.lut_merger import LUTMerger

    return LUTMerger


def _dedupe_messages(messages: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for message in messages:
        if message and message not in seen:
            seen.add(message)
            result.append(message)
    return result


def _palette_payload(metadata) -> list[dict[str, object]]:
    return [
        {
            "color": str(entry.color),
            "material": str(entry.material or "PLA Basic"),
            "hex_color": entry.hex_color,
            "color_name": entry.color_name,
        }
        for entry in metadata.palette
    ]


def local_lut_info(file_path: str) -> dict:
    """Return the backend ``LutInfoResponse`` shape for one local LUT."""
    try:
        loaded = load_local_lut(file_path, require_runtime=False)
        if not loaded.get("ok"):
            return loaded
        _rgb, _stacks, metadata = LUTManager.load_lut_with_metadata(file_path)
    except Exception as exc:
        return {
            "ok": False,
            "code": "read-failed",
            "message": f"LUT info could not be loaded: {type(exc).__name__}: {exc}",
        }
    return {
        "ok": True,
        "info": {
            "name": loaded["name"],
            "color_mode": loaded["color_mode"],
            "color_count": int(loaded["color_count"]),
            "palette": _palette_payload(metadata),
            "max_color_layers": int(metadata.max_color_layers),
            "layer_height_mm": float(metadata.layer_height_mm),
            "line_width_mm": float(metadata.line_width_mm),
            "base_layers": int(metadata.base_layers),
            "base_channel_idx": int(metadata.base_channel_idx),
            "layer_order": str(metadata.layer_order),
            "schema_version": metadata.get_schema_version(),
            "capabilities": metadata.get_capabilities(),
            "supports_predictive_match": bool(metadata.supports_predictive_match()),
            "supports_dynamic_layer_height": bool(
                metadata.supports_dynamic_layer_height()
            ),
            "supports_dynamic_layer_count": bool(
                metadata.supports_dynamic_layer_count()
            ),
            "supports_custom_recipe": bool(metadata.supports_custom_recipe()),
            "source_kind": metadata.get_source_kind(),
            "supported_modes": metadata.get_supported_modes(),
        },
    }


def _merge_metadata_for_path(path: str) -> object:
    """Return metadata with the same NPY mode/palette reconciliation as the bridge."""
    metadata = LUTManager.load_lut_with_metadata(path)[2]
    if Path(path).suffix.lower() == ".npy":
        rgb = np.load(path).reshape(-1, 3)
        color_count = int(rgb.shape[0])
        detected_mode = LUTManager.infer_color_mode(Path(path).name, path)
        metadata = LUTManager.infer_default_metadata(
            Path(path).stem,
            path,
            color_count,
            color_mode=_reconcile_npy_color_mode(
                f"{detected_mode} {LUTManager.infer_color_mode(Path(path).stem, path)}",
                color_count,
            ),
        )
        # 8-color default slots are labelled "Slot N (White)"; the merged
        # palette and recipe reindex use canonical color names.
        for entry in metadata.palette:
            match = re.search(r"\(([^()]*)\)", str(entry.color or ""))
            if match:
                entry.color = match.group(1).strip()
    return metadata


def local_lut_merge(
    file_paths: list[str],
    primary_index: int,
    secondary_indices: list[int],
    dedup_threshold: float,
    output_dir: str,
    source_names: list[str] | None = None,
) -> dict:
    """Merge local LUT files with the shared backend merger and save the result.

    The output format matches ``POST /api/lut/merge``: keyed JSON when every
    input is JSON, otherwise an ``.npz`` with the merged RGB/recipe tables.
    """
    LUTMerger = _lut_merger_class()
    try:
        primary_path = file_paths[primary_index]
        primary_mode, _primary_count = LUTMerger.detect_color_mode(primary_path)
        if primary_mode not in {"6-Color", "8-Color", "8-Color Max"}:
            return {
                "ok": False,
                "code": "merge-failed",
                "message": "Primary LUT must be 6-Color or 8-Color",
            }

        primary_rgb, primary_stacks = LUTMerger.load_lut_with_stacks(
            primary_path,
            primary_mode,
        )
        entries = [(primary_rgb, primary_stacks, primary_mode)]
        all_modes = [primary_mode]
        all_paths = [primary_path]
        all_names = [(source_names or [None] * len(file_paths))[primary_index] or Path(primary_path).stem]

        for index in secondary_indices:
            secondary_path = file_paths[index]
            secondary_mode, _count = LUTMerger.detect_color_mode(secondary_path)
            if secondary_mode == "Merged":
                continue
            secondary_rgb, secondary_stacks = LUTMerger.load_lut_with_stacks(
                secondary_path,
                secondary_mode,
            )
            entries.append((secondary_rgb, secondary_stacks, secondary_mode))
            all_modes.append(secondary_mode)
            all_paths.append(secondary_path)
            all_names.append((source_names or [None] * len(file_paths))[index] or Path(secondary_path).stem)

        if len(entries) < 2:
            return {
                "ok": False,
                "code": "merge-failed",
                "message": "At least one secondary LUT is required",
            }

        valid, error_message = LUTMerger.validate_compatibility(all_modes)
        if not valid:
            return {"ok": False, "code": "merge-failed", "message": error_message}

        all_json = all(path.lower().endswith(".json") for path in all_paths)
        # Load metadata for every input so the merged NPZ can carry the same
        # palette and print parameters as the keyed-JSON output.
        metadata_list = [
            _merge_metadata_for_path(path) for path in all_paths
        ]

        merged_rgb, merged_stacks, stats = LUTMerger.merge_luts(
            entries,
            dedup_threshold=dedup_threshold,
            metadata_list=metadata_list,
            source_names=all_names,
        )

        merged_metadata = stats.get("merged_metadata")
        if all_json and merged_metadata is None:
            merged_metadata = LUTManager.load_lut_with_metadata(primary_path)[2]

        Path(output_dir).mkdir(parents=True, exist_ok=True)
        output_ext = ".json" if all_json else ".npz"
        output_name = (
            f"Merged_{'+'.join(all_modes)}_{time.strftime('%Y%m%d_%H%M%S')}"
            f"{output_ext}"
        )
        output_path = str(Path(output_dir) / output_name)
        if all_json:
            json_stacks = LUTMerger.reindex_canonical_stacks_for_palette(
                merged_stacks,
                merged_metadata.palette,
            )
            LUTManager.save_keyed_json(
                output_path,
                merged_rgb,
                json_stacks,
                merged_metadata,
                sources=stats.get("entry_sources"),
            )
        elif merged_metadata is not None:
            # Keep the backend NPZ keys and add metadata_json so the browser
            # library can list and generate with the merged file. Recipes are
            # reindexed to the merged palette like the keyed-JSON path.
            merged_stacks = LUTMerger.reindex_canonical_stacks_for_palette(
                merged_stacks,
                merged_metadata.palette,
            )
            LUTManager.save_npz_with_metadata(
                output_path,
                merged_rgb,
                merged_stacks,
                merged_metadata,
            )
        else:
            LUTMerger.save_merged_lut(merged_rgb, merged_stacks, output_path)

        response_palette = (
            _palette_payload(merged_metadata) if merged_metadata is not None else []
        )
        return {
            "ok": True,
            "file_format": output_ext.lstrip("."),
            "response": {
                "status": "success",
                "message": (
                    f"Merged {stats['total_before']} colors → "
                    f"{stats['total_after']} colors"
                ),
                "filename": output_name,
                "stats": {
                    "total_before": int(stats["total_before"]),
                    "total_after": int(stats["total_after"]),
                    "exact_dupes": int(stats["exact_dupes"]),
                    "similar_removed": int(stats["similar_removed"]),
                },
                "palette": response_palette,
                "warnings": _dedupe_messages(list(stats.get("warnings", []))),
            },
        }
    except Exception as exc:
        return {
            "ok": False,
            "code": "merge-failed",
            "message": f"LUT merge failed: {type(exc).__name__}: {exc}",
        }


def local_lut_compare(
    file_path_a: str,
    file_path_b: str,
    top_n: int = 10,
    name_a: str | None = None,
    name_b: str | None = None,
) -> dict:
    """Compare two local LUT files with the shared backend comparison."""
    from config import LUTMetadata, get_schema_version

    LUTMerger = _lut_merger_class()
    try:
        mode_a, _count_a = LUTMerger.detect_color_mode(file_path_a)
        mode_b, _count_b = LUTMerger.detect_color_mode(file_path_b)
        rgb_a, stacks_a = LUTMerger.load_lut_with_stacks(file_path_a, mode_a)
        rgb_b, stacks_b = LUTMerger.load_lut_with_stacks(file_path_b, mode_b)

        try:
            _rgb, _stacks, metadata_a = LUTManager.load_lut_with_metadata(file_path_a)
        except Exception:
            metadata_a = LUTMetadata(color_mode=mode_a)
        try:
            _rgb, _stacks, metadata_b = LUTManager.load_lut_with_metadata(file_path_b)
        except Exception:
            metadata_b = LUTMetadata(color_mode=mode_b)

        compare_result = LUTMerger.compare_luts_by_recipe(
            rgb_a,
            stacks_a,
            rgb_b,
            stacks_b,
            top_n=top_n,
        )
        warnings = list(compare_result.get("warnings", []))
        if mode_a != mode_b:
            warnings.append(f"color_mode 不一致: {mode_a} vs {mode_b}")
        if stacks_a.ndim == 2 and stacks_b.ndim == 2:
            if stacks_a.shape[1] != stacks_b.shape[1]:
                warnings.append(
                    f"recipe layer count differs: {stacks_a.shape[1]} vs {stacks_b.shape[1]}"
                )
        _compatible, parameter_warnings = LUTMerger.validate_print_params(
            [metadata_a, metadata_b]
        )
        warnings.extend(parameter_warnings)
        if get_schema_version(metadata_a) != get_schema_version(metadata_b):
            warnings.append(
                "schema_version differs: "
                f"{get_schema_version(metadata_a)} vs {get_schema_version(metadata_b)}"
            )
        if (
            metadata_a.supports_predictive_match()
            != metadata_b.supports_predictive_match()
        ):
            warnings.append(
                "predictive support differs: "
                f"{metadata_a.supports_predictive_match()} vs "
                f"{metadata_b.supports_predictive_match()}"
            )
        if (
            metadata_a.supports_dynamic_layer_height()
            != metadata_b.supports_dynamic_layer_height()
        ):
            warnings.append(
                "dynamic_layer_height support differs: "
                f"{metadata_a.supports_dynamic_layer_height()} vs "
                f"{metadata_b.supports_dynamic_layer_height()}"
            )

        stats = compare_result["stats"]
        if stats["matched_recipe_count"] == 0:
            warnings.append("No shared recipes found; comparison metrics are zeroed.")
        warnings = _dedupe_messages(warnings)
        display_a = name_a or Path(file_path_a).stem
        display_b = name_b or Path(file_path_b).stem
        return {
            "ok": True,
            "response": {
                "status": "success",
                "message": (
                    f"Compared {stats['matched_recipe_count']} shared recipes "
                    f"between {display_a} and {display_b}"
                ),
                "lut_a_name": display_a,
                "lut_b_name": display_b,
                "lut_a_mode": mode_a,
                "lut_b_mode": mode_b,
                "stats": stats,
                "warnings": warnings,
                "worst_diffs": compare_result["worst_diffs"],
            },
        }
    except Exception as exc:
        return {
            "ok": False,
            "code": "compare-failed",
            "message": f"LUT compare failed: {type(exc).__name__}: {exc}",
        }


def _local_details_service():
    """Build the shared detail service around one MEMFS work directory."""
    from core.lut_details.aliases import AliasResolver
    from core.lut_details.catalog import LutCatalogIndexer
    from core.lut_details.parser import LutParser
    from core.lut_details.service import LutDetailService

    preset_dir = Path("/tmp/lut-op")
    preset_dir.mkdir(parents=True, exist_ok=True)
    alias_resolver = AliasResolver.from_file(
        Path(get_asset_path("lut_details_aliases.json"))
    )
    parser = LutParser()
    indexer = LutCatalogIndexer(
        preset_dir=preset_dir,
        alias_resolver=alias_resolver,
        parser=parser,
    )
    return LutDetailService(
        preset_dir=preset_dir,
        alias_resolver=alias_resolver,
        parser=parser,
        indexer=indexer,
    )


def _details_point_payload(point) -> dict:
    if hasattr(point, "l"):
        return {
            "l": float(point.l),
            "a": float(point.a),
            "b": float(point.b),
            "hex_color": point.hex_color,
            "rgb": list(point.rgb),
            "label": point.label,
        }
    return {
        "x": float(point.x),
        "y": float(point.y),
        "hex_color": point.hex_color,
        "rgb": list(point.rgb),
        "label": point.label,
    }


def _axis_range_payload(axis_range) -> dict:
    return {"min": float(axis_range.min), "max": float(axis_range.max)}


def local_lut_details(file_path: str, display_name: str | None = None) -> dict:
    """Return the backend ``LutDetailsResponse`` shape for one local LUT."""
    try:
        service = _local_details_service()
        name = display_name or Path(file_path).stem
        detail = service.get_lut_details_from_path(name, Path(file_path))
        if Path(file_path).suffix.lower() == ".npy":
            detail = replace(
                detail,
                color_mode=_reconcile_npy_color_mode(
                    detail.color_mode,
                    int(detail.color_count),
                ),
            )
    except Exception as exc:
        return {
            "ok": False,
            "code": "details-failed",
            "message": f"LUT details failed: {type(exc).__name__}: {exc}",
        }
    coverage = detail.coverage_stats
    return {
        "ok": True,
        "detail": {
            "name": detail.name,
            "path": name,
            "manufacturer": detail.manufacturer,
            "manufacturer_source": detail.manufacturer_source,
            "material_type": detail.material_type,
            "material_source": detail.material_source,
            "color_mode": detail.color_mode,
            "color_count": int(detail.color_count),
            "source_kind": detail.source_kind,
            "schema_version": detail.schema_version,
            "capabilities": list(detail.capabilities),
            "supported_modes": list(detail.supported_modes),
            "raw_metadata": detail.raw_metadata,
            "palette": list(detail.palette),
            "coverage_stats": {
                "entry_count": int(coverage.entry_count),
                "plotted_point_count": int(coverage.plotted_point_count),
                "l_range": _axis_range_payload(coverage.l_range),
                "a_range": _axis_range_payload(coverage.a_range),
                "b_range": _axis_range_payload(coverage.b_range),
                "r_range": _axis_range_payload(coverage.r_range),
                "g_range": _axis_range_payload(coverage.g_range),
                "b_rgb_range": _axis_range_payload(coverage.b_rgb_range),
            },
            "lab_points": [
                _details_point_payload(point) for point in detail.lab_points
            ],
            "lab_points_3d": [
                _details_point_payload(point) for point in detail.lab_points_3d
            ],
            "lab_hull": [
                {"x": float(point[0]), "y": float(point[1])}
                for point in detail.lab_hull
            ],
            "rgb_points": [
                _details_point_payload(point) for point in detail.rgb_points
            ],
            "max_color_layers": int(detail.max_color_layers),
            "layer_height_mm": float(detail.layer_height_mm),
            "line_width_mm": float(detail.line_width_mm),
            "base_layers": int(detail.base_layers),
            "base_channel_idx": int(detail.base_channel_idx),
            "layer_order": detail.layer_order,
        },
    }


def local_lut_smoke() -> dict:
    """Load the offline color-diff dependency and exercise the shared merger."""
    import numpy as np

    if not hasattr(np, "asscalar"):
        np.asscalar = lambda value: value.item()  # type: ignore[attr-defined]
    from colormath.color_conversions import convert_color
    from colormath.color_diff import delta_e_cie2000
    from colormath.color_objects import LabColor, sRGBColor

    red = convert_color(sRGBColor(1.0, 0.0, 0.0), LabColor)
    blue = convert_color(sRGBColor(0.0, 0.0, 1.0), LabColor)
    delta_e = float(delta_e_cie2000(red, blue))

    LUTMerger = _lut_merger_class()
    rgb = np.asarray(
        [[255, 0, 0], [250, 0, 0], [0, 0, 255]],
        dtype=np.uint8,
    )
    stacks = np.asarray(
        [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [1, 1, 1, 1, 1]],
        dtype=np.int32,
    )
    merged_rgb, merged_stacks, stats = LUTMerger.merge_luts(
        [(rgb, stacks, "6-Color")],
        dedup_threshold=3.0,
    )
    import colormath
    import networkx

    return {
        "ok": True,
        "colormath_version": getattr(colormath, "VERSION", ""),
        "networkx_version": str(getattr(networkx, "__version__", "")),
        "delta_e_red_blue": round(delta_e, 6),
        "merged_rows": int(merged_rgb.shape[0]),
        "merged_layers": int(merged_stacks.shape[1]),
        "total_before": int(stats["total_before"]),
        "total_after": int(stats["total_after"]),
        "similar_removed": int(stats["similar_removed"]),
    }
