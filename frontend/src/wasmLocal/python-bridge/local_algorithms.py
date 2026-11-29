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
):
    """Clean one target-label grid through ``core.isolated_pixel_cleanup``.

    Returns ``(cleaned_labels, replaced)``. ``replaced`` counts changed
    labels; the shared implementation replaces every strict isolated pixel,
    so it also equals the isolated count. When recipes are missing or too
    short, each label is treated as its own one-layer stack, matching the
    worker's old label-only fallback.
    """
    width = int(width)
    height = int(height)
    label_array = np.asarray(labels, dtype=np.uint8)
    if label_array.size != width * height:
        raise ValueError("isolated cleanup label grid size mismatch")
    label_array = label_array.reshape(height, width)

    material_matrix = None
    if recipes is not None:
        recipe_array = np.asarray(recipes, dtype=np.int32).reshape(-1)
        layers = int(color_layers or 0)
        count = int(target_count or 0)
        required = count * layers
        if layers > 0 and count > 0 and recipe_array.size >= required:
            recipe_array = recipe_array[:required].reshape(count, layers)
            if label_array.size and int(label_array.max()) >= count:
                raise ValueError("isolated cleanup label is outside the recipe table")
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
    cleaned_labels = np.ascontiguousarray(cleaned_target[..., 0], dtype=np.uint8)
    replaced = int(np.count_nonzero(cleaned_labels != label_array))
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
