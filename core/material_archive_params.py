"""Load Beer-Lambert solver parameters from one material archive directory.

This is the Pyodide-safe half of ``core.material_lut_synthesis`` material
loading: it reads ``material.json`` and the referenced Stage A JSON, validates
the vectors, and builds :class:`MaterialParams`. The backend wrapper keeps the
library-path resolution and internal-store checks; the browser bridge points it
at the extracted material directory.

这里是有界耗材加载中可在 Pyodide 运行的一半：读取 ``material.json`` 与其引用的
Stage A JSON，校验向量并构建 :class:`MaterialParams`。后端包装函数保留库路径
解析与内部目录检查；浏览器桥接直接指向解压后的耗材目录。
"""

from __future__ import annotations

import json
from pathlib import Path, PureWindowsPath
from typing import Any

import numpy as np

from core.material_color_solver import MaterialParams, linear_to_srgb_uint8


def _material_solver_value_error(material_label: str, reason: str) -> ValueError:
    label = str(material_label or "selected material").strip() or "selected material"
    return ValueError(
        f"Material '{label}' cannot be used by the material solver: {reason}. "
        "Re-fit Stage A or import a complete Lumina material export."
    )


_STAGE_A_PARAMS_FILE_REASON = (
    "stage_a_params_file must reference an existing file inside the material directory"
)


def _stage_a_params_file_error(material_label: str) -> ValueError:
    return _material_solver_value_error(material_label, _STAGE_A_PARAMS_FILE_REASON)


def _load_json_object(path: Path, error_message: str) -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError(error_message) from exc
    if not isinstance(payload, dict):
        raise ValueError(error_message)
    return payload


def _resolve_stage_a_params_path(
    material_dir: Path,
    archive: dict[str, Any],
    *,
    material_label: str,
) -> Path:
    raw_value = archive.get("stage_a_params_file")
    if raw_value is None:
        raw_filename = "stage_A_parameters.json"
    elif isinstance(raw_value, str):
        raw_filename = raw_value.strip()
    else:
        raise _stage_a_params_file_error(material_label)

    normalized = raw_filename.replace("\\", "/")
    windows_path = PureWindowsPath(raw_filename)
    if (
        not normalized
        or normalized.startswith("/")
        or windows_path.drive
        or windows_path.is_absolute()
        or Path(raw_filename).is_absolute()
    ):
        raise _stage_a_params_file_error(material_label)

    path_parts = tuple(part for part in normalized.split("/") if part)
    if not path_parts or any(part in {".", ".."} for part in path_parts):
        raise _stage_a_params_file_error(material_label)

    try:
        material_root = material_dir.resolve(strict=True)
        resolved_path = material_dir.joinpath(*path_parts).resolve(strict=True)
    except (OSError, RuntimeError) as exc:
        raise _stage_a_params_file_error(material_label) from exc

    try:
        resolved_path.relative_to(material_root)
    except ValueError as exc:
        raise _stage_a_params_file_error(material_label) from exc

    if not resolved_path.is_file():
        raise _stage_a_params_file_error(material_label)
    return resolved_path


