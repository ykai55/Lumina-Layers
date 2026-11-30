"""Browser bridge for the shared five-color query engine.

The query, match, recipe validation and swatch recipe assembly all call
``core/five_color_combination.py`` and ``core/recipe_swatch.py``. This module
only adapts one MEMFS LUT path to the backend router's response shapes and
caches the loaded engine by a content handle. It has no browser or MEMFS
imports so the same code runs in Pyodide and in the Node bridge tests.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import time
import zipfile
from dataclasses import asdict
from pathlib import Path
from xml.sax.saxutils import escape

import numpy as np

from config import LUTMetadata, get_asset_path
from core.five_color_combination import (
    ColorCountDetector,
    ColorQueryEngine,
    StackLUTLoader,
    rgb_to_hex,
)
from core.pipeline.preview_color_utils import build_lut_material_types
from core.recipe_swatch import (
    RecipeSwatchItem,
    build_recipe_swatch_geometry,
)
from utils.lut_manager import LUTManager

_LUT_LOAD_FAILED_DETAIL = (
    "Unable to load the selected LUT. Check that the file exists and uses a "
    "supported LUT format."
)
_JSON_LUT_MISSING_RGB_DETAIL = (
    "The selected JSON LUT does not include readable RGB color data."
)


class LocalFiveColorError(ValueError):
    """A local five-color failure with a stable code for the TypeScript UI."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = str(code)


class _FiveColorRuntime:
    """One loaded query engine plus the metadata the swatch path needs."""

    def __init__(
        self,
        handle: str,
        engine: ColorQueryEngine,
        metadata: LUTMetadata | None = None,
    ) -> None:
        self.handle = handle
        self.engine = engine
        self.metadata = metadata


_FIVE_COLOR_CACHE: dict[str, _FiveColorRuntime] = {}


def _lut_handle(file_path: str, display_name: str) -> str:
    digest = hashlib.sha256()
    digest.update(Path(file_path).read_bytes())
    digest.update(b"\x00")
    digest.update(str(display_name).encode("utf-8"))
    return digest.hexdigest()


