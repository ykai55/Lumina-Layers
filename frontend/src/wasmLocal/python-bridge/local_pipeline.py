"""Browser pipeline for the backend high-fidelity raster order.

Decode -> nearest-neighbour resize to the shared target grid -> optional auto
dynamic range -> shared bilateral/median/K-Means -> exact quantized-colour
palette. The Pyodide worker calls this module so the browser and backend use
one implementation for the raster analysis; the Node bridge tests call the
same functions directly.

Labels stay palette indices through quantization and isolated-pixel cleanup,
mirroring ``LuminaImageProcessor.process_image``. The worker applies
``mask_solid`` afterwards and writes ``-1`` air labels, the same order as
``_apply_cleanup`` followed by ``_finalize_process_result``.
"""

from __future__ import annotations

import io
import time

import numpy as np
from PIL import Image
from scipy.spatial import KDTree

from config import MIN_PRINTABLE_ALPHA
from core.pipeline.processing_ops.color_histogram import count_visible_rgb
from core.pipeline.processing_ops.raster_quantize import (
    quantize_high_fidelity_raster,
)
from core.pipeline.processing_ops.raster_scale import (
    HIGH_FIDELITY_PIXELS_PER_MM,
    HIGH_FIDELITY_PIXEL_SCALE_MM,
    high_fidelity_target_size,
)
from local_algorithms import apply_dynamic_range, dynamic_range_target


def _nearest_indices(source: int, target: int) -> np.ndarray:
    """Return centre-sampled source indices for one display downsample axis."""
    return np.minimum(
        source - 1,
        ((np.arange(target) + 0.5) * source / max(1, target)).astype(np.intp),
    )


def downsample_grid(grid: np.ndarray, max_width: int, max_height: int) -> np.ndarray:
    """Downsample a label or RGB grid for display only.

    Generation always uses the target grid; this helper only keeps the
    interactive preview compact.
    """
    height, width = grid.shape[:2]
    scale = min(1.0, float(max_width) / float(width), float(max_height) / float(height))
    out_width = max(1, int(round(width * scale)))
    out_height = max(1, int(round(height * scale)))
    rows = _nearest_indices(height, out_height)
    cols = _nearest_indices(width, out_width)
    return np.ascontiguousarray(grid[rows[:, None], cols[None, :]])


def load_high_fidelity_raster(
    image_bytes: bytes,
    *,
    target_width_mm: float,
    auto_dynamic_range: bool = False,
    lut_rgb: np.ndarray | None = None,
    catalog_lab: np.ndarray | None = None,
) -> dict:
    """Decode and resize one image exactly like the backend high-fidelity path."""
    started = time.perf_counter()
    image = Image.open(io.BytesIO(image_bytes)).convert("RGBA")
    source_size = (int(image.height), int(image.width))
    target_w, target_h = high_fidelity_target_size(
        target_width_mm,
        image.width,
        image.height,
    )
    image = image.resize((target_w, target_h), Image.Resampling.NEAREST)
    array = np.array(image)
    rgb = np.ascontiguousarray(array[:, :, :3])
    mask_solid = array[:, :, 3] >= MIN_PRINTABLE_ALPHA
    resize_ms = (time.perf_counter() - started) * 1000.0

    dynamic_range = {
        "enabled": bool(auto_dynamic_range),
        "applied": False,
        "reason": None,
        "src_l_range": None,
        "tgt_l_range": None,
    }
    dynamic_range_ms = 0.0
    if auto_dynamic_range:
        dr_started = time.perf_counter()
        target = dynamic_range_target(lut_rgb=lut_rgb, catalog_lab=catalog_lab)
        rgb, info = apply_dynamic_range(rgb, target)
        rgb = np.ascontiguousarray(rgb, dtype=np.uint8)
        dynamic_range.update(info)
        dynamic_range_ms = (time.perf_counter() - dr_started) * 1000.0

    return {
        "rgb": rgb,
        "mask_solid": mask_solid,
        "target_size": (target_h, target_w),
        "source_size": source_size,
        "pixel_scale_mm": HIGH_FIDELITY_PIXEL_SCALE_MM,
        "pixels_per_mm": HIGH_FIDELITY_PIXELS_PER_MM,
        "dynamic_range": dynamic_range,
        "timings": {
            "resize_ms": round(resize_ms, 2),
            "dynamic_range_ms": round(dynamic_range_ms, 2),
        },
    }


def labels_for_palette(quantized: np.ndarray, palette: np.ndarray) -> np.ndarray:
    """Map every RGB pixel to its lexicographically sorted palette index.

    The result is ``int16`` because the mesh boundary represents air with
    ``-1``. Palette indices themselves stay ``0..len(palette)-1``.
    """
    height, width = quantized.shape[:2]
    if palette.size == 0:
        return np.zeros((height, width), dtype=np.int16)
    palette_codes = (
        (palette[:, 0].astype(np.uint32) << 16)
        | (palette[:, 1].astype(np.uint32) << 8)
        | palette[:, 2].astype(np.uint32)
    )
    flat = quantized.reshape(-1, 3)
    pixel_codes = (
        (flat[:, 0].astype(np.uint32) << 16)
        | (flat[:, 1].astype(np.uint32) << 8)
        | flat[:, 2].astype(np.uint32)
    )
    positions = np.searchsorted(palette_codes, pixel_codes)
    clipped = np.minimum(positions, len(palette_codes) - 1)
    valid = (positions < len(palette_codes)) & (
        palette_codes[clipped] == pixel_codes
    )
    return np.where(valid, clipped, 0).astype(np.int16).reshape(height, width)


