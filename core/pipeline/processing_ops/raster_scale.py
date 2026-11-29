"""Shared high-fidelity raster scale.

The backend high-fidelity path and the browser-local bridge must resolve the
same target pixel grid so their palettes, labels and recipes stay directly
comparable.
"""

from __future__ import annotations

HIGH_FIDELITY_PIXELS_PER_MM = 10
HIGH_FIDELITY_PIXEL_SCALE_MM = 1.0 / HIGH_FIDELITY_PIXELS_PER_MM


def high_fidelity_target_size(
    target_width_mm: float,
    source_width: int,
    source_height: int,
) -> tuple[int, int]:
    """Return the backend high-fidelity target pixel grid.

    Width is truncated from the requested physical width. Height follows the
    source aspect ratio, exactly like ``LuminaImageProcessor._calc_dimensions``.
    """
    target_w = max(1, int(float(target_width_mm) * HIGH_FIDELITY_PIXELS_PER_MM))
    target_h = max(1, int(target_w * int(source_height) / int(source_width)))
    return target_w, target_h
