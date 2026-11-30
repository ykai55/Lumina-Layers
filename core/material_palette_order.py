"""Pure material-palette identity, ordering and RGB packing helpers.

These helpers define the historical recipe-column order used by the bounded
candidate runtime and the identity-safe order used by the dynamic catalog.
They deliberately depend only on NumPy and the material physics descriptors so
the browser Pyodide bridge can import them without the solver cache, disk I/O
or thread-pool modules.

纯耗材调色板身份、排序与 RGB 打包辅助函数。这里定义有界候选运行时使用的
历史配方列顺序，以及动态目录使用的身份安全顺序；仅依赖 NumPy 与耗材参数，
因此浏览器 Pyodide 桥接可以直接导入，而无需加载求解缓存、磁盘 I/O 或线程池模块。
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

import numpy as np

from core.material_color_solver import MaterialParams

_PARAMETER_DECIMALS = 6


def describe_material(mat: MaterialParams) -> dict[str, Any]:
    """Describe stable identity and effective Beer-Lambert parameters.
    描述稳定耗材身份与有效 Beer-Lambert 参数。

    Preserve the existing six-decimal cache equivalence for fitted parameters.
    保留拟合参数现有的六位小数缓存等价规则。

    Args:
        mat: Material identity and optical parameters. (耗材身份与光学参数)

    Returns:
        dict[str, Any]: JSON-compatible effective descriptor.
            可 JSON 序列化的有效参数描述。
    """
    return {
        "directory_name": str(mat.directory_name),
        "name": str(mat.name),
        "E": [round(float(v), _PARAMETER_DECIMALS) for v in mat.E.tolist()],
        "k": [round(float(v), _PARAMETER_DECIMALS) for v in mat.k.tolist()],
        "C0_white": [
            round(float(v), _PARAMETER_DECIMALS) for v in mat.C0_white.tolist()
        ],
    }


def describe_palette(materials: list[MaterialParams]) -> list[dict[str, Any]]:
    """Return directly comparable descriptors in established recipe order.
    按既有配方顺序返回可直接比较的耗材描述。

    Materials with equal optical parameters keep their original input order.
    光学参数相同的耗材保持原输入顺序。

    Args:
        materials: Non-empty material palette. 非空耗材列表。

    Returns:
        list[dict[str, Any]]: Descriptors in canonical recipe-column order.
            按规范配方列顺序排列的耗材描述。
    """
    if not materials:
        raise ValueError("Cannot describe an empty palette")
    return [describe_material(materials[i]) for i in canonical_palette_order(materials)]


def legacy_material_enumeration_key(mat: MaterialParams) -> str:
    """Preserve the historical recipe enumeration and sampling order only.

    Bounded sampling and equal-colour recipe choices depend on this historical
    order. It is never a cache identity, filename, or equality check.
    仅保留历史配方枚举与采样顺序；它绝不用于缓存身份、文件名或相等判断。
    """
    descriptor = describe_material(mat)
    optical_parameters = {
        field: descriptor[field] for field in ("E", "k", "C0_white")
    }
    serialized = json.dumps(optical_parameters, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def canonical_palette_order(materials: list[MaterialParams]) -> list[int]:
    """Return the established enumeration and sampling order of material indices.
    返回既有枚举与采样算法使用的耗材索引顺序。

    Preserve historical optical-parameter ordering and stable input ties so
    existing colour results and physical recipes remain unchanged. Cache reuse
    separately compares full material descriptors directly.
    保留历史光学参数排序与输入顺序并列规则，使颜色结果和物理配方保持不变。
    缓存复用另行直接比较完整耗材描述。
    """
    enumeration_keys = [legacy_material_enumeration_key(material) for material in materials]
    return sorted(range(len(materials)), key=lambda i: enumeration_keys[i])


def serialized_material(material: MaterialParams) -> str:
    """Serialize one effective material descriptor for identity comparisons."""
    return json.dumps(describe_material(material), sort_keys=True, separators=(",", ":"))


def validate_materials(materials: list[MaterialParams]) -> None:
    """Validate a non-empty palette of material parameter records."""
    if not isinstance(materials, list) or not materials:
        raise ValueError("materials must be a non-empty list")
    if not all(isinstance(material, MaterialParams) for material in materials):
        raise TypeError("materials must contain MaterialParams values")


def legacy_dynamic_enumeration_key(material: MaterialParams) -> str:
    """Preserve the historical dynamic recipe order, never cache identity.
    保留历史动态配方顺序；该键不用于缓存身份。

    Equal optical results retain the same physical material choice. Cache
    records instead compare the complete saved descriptors directly.
    """
    payload = {
        "directory_name": str(material.directory_name).strip().casefold(),
        "name": str(material.name).strip().casefold(),
        "optical_fingerprint": legacy_material_enumeration_key(material),
    }
    serialized = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def dynamic_material_canonical_order(
    materials: list[MaterialParams],
) -> tuple[int, ...]:
    """Return identity-safe canonical indices for dynamic catalog building.
    返回用于动态目录构建的身份安全规范索引。

    Args:
        materials: Non-empty material palette in current user order. 当前用户
            顺序的非空耗材列表。

    Returns:
        tuple[int, ...]: Original palette indices sorted by stable material
            identity and optical properties. 按稳定耗材身份和光学参数排序后的
            原始列表索引。

    Raises:
        TypeError: If an entry is not a ``MaterialParams`` instance. 列表项
            不是 ``MaterialParams`` 实例。
        ValueError: If ``materials`` is not a non-empty list or contains
            duplicate material identities. ``materials`` 不是非空列表，或包含
            重复耗材身份。
    """
    validate_materials(materials)
    identities = [serialized_material(material) for material in materials]
    if len(identities) != len(set(identities)):
        raise ValueError(
            "dynamic material catalog does not support duplicate material identities"
        )
    enumeration_keys = [legacy_dynamic_enumeration_key(material) for material in materials]
    return tuple(sorted(range(len(materials)), key=lambda index: enumeration_keys[index]))


def pack_srgb(srgb: np.ndarray) -> np.ndarray:
    """Pack ``(N, 3)`` uint8 sRGB rows into one opaque 24-bit integer per row."""
    values = srgb.astype(np.uint64, copy=False)
    return (values[:, 0] << 16) | (values[:, 1] << 8) | values[:, 2]
