"""Shared high-fidelity raster preprocessing and quantization.

The backend material-archive branch and the browser-local pipeline both run
the same edge-preserving filters before K-Means so their palettes match.
"""

from __future__ import annotations

import numpy as np

from core.pipeline.processing_ops.bilateral_filter import apply_bilateral_filter
from core.pipeline.processing_ops.kmeans_quantizer import quantize_colors
from core.pipeline.processing_ops.median_filter import apply_median_filter


def quantize_high_fidelity_raster(rgb: np.ndarray, n_colors: int) -> np.ndarray:
    """Filter and quantize one high-fidelity raster image.

    Order: bilateral (sigma 10) -> median (disabled) -> K-Means.
    """
    rgb_processed = apply_bilateral_filter(rgb, 10)
    rgb_processed = apply_median_filter(rgb_processed, 0)
    return quantize_colors(rgb_processed, n_colors)