def _file_format(file_path: str) -> str:
    suffix = Path(file_path).suffix.lower().lstrip(".")
    if suffix not in {"json", "npy", "npz", "msgpack"}:
        raise LocalFiveColorError(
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


def _extract_sources_from_keyed_json(json_path: str) -> list[str]:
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


def _npy_stack_path(color_count: int) -> str | None:
    """Return the same bundled stack asset the backend route would find."""
    if color_count not in (5, 6, 8):
        return None
    try:
        return get_asset_path(f"smart_{color_count}color_stacks.npy")
    except FileNotFoundError:
        return None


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
        success, _message, stack_data, rgb_data = StackLUTLoader.load_npz_file(file_path)
        if not success:
            raise LocalFiveColorError("invalid-npz", _LUT_LOAD_FAILED_DETAIL)
        sources = StackLUTLoader.load_sources_from_json(file_path)
        engine = ColorQueryEngine(
            stack_lut=stack_data,
            lut_rgb=rgb_data,
            color_count=_load_npz_color_count(file_path, rgb_data),
            sources=sources,
        )
        return engine, None

    if file_format in {"json", "msgpack"}:
        rgb_data, stack_data, metadata = LUTManager.load_lut_with_metadata(file_path)
        if rgb_data is None or len(rgb_data) == 0:
            raise LocalFiveColorError(
                "invalid-json" if file_format == "json" else "lut-empty",
                _JSON_LUT_MISSING_RGB_DETAIL if file_format == "json" else _LUT_LOAD_FAILED_DETAIL,
            )
        color_count = len(metadata.palette) if metadata.palette else None
        if color_count is None:
            inferred_color_count = metadata.extensions.get("inferred_color_count")
            if isinstance(inferred_color_count, int):
                color_count = inferred_color_count
        sources = (
            _extract_sources_from_keyed_json(file_path)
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
        raise LocalFiveColorError("invalid-npy", _LUT_LOAD_FAILED_DETAIL)

    color_count, combination_count = ColorCountDetector.detect_color_count(rgb_data)
    if color_count == 0:
        raise LocalFiveColorError(
            "lut-mode-unsupported",
            f"Unrecognized LUT format: {combination_count} combinations",
        )

    stack_path = _npy_stack_path(color_count)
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


def _load_runtime(
    file_path: str,
    display_name: str,
    handle: str | None = None,
) -> _FiveColorRuntime:
    if handle:
        cached = _FIVE_COLOR_CACHE.get(str(handle))
        if cached is not None:
            return cached

    file_format = _file_format(file_path)
    try:
        engine, metadata = _build_engine(file_path, file_format)
    except LocalFiveColorError:
        raise
    except (OSError, RuntimeError, TypeError, ValueError) as exc:
        raise LocalFiveColorError("read-failed", _LUT_LOAD_FAILED_DETAIL) from exc

    runtime = _FiveColorRuntime(
        handle=_lut_handle(file_path, display_name),
        engine=engine,
        metadata=metadata,
    )
    _FIVE_COLOR_CACHE[runtime.handle] = runtime
    return runtime


def _runtime_metadata(runtime: _FiveColorRuntime, file_path: str) -> LUTMetadata:
    if runtime.metadata is not None:
        return runtime.metadata
    try:
        _rgb, _stacks, metadata = LUTManager.load_lut_with_metadata(file_path)
    except (OSError, RuntimeError, TypeError, ValueError) as exc:
        raise LocalFiveColorError("read-failed", _LUT_LOAD_FAILED_DETAIL) from exc
    runtime.metadata = metadata
    return metadata


def _rgb_values(rgb: object) -> list[int]:
    return [int(value) for value in rgb]  # type: ignore[arg-type]


def _base_payload(runtime: _FiveColorRuntime, display_name: str) -> dict:
    engine = runtime.engine
    base_colors = engine.get_base_colors()
    color_names = engine.get_color_names()
    colors = [
        {
            "index": index,
            "rgb": _rgb_values(rgb),
            "name": color_names[index] if index < len(color_names) else "",
            "hex": rgb_to_hex(tuple(int(value) for value in rgb)),
        }
        for index, rgb in enumerate(base_colors)
    ]
    combinations = engine.get_combinations()
    return {
        "lut_name": display_name,
        "color_count": len(colors),
        "colors": colors,
        "combinations": combinations,
    }


def _validate_selection(
    engine: ColorQueryEngine,
    selected_indices: list[int],
) -> list[int]:
    indices = [int(index) for index in selected_indices]
    expected_lengths = engine.accepted_selection_lengths()
    if len(indices) not in expected_lengths:
        expected_message = " or ".join(str(value) for value in expected_lengths)
        raise LocalFiveColorError(
            "lut-recipe-width",
            f"Expected {expected_message} color indices for this LUT, "
            f"got {len(indices)}.",
        )
    for index in indices:
        if index < 0 or index >= engine.color_count:
            raise LocalFiveColorError(
                "lut-recipe-member",
                f"Index {index} out of range [0, {engine.color_count})",
            )
    return indices


def _query_payload(runtime: _FiveColorRuntime, selected_indices: list[int]) -> dict:
    indices = _validate_selection(runtime.engine, selected_indices)
    result = runtime.engine.query(indices)
    result_rgb = _rgb_values(result.result_rgb) if result.result_rgb else None
    return {
        "found": bool(result.found),
        "selected_indices": [int(value) for value in result.selected_indices],
        "result_rgb": result_rgb,
        "result_hex": rgb_to_hex(tuple(result_rgb)) if result_rgb else None,
        "row_index": int(result.row_index),
        "message": str(result.message),
        "source": str(result.source),
    }


def _match_payload(
    runtime: _FiveColorRuntime,
    target_rgb: tuple[int, int, int],
    neighborhood_radius: int,
) -> dict:
    result = runtime.engine.match_color(
        target_rgb,
        neighborhood_radius=int(neighborhood_radius),
    )
    selected = [int(value) for value in result.selected_indices]
    result_rgb = _rgb_values(result.result_rgb) if result.result_rgb else None
    matched_rgb = _rgb_values(result.matched_rgb) if result.matched_rgb else None
    return {
        "found": bool(result.found),
        "selected_indices": selected,
        "result_rgb": result_rgb,
        "result_hex": rgb_to_hex(tuple(result_rgb)) if result_rgb else None,
        "row_index": int(result.row_index),
        "message": str(result.message),
        "source": str(result.source),
        "reason": str(result.reason),
        "target_rgb": _rgb_values(result.target_rgb),
        "target_hex": rgb_to_hex(tuple(int(value) for value in result.target_rgb)),
        "matched_rgb": matched_rgb,
        "matched_hex": rgb_to_hex(tuple(matched_rgb)) if matched_rgb else None,
        "delta_e": round(float(result.delta_e), 6) if result.delta_e is not None else None,
        "coordinate": asdict(result.coordinate),
        "neighborhood": [
            [asdict(cell) for cell in row] for row in result.neighborhood
        ],
    }


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    value = str(hex_color).strip().lstrip("#")
    if len(value) != 6:
        raise LocalFiveColorError("lut-recipe-member", "target_hex must be #RRGGBB")
    try:
        return (int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16))
    except ValueError as exc:
        raise LocalFiveColorError(
            "lut-recipe-member",
            "target_hex must be #RRGGBB",
        ) from exc


def _swatch_items(
    runtime: _FiveColorRuntime,
    file_path: str,
    recipes: list[dict],
) -> tuple[list[RecipeSwatchItem], str]:
    engine = runtime.engine
    base_color_names = engine.get_color_names()
    base_color_hexes = [
        rgb_to_hex(tuple(int(value) for value in rgb))
        for rgb in engine.get_base_colors()
    ]
    metadata = _runtime_metadata(runtime, file_path)
    palette_names = (
        [entry.color for entry in metadata.palette]
        if metadata.palette
        else base_color_names
    )
    types_by_name = build_lut_material_types(metadata, palette_names)
    material_types = [
        types_by_name.get(palette_names[index]) if index < len(palette_names) else None
        for index in range(len(base_color_names))
    ]

    items: list[RecipeSwatchItem] = []
    for recipe in recipes:
        selected_indices = recipe.get("selected_indices", [])
        indices = _validate_selection(engine, selected_indices)
        query_result = engine.query(indices)
        if not query_result.found or query_result.result_rgb is None:
            raise LocalFiveColorError(
                "lut-empty",
                f"No LUT match for selected indices: {indices}",
            )
        items.append(
            RecipeSwatchItem(
                selected_indices=indices,
                result_hex=rgb_to_hex(
                    tuple(int(value) for value in query_result.result_rgb)
                ),
                base_color_names=base_color_names,
                base_color_hexes=base_color_hexes,
                material_types=material_types,
            )
        )
    return items, f"Generated {len(items)} recipe swatch(es)"


def _format_number(value: float) -> str:
    normalized = 0.0 if value == 0 else float(value)
    text = f"{normalized:.6f}".rstrip("0").rstrip(".")
    return text or "0"


_CONTENT_TYPES = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Override PartName="/3D/3dmodel.model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
"""

_ROOT_RELS = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
"""


def _write_core_3mf(meshes, output_path: str, title: str) -> None:
    """Write a core 3MF archive for browser-local swatch downloads."""
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<model unit="millimeter" xml:lang="en-US" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
        '  <metadata name="Application">Lumina Studio</metadata>',
        f'  <metadata name="Title">{escape(title)}</metadata>',
        "  <resources>",
        '    <basematerials id="1">',
    ]
    for mesh in meshes:
        lines.append(
            f'      <base name="{escape(mesh.name)}" '
            f'displaycolor="{mesh.color_hex.upper()}"/>'
        )
    lines.append("    </basematerials>")

    object_ids: list[int] = []
    next_object_id = 2
    for material_index, mesh in enumerate(meshes):
        object_id = next_object_id
        next_object_id += 1
        object_ids.append(object_id)
        lines.append(
            f'    <object id="{object_id}" type="model" '
            f'name="{escape(mesh.name)}" pid="1" pindex="{material_index}">'
        )
        lines.append("      <mesh>")
        lines.append("        <vertices>")
        for x, y, z in mesh.positions:
            lines.append(
                f'          <vertex x="{_format_number(x)}" '
                f'y="{_format_number(y)}" z="{_format_number(z)}"/>'
            )
        lines.append("        </vertices>")
        lines.append("        <triangles>")
        for a, b, c in mesh.indices:
            lines.append(
                f'          <triangle v1="{int(a)}" v2="{int(b)}" v3="{int(c)}"/>'
            )
        lines.append("        </triangles>")
        lines.append("      </mesh>")
        lines.append("    </object>")

    parent_id = next_object_id
    lines.append(f'    <object id="{parent_id}" type="model" name="Lumina">')
    lines.append("      <components>")
    for object_id in object_ids:
        lines.append(f'        <component objectid="{object_id}"/>')
    lines.append("      </components>")
    lines.append("    </object>")
    lines.append("  </resources>")
    lines.append("  <build>")
    lines.append(f'    <item objectid="{parent_id}" printable="1"/>')
    lines.append("  </build>")
    lines.append("</model>")

    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", _CONTENT_TYPES)
        archive.writestr("_rels/.rels", _ROOT_RELS)
        archive.writestr("3D/3dmodel.model", "\n".join(lines) + "\n")