def quantize_high_fidelity_palette(
    rgb: np.ndarray,
    mask_solid: np.ndarray,
    quantize_colors: int,
    palette_scope: str = "visible",
    *,
    lut_lab: np.ndarray | None = None,
    lut_rgb: np.ndarray | None = None,
    lut_tree: KDTree | None = None,
    use_lut_constrained: bool = False,
) -> dict:
    """Run the shared quantizer and derive the sorted palette for one scope.

    ``palette_scope="all"`` matches every unique quantized colour, including
    colours that only survive in transparent regions; this is the backend
    high-fidelity LUT branch (``LuminaImageProcessor.process_image``) and those
    cells become ``-1`` air after cleanup.

    ``palette_scope="visible"`` uses ``count_visible_rgb(quantized,
    mask_solid)``, the backend material-archive branch's palette rule.

    The LUT tables are passed through only for LUT-constrained quantization, so
    they must be the same filtered rows and KDTree the matcher uses.
    """
    if palette_scope == "all":
        palette_mask = np.ones(mask_solid.shape, dtype=bool)
    elif palette_scope == "visible":
        palette_mask = mask_solid
    else:
        raise ValueError(f"unknown palette scope: {palette_scope}")
    started = time.perf_counter()
    quantized = quantize_high_fidelity_raster(
        rgb,
        int(quantize_colors),
        lut_lab=lut_lab if use_lut_constrained else None,
        lut_rgb=lut_rgb if use_lut_constrained else None,
        lut_tree=lut_tree if use_lut_constrained else None,
        use_lut_constrained=use_lut_constrained,
    )
    quantize_ms = (time.perf_counter() - started) * 1000.0
    palette_started = time.perf_counter()
    palette, counts = count_visible_rgb(quantized, palette_mask)
    labels = labels_for_palette(quantized, palette)
    palette_ms = (time.perf_counter() - palette_started) * 1000.0
    return {
        "quantized": quantized,
        "palette": palette,
        "counts": counts,
        "labels": labels,
        "timings": {
            "quantize_ms": round(quantize_ms, 2),
            "palette_ms": round(palette_ms, 2),
        },
    }


def run_browser_high_fidelity_raster(
    image_bytes: bytes,
    *,
    target_width_mm: float,
    quantize_colors: int,
    auto_dynamic_range: bool = False,
    lut_rgb: np.ndarray | None = None,
    lut_lab: np.ndarray | None = None,
    lut_tree: KDTree | None = None,
    use_lut_constrained: bool = False,
    catalog_lab: np.ndarray | None = None,
    preview_max_width: int = 300,
    preview_max_height: int = 375,
    palette_scope: str = "visible",
) -> dict:
    """Run decode, target resize, dynamic range, quantize and palette order.

    ``palette_scope`` selects the backend branch being mirrored: ``"all"`` for
    the high-fidelity LUT processor, ``"visible"`` for the material-archive
    branch. ``use_lut_constrained`` sends the same filtered LUT rows and KDTree
    to the shared quantizer as ``LuminaImageProcessor``.
    """
    prepared = load_high_fidelity_raster(
        image_bytes,
        target_width_mm=target_width_mm,
        auto_dynamic_range=auto_dynamic_range,
        lut_rgb=lut_rgb,
        catalog_lab=catalog_lab,
    )
    analysed = quantize_high_fidelity_palette(
        prepared["rgb"],
        prepared["mask_solid"],
        quantize_colors,
        palette_scope=palette_scope,
        lut_lab=lut_lab,
        lut_rgb=lut_rgb,
        lut_tree=lut_tree,
        use_lut_constrained=use_lut_constrained,
    )
    preview_started = time.perf_counter()
    preview_labels = downsample_grid(
        analysed["labels"],
        int(preview_max_width),
        int(preview_max_height),
    )
    preview_rgb = downsample_grid(
        prepared["rgb"],
        int(preview_max_width),
        int(preview_max_height),
    )
    preview_mask_solid = downsample_grid(
        prepared["mask_solid"],
        int(preview_max_width),
        int(preview_max_height),
    )
    preview_ms = (time.perf_counter() - preview_started) * 1000.0
    return {
        **prepared,
        **analysed,
        "preview_labels": preview_labels,
        "preview_rgb": preview_rgb,
        "preview_mask_solid": preview_mask_solid,
        "timings": {
            **prepared["timings"],
            **analysed["timings"],
            "preview_ms": round(preview_ms, 2),
        },
    }