def _solver_vector(
    raw_value: Any,
    *,
    material_label: str,
    field_path: str,
    bounded_unit: bool = False,
    positive: bool = False,
) -> np.ndarray:
    if not isinstance(raw_value, (list, tuple)):
        raise _material_solver_value_error(
            material_label,
            f"{field_path} must contain exactly 3 finite numbers",
        )
    try:
        vector = np.asarray(raw_value, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise _material_solver_value_error(
            material_label,
            f"{field_path} must contain exactly 3 finite numbers",
        ) from exc
    if vector.shape != (3,) or not np.all(np.isfinite(vector)):
        raise _material_solver_value_error(
            material_label,
            f"{field_path} must contain exactly 3 finite numbers",
        )
    if bounded_unit and not np.all((0.0 <= vector) & (vector <= 1.0)):
        raise _material_solver_value_error(
            material_label,
            f"{field_path} must contain numbers in [0, 1]",
        )
    if positive and not np.all(vector > 0.0):
        raise _material_solver_value_error(
            material_label,
            f"{field_path} must contain positive numbers",
        )
    return vector


def validate_stage_a_solver_parameters(
    stage_a: Any,
    *,
    material_label: str,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Validate and extract the Stage A vectors required by the material solver.
    校验并提取材料求解器所需的 Stage A 向量。

    Args:
        stage_a: Parsed Stage A JSON payload. (已解析的 Stage A JSON 数据)
        material_label: Logical material label for user-facing errors.
            (用于错误提示的逻辑耗材标识)

    Returns:
        ``E``, ``k``, and white-substrate ``C0`` vectors. (E、k 和白底 C0 向量)
    """
    if not isinstance(stage_a, dict):
        raise _material_solver_value_error(
            material_label,
            "Stage A parameters must be a JSON object",
        )
    parameters = stage_a.get("parameters")
    if not isinstance(parameters, dict):
        raise _material_solver_value_error(
            material_label,
            "parameters must be a JSON object",
        )
    channels = parameters.get("channels")
    if not isinstance(channels, list) or not channels:
        raise _material_solver_value_error(
            material_label,
            "parameters.channels[0] must be an object with E and k vectors",
        )
    channel0 = channels[0]
    if not isinstance(channel0, dict):
        raise _material_solver_value_error(
            material_label,
            "parameters.channels[0] must be an object with E and k vectors",
        )

    E = _solver_vector(
        channel0.get("E"),
        material_label=material_label,
        field_path="parameters.channels[0].E",
        bounded_unit=True,
    )
    k = _solver_vector(
        channel0.get("k"),
        material_label=material_label,
        field_path="parameters.channels[0].k",
        positive=True,
    )

    c0_raw: Any = None
    substrates = parameters.get("substrates")
    if isinstance(substrates, list):
        for substrate in substrates:
            if (
                isinstance(substrate, dict)
                and substrate.get("substrate_id") == "white"
            ):
                c0_raw = substrate.get("C0")
                break
    if c0_raw is None:
        fitted_substrates = stage_a.get("fitted_substrates")
        if isinstance(fitted_substrates, dict):
            white_fitted = fitted_substrates.get("white")
            if isinstance(white_fitted, dict):
                c0_raw = white_fitted.get("C0")
    if c0_raw is None:
        raise _material_solver_value_error(
            material_label,
            "Stage A parameters must include white substrate C0 as "
            "parameters.substrates[substrate_id='white'].C0 or "
            "fitted_substrates.white.C0",
        )
    C0_white = _solver_vector(
        c0_raw,
        material_label=material_label,
        field_path="white substrate C0",
        bounded_unit=True,
    )
    return E, k, C0_white


def load_material_params_from_dir(
    material_dir: str | Path,
    *,
    directory_name: str | None = None,
) -> MaterialParams:
    """Load one material archive from its resolved directory.

    Args:
        material_dir: Directory containing ``material.json`` and Stage A data.
            (包含 material.json 与 Stage A 数据的目录)
        directory_name: Stable archive-relative identity used for recipe and
            error labels. Defaults to the directory name. (稳定耗材标识)

    Returns:
        MaterialParams: Validated solver parameters and preview colour.
    """
    material_dir = Path(material_dir)
    label = str(directory_name or material_dir.name)
    archive_path = material_dir / "material.json"
    if not archive_path.exists():
        raise FileNotFoundError(f"material.json not found in {label}")
    archive = _load_json_object(
        archive_path,
        f"Material '{label}' has an unreadable material.json. "
        "Import a complete material archive.",
    )
    material_name = str(archive.get("material_name") or label)

    stage_a_path = _resolve_stage_a_params_path(
        material_dir,
        archive,
        material_label=label,
    )
    try:
        stage_a = json.loads(stage_a_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise _stage_a_params_file_error(label) from exc
    E, k, C0_white = validate_stage_a_solver_parameters(
        stage_a,
        material_label=label,
    )

    material_summary = archive.get("material_summary")
    if not isinstance(material_summary, dict):
        material_summary = {}
    estimated_rgb_raw = material_summary.get("estimated_rgb")
    if isinstance(estimated_rgb_raw, list) and len(estimated_rgb_raw) >= 3:
        estimated_rgb = np.asarray(estimated_rgb_raw[:3], dtype=np.uint8)
    else:
        estimated_rgb = linear_to_srgb_uint8(E.reshape(1, 3))[0]

    return MaterialParams(
        name=material_name,
        directory_name=label,
        E=E,
        k=k,
        C0_white=C0_white,
        estimated_rgb=estimated_rgb,
        material_type=(
            archive["material_type"].strip() or None
            if isinstance(archive.get("material_type"), str)
            else None
        ),
    )