def _preview_data_url(legend) -> str | None:
    if legend is None:
        return None
    buffer = io.BytesIO()
    legend.save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def local_five_color_base_colors(
    file_path: str,
    display_name: str,
    handle: str | None = None,
) -> dict:
    runtime = _load_runtime(file_path, display_name, handle)
    return {
        "ok": True,
        "handle": runtime.handle,
        "base": _base_payload(runtime, display_name),
    }


def local_five_color_query(
    file_path: str,
    display_name: str,
    selected_indices: list[int],
    handle: str | None = None,
) -> dict:
    runtime = _load_runtime(file_path, display_name, handle)
    return {
        "ok": True,
        "handle": runtime.handle,
        "response": _query_payload(runtime, selected_indices),
    }


def local_five_color_match(
    file_path: str,
    display_name: str,
    target_hex: str,
    neighborhood_radius: int = 2,
    handle: str | None = None,
) -> dict:
    runtime = _load_runtime(file_path, display_name, handle)
    return {
        "ok": True,
        "handle": runtime.handle,
        "response": _match_payload(
            runtime,
            _hex_to_rgb(target_hex),
            neighborhood_radius,
        ),
    }


def local_five_color_swatch(
    file_path: str,
    display_name: str,
    recipes: list[dict],
    block_size_mm: float,
    gap_mm: float,
    cols: int,
    structure_mode: str,
    output_dir: str,
    handle: str | None = None,
) -> dict:
    runtime = _load_runtime(file_path, display_name, handle)
    items, message = _swatch_items(runtime, file_path, recipes)
    meshes, legend, status = build_recipe_swatch_geometry(
        items,
        block_size_mm=float(block_size_mm),
        gap_mm=float(gap_mm),
        cols=int(cols),
        structure_mode=str(structure_mode),
    )
    if not meshes:
        raise LocalFiveColorError("lut-empty", status or message)
    Path(output_dir).mkdir(parents=True, exist_ok=True)
    filename = f"RecipeSwatch_{len(items)}x_{time.strftime('%Y%m%d_%H%M%S')}.3mf"
    output_path = str(Path(output_dir) / filename)
    _write_core_3mf(meshes, output_path, "Five-color recipe swatch")
    return {
        "ok": True,
        "handle": runtime.handle,
        "file_path": output_path,
        "response": {
            "status": "ok",
            "message": message,
            "download_url": "",
            "preview_url": None,
            "preview_data_url": _preview_data_url(legend),
            "recipe_count": len(items),
        },
    }
