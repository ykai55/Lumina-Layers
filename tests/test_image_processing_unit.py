from __future__ import annotations

import logging
from unittest.mock import patch

import numpy as np
import cv2

from core import image_processing
from core.pipeline.processing_ops.dynamic_range_compressor import (
    apply_auto_dynamic_range,
    compute_target_l_range,
    rgb_to_true_lab,
)


def _minimal_lut_payload() -> dict:
    return {
        "lut_rgb": np.array([[255, 255, 255]], dtype=np.uint8),
        "lut_lab": np.array([[255.0, 128.0, 128.0]], dtype=np.float64),
        "ref_stacks": np.zeros((1, 5), dtype=np.int32),
        "kdtree": None,
        "layer_count": 5,
    }


def test_lut_constrained_disables_hue_protection_with_structured_event(
    caplog,
) -> None:
    target_logger = logging.getLogger(image_processing.log.name)
    original_propagate = target_logger.propagate
    target_logger.addHandler(caplog.handler)
    caplog.set_level(logging.INFO, logger=target_logger.name)

    try:
        target_logger.propagate = False
        with patch.object(
            image_processing.LuminaImageProcessor,
            "_load_lut_data",
            return_value=_minimal_lut_payload(),
        ):
            processor = image_processing.LuminaImageProcessor(
                "unused.npz",
                "4-Color (RYBW)",
                hue_weight=0.5,
                use_lut_constrained=True,
            )
    finally:
        target_logger.removeHandler(caplog.handler)
        target_logger.propagate = original_propagate

    assert processor.use_lut_constrained is True
    assert processor.hue_weight == 0.0
    assert processor.hue_matcher is None
    records = [
        record
        for record in caplog.records
        if getattr(record, "event", None)
        == "image_processor_hue_protection_disabled"
    ]
    assert len(records) == 1
    assert records[0].requested_hue_weight == 0.5
    assert records[0].reason == "lut_constrained"


def _dynamic_range_lut_payload() -> dict:
    lut_rgb = np.array([[64, 64, 64], [200, 200, 200]], dtype=np.uint8)
    lut_lab = cv2.cvtColor(
        lut_rgb.reshape(-1, 1, 3),
        cv2.COLOR_RGB2LAB,
    ).reshape(-1, 3).astype(np.float64)
    return {
        "lut_rgb": lut_rgb,
        "lut_lab": lut_lab,
        "lut_true_lab": rgb_to_true_lab(lut_rgb),
        "ref_stacks": np.zeros((2, 5), dtype=np.int32),
        "kdtree": None,
        "layer_count": 5,
    }


def _gradient_rgb() -> np.ndarray:
    ramp = np.linspace(0, 255, 256, dtype=np.uint8)
    return np.tile(ramp, (16, 1)).reshape(16, 256, 1).repeat(3, axis=2)


def test_auto_dynamic_range_uses_true_lstar_not_opencv_lut_lab() -> None:
    """LUT dynamic range must target true L* 0-100, not OpenCV's 0-255."""
    payload = _dynamic_range_lut_payload()
    assert payload["lut_true_lab"][:, 0].max() <= 100.0
    target = compute_target_l_range(payload["lut_true_lab"])
    assert target is not None

    legacy_target = compute_target_l_range(payload["lut_lab"])
    assert legacy_target is not None
    assert legacy_target[1] > 100.0
    rgb = _gradient_rgb()
    _, legacy_info = apply_auto_dynamic_range(rgb, *legacy_target)
    assert legacy_info["applied"] is False
    assert legacy_info["reason"] == "target_not_narrower"

    with patch.object(
        image_processing.LuminaImageProcessor,
        "_load_lut_data",
        return_value=payload,
    ):
        processor = image_processing.LuminaImageProcessor(
            "unused.npz",
            "4-Color (RYBW)",
            auto_dynamic_range=True,
        )

    compressed = processor._maybe_apply_auto_dynamic_range(rgb)

    assert not np.array_equal(compressed, rgb)
    assert compressed.dtype == np.uint8
    assert compressed.shape == rgb.shape
