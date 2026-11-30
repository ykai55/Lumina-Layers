"""Material LUT synthesis — material loading, pipeline helpers, and re-exports.
耗材 LUT 合成 — 耗材加载、管线辅助函数及算法再导出。

This module provides:
- Disk I/O for loading saved material archives (``load_material_params``,
  ``load_multiple_materials``)
- Pipeline integration helpers (``build_material_slot_names``,
  ``build_material_preview_colors``)

The pure color-solving algorithm lives in ``core.material_color_solver``.
All solver symbols are re-exported here for backward compatibility.
"""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np

from config import MATERIALS_DIR

# Re-export solver symbols so existing imports keep working
from core.material_color_solver import (  # noqa: F401
    ALLOWED_LAYER_HEIGHTS_MM,
    DEFAULT_BEAM_WIDTH,
    DEFAULT_LAYER_COUNT,
    DEFAULT_LAYER_HEIGHT_MM,
    MAX_LAYER_COUNT,
    MIN_LAYER_COUNT,
    MaterialParams,
    beer_lambert_layer as _beer_lambert_layer,
    ensure_not_worse_than_smaller_N,
    forward_model,
    linear_to_srgb_uint8 as _linear_to_srgb_uint8,
    map_pixels_to_materials,
    srgb_to_linear as _srgb_to_linear,
    solve_image_colors,
    solve_image_colors_optimal,
)

_log = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Material loading
# ---------------------------------------------------------------------------


from core.material_archive_params import (  # noqa: F401 - re-exported for compatibility
    _STAGE_A_PARAMS_FILE_REASON,
    _material_solver_value_error,
    _resolve_stage_a_params_path,
    _stage_a_params_file_error,
    load_material_params_from_dir,
    validate_stage_a_solver_parameters,
)


def load_material_params(
    directory_name: str,
    *,
    materials_dir: str | None = None,
) -> MaterialParams:
    """Load a saved material archive and extract Beer-Lambert parameters.
    加载保存的耗材档案并提取 Beer-Lambert 参数。

    Args:
        directory_name: Name of the material directory under ``materials/``.
            (materials/ 下的耗材目录名)
        materials_dir: Override materials root path. (可选的材料根目录覆盖)

    Returns:
        MaterialParams with E, k, C0_white vectors loaded.
    """
    from core.single_stage import material_files

    root = Path(materials_dir or MATERIALS_DIR)
    try:
        material_dir = material_files.resolve_saved_material_dir(root, directory_name)
    except FileNotFoundError:
        raise FileNotFoundError(f"Material directory not found: {directory_name}")

    if not materials_dir:
        relative_path = material_dir.relative_to(root.resolve())
        if (
            material_files._is_internal_material_directory(directory_name)
            or material_files._is_internal_material_directory(relative_path.as_posix())
        ):
            raise ValueError(
                f"Material '{directory_name}' belongs to an internal library directory. "
                "Choose a material from your library."
            )

    return load_material_params_from_dir(
        material_dir,
        directory_name=directory_name,
    )


def load_multiple_materials(
    directory_names: list[str],
    *,
    materials_dir: str | None = None,
) -> list[MaterialParams]:
    """Load multiple material archives by directory name.
    批量加载耗材档案。

    Args:
        directory_names: List of material directory names. (耗材目录名列表)
        materials_dir: Override materials root path. (可选的材料根目录覆盖)

    Returns:
        List of MaterialParams in the same order. (按顺序的耗材参数列表)
    """
    if not directory_names:
        raise ValueError("At least one material must be selected")
    materials = []
    for dir_name in directory_names:
        materials.append(load_material_params(dir_name, materials_dir=materials_dir))
    return materials


# ---------------------------------------------------------------------------
# Preview-color / slot-name helpers for pipeline integration
# ---------------------------------------------------------------------------


def build_material_slot_names(materials: list[MaterialParams]) -> list[str]:
    """Build slot_names list from material params — used as mesh/object names in 3MF.
    从耗材参数构建槽位名列表 — 作为 3MF 中的网格/对象名。

    Args:
        materials: List of selected materials. (已选耗材列表)

    Returns:
        List of material names. (耗材名列表)
    """
    return [m.name for m in materials]


def build_material_preview_colors(
    materials: list[MaterialParams],
) -> dict[int, list[int]]:
    """Build preview_colors mapping from material params.
    从耗材参数构建预览颜色映射。

    Args:
        materials: List of selected materials. (已选耗材列表)

    Returns:
        Dict mapping material_id (int) to [R, G, B, A] list. (材料ID到RGBA映射)
    """
    preview: dict[int, list[int]] = {}
    for idx, mat in enumerate(materials):
        rgb = mat.estimated_rgb.tolist()
        preview[idx] = [int(rgb[0]), int(rgb[1]), int(rgb[2]), 255]
    return preview


def _looks_like_white_material_label(label: object) -> bool:
    text = str(label or "").strip().lower()
    if not text:
        return False
    if "白" in text:
        return True
    tokens = (
        text.replace("\\", "/")
        .replace("/", " ")
        .replace("-", " ")
        .replace("_", " ")
        .split()
    )
    return "white" in tokens or "w" in tokens


def _preview_color_rgb(preview_colors: object, idx: int) -> np.ndarray | None:
    if not isinstance(preview_colors, dict):
        return None
    raw = preview_colors.get(idx)
    if raw is None:
        raw = preview_colors.get(str(idx))
    if not isinstance(raw, (list, tuple)) or len(raw) < 3:
        return None
    try:
        rgb = np.asarray([int(raw[0]), int(raw[1]), int(raw[2])], dtype=np.int32)
    except (TypeError, ValueError):
        return None
    if not bool(np.all((0 <= rgb) & (rgb <= 255))):
        return None
    return rgb


def infer_material_archive_base_channel_idx(
    selected_materials: list,
    slot_names: list,
    preview_colors: object,
) -> int:
    """Infer the white/base channel index for a material-archive palette.
    推断耗材档案 palette 中的白色/底色通道索引。

    Args:
        selected_materials: Material directory names in user-selected order.
            (用户选择顺序下的耗材目录名)
        slot_names: Display slot names aligned with ``selected_materials``.
            (与耗材顺序对齐的显示槽位名)
        preview_colors: Optional preview color map keyed by material index.
            (按材料索引存储的预览颜色映射)

    Returns:
        Best-effort base channel index, falling back to ``0`` when no white
        candidate is identifiable. (推断出的底色通道索引；无法识别时回退 0)
    """
    for idx, dir_name in enumerate(selected_materials):
        raw_slot = slot_names[idx] if idx < len(slot_names) else None
        if (
            _looks_like_white_material_label(raw_slot)
            or _looks_like_white_material_label(dir_name)
        ):
            return idx
    target = np.asarray((245, 245, 245), dtype=np.int32)
    best_idx = 0
    best_dist: int | None = None
    for idx in range(len(selected_materials)):
        rgb = _preview_color_rgb(preview_colors, idx)
        if rgb is None:
            continue
        dist = int(np.sum((rgb - target) ** 2))
        if best_dist is None or dist < best_dist:
            best_dist = dist
            best_idx = idx
    return best_idx if best_dist is not None and best_dist <= 6400 else 0
