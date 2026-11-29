"""Browser bridge glue around shared Lumina algorithms running in Pyodide.

The algorithms stay in ``core/``; this module only adapts label grids and LUT
RGB rows to the same functions the backend calls. Keep it free of browser or
MEMFS access so it can be exercised directly from the frontend tests.
"""

from __future__ import annotations

import numpy as np

from core.isolated_pixel_cleanup import cleanup_isolated_pixels_with_target_map
from core.pipeline.processing_ops.dynamic_range_compressor import (
    apply_auto_dynamic_range,
    compute_target_l_range,
    rgb_to_true_lab,
)


def cleanup_label_grid(
    labels,
    width,
    height,
    recipes=None,
    color_layers=None,
    target_count=None,
    air_mask=None,
):
    """Clean one target-label grid through ``core.isolated_pixel_cleanup``.

    Returns ``(cleaned_labels, replaced)``. ``replaced`` counts changed
    labels; the shared implementation replaces every strict isolated pixel,
    so it also equals the isolated count. When recipes are missing or too
    short, each label is treated as its own one-layer stack, matching the
    worker's old label-only fallback.

    ``labels`` stay palette indices for the cleanup itself, because the
    backend cleans the full recipe matrix and only then sets transparent
    cells to ``-1`` in ``_finalize_process_result``. ``air_mask`` marks those
    transparent cells (``True`` = air); after cleanup they become ``-1`` and
    can never be replaced by a colour. The returned grid is ``int16`` so the
    ``-1`` sentinel survives the worker boundary without a uint8 wrap.
    """
    width = int(width)
    height = int(height)
    label_array = np.asarray(labels, dtype=np.int16)
    if label_array.size != width * height:
        raise ValueError("isolated cleanup label grid size mismatch")
    label_array = label_array.reshape(height, width)
    if np.any(label_array < 0):
        raise ValueError(
            "isolated cleanup labels must be palette indices; pass air_mask "
            "for transparent cells"
        )

    air = None
    if air_mask is not None:
        air = np.asarray(air_mask, dtype=bool)
        if air.size != width * height:
            raise ValueError("isolated cleanup air mask size mismatch")
        air = air.reshape(height, width)

    material_matrix = None
    if recipes is not None:
        recipe_array = np.asarray(recipes, dtype=np.int32).reshape(-1)
        layers = int(color_layers or 0)
        count = int(target_count or 0)
        required = count * layers
        if layers > 0 and count > 0 and recipe_array.size >= required:
            recipe_array = recipe_array[:required].reshape(count, layers)
            if label_array.size and int(label_array.max()) >= count:
                raise ValueError(
                    "isolated cleanup label "
                    f"{int(label_array.max())} is outside the recipe table ({count})"
                )
            material_matrix = recipe_array[label_array]
    if material_matrix is None:
        material_matrix = label_array[..., None]

    # Copy target identity through the side RGB channel: two targets that
    # share a recipe stay distinct after the neighbour copy.
    target_map = np.repeat(label_array[..., None], 3, axis=2)
    _cleaned_rgb, _cleaned_matrix, cleaned_target = (
        cleanup_isolated_pixels_with_target_map(
            material_matrix,
            target_map,
            target_map,
        )
    )
    cleaned_labels = np.ascontiguousarray(cleaned_target[..., 0], dtype=np.int16)
    replaced = int(np.count_nonzero(cleaned_labels != label_array))
    if air is not None:
        cleaned_labels[air] = -1
    return cleaned_labels, replaced


def dynamic_range_target(lut_rgb=None, catalog_lab=None):
    """Resolve the target range from a LUT's RGB rows or catalog Lab rows."""
    if lut_rgb is not None:
        rgb = np.asarray(lut_rgb, dtype=np.uint8).reshape(-1, 3)
        return compute_target_l_range(rgb_to_true_lab(rgb))
    if catalog_lab is not None:
        lab = np.asarray(catalog_lab, dtype=np.float64).reshape(-1, 3)
        return compute_target_l_range(lab)
    return None


def apply_dynamic_range(rgb, target):
    """Run the backend compressor, reporting a missing target consistently."""
    if target is None:
        return rgb, {
            "applied": False,
            "reason": "no_target_range",
            "src_l_range": None,
            "tgt_l_range": None,
        }
    return apply_auto_dynamic_range(rgb, float(target[0]), float(target[1]))
