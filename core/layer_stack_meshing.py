"""Per-material meshes for the browser palette/recipe layer-stack contract.

The browser pipeline resolves one Top2Bottom material recipe per quantized
colour and hands the worker a target-resolution label grid.  This module turns
that grid into the same labelled Z/Y/X volume the backend mesher consumes and
calls :func:`core.layered_meshing.build_labeled_surface_mesh` for every
material.  Keeping the expansion here gives the backend and Pyodide one code
path for Air cells, backing footprints and separate print roles.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

import numpy as np
import trimesh

from core.layered_meshing import LayeredMeshPolicy, build_labeled_surface_mesh


_VALID_ROLES = ("combined", "model", "backing")


@dataclass(frozen=True, slots=True)
class LayerStackMesh:
    """One material mesh built from a palette role volume."""

    material_id: int
    mesh: trimesh.Trimesh
    expected_volume_mm3: float


@dataclass(frozen=True, slots=True)
class LayerStackRoleResult:
    """Meshes and physical layer boundaries for one print role."""

    role: str
    meshes: tuple[LayerStackMesh, ...]
    z_edges: tuple[int, ...]
    expected_volume_mm3: float


def _as_label_array(value: object, name: str) -> np.ndarray:
    array = np.asarray(value)
    if array.ndim != 2:
        raise ValueError(f"{name} must have shape (height, width)")
    if array.dtype.kind not in "iu":
        raise ValueError(f"{name} must contain integer labels")
    return array


def _expand_color_layers(
    labels: np.ndarray,
    palette_recipes: np.ndarray,
    *,
    color_layers: int,
) -> np.ndarray:
    target_count = int(palette_recipes.shape[0])
    if target_count <= 0:
        raise ValueError("palette recipes must contain at least one target")
    if labels.size and (int(labels.min()) < -1 or int(labels.max()) >= target_count):
        raise ValueError("label grid contains a target outside the palette")
    if palette_recipes.size and (
        int(palette_recipes.min()) < -1
        or int(palette_recipes.max()) >= 0x7FFF
    ):
        raise ValueError("palette recipes contain an unsupported material label")
    layers = np.empty((color_layers, *labels.shape), dtype=np.int16)
    solid = labels >= 0
    safe_labels = np.where(solid, labels, 0)
    for layer in range(color_layers):
        expanded = palette_recipes[safe_labels, layer].astype(np.int16, copy=True)
        expanded[~solid] = -1
        layers[layer] = expanded
    return layers


def _backing_layer(
    labels: np.ndarray,
    *,
    backing_material: int,
) -> np.ndarray:
    backing = np.full(labels.shape, -1, dtype=np.int16)
    backing[labels >= 0] = np.int16(backing_material)
    return backing


def _role_volume(
    role: str,
    labels: np.ndarray,
    palette_recipes: np.ndarray,
    *,
    color_layers: int,
    backing_layers: int,
    backing_material: int,
) -> tuple[np.ndarray, list[int]]:
    if role not in _VALID_ROLES:
        raise ValueError(f"unknown layer-stack role: {role}")
    color = (
        _expand_color_layers(
            labels,
            palette_recipes,
            color_layers=color_layers,
        )
        if role != "backing" and color_layers > 0
        else None
    )
    backing = (
        _backing_layer(labels, backing_material=backing_material)
        if role != "model"
        else None
    )
    if role == "model":
        if color is None:
            return np.empty((0, *labels.shape), dtype=np.int16), [0]
        return color, list(range(color_layers + 1))
    if role == "backing":
        return backing[None, :, :], [0, backing_layers]
    planes = [] if color is None else [color]
    planes.append(backing[None, :, :])
    volume = np.concatenate(planes, axis=0)
    z_edges = list(range(color_layers + 1))
    z_edges.append(color_layers + backing_layers)
    return volume, z_edges


def _validate_recipe_bounds(
    palette_recipes: np.ndarray,
    *,
    material_count: int,
) -> None:
    if palette_recipes.size == 0:
        return
    if int(palette_recipes.min()) < -1 or int(palette_recipes.max()) >= material_count:
        raise ValueError(
            f"palette recipe material is outside the {material_count}-material palette"
        )


def build_palette_role_meshes(
    labels: object,
    palette_recipes: object,
    *,
    roles: Iterable[str],
    color_layers: int,
    backing_layers: int,
    backing_material: int,
    material_count: int,
    pixel_scale_mm: float,
    layer_height_mm: float,
    policy: LayeredMeshPolicy | None = None,
) -> tuple[LayerStackRoleResult, ...]:
    """Build per-material meshes for one or more print roles.

    Args:
        labels: ``(height, width)`` target-resolution labels; ``-1`` is Air.
        palette_recipes: ``(target_count, color_layers)`` material labels;
            ``-1`` is an Air layer member.
        roles: Any of ``combined``, ``model`` and ``backing``.
        color_layers: Number of color recipe layers.
        backing_layers: Physical backing layer depth.
        backing_material: Material used for the solid footprint backing.
        material_count: Number of materials in the selected palette.
        pixel_scale_mm: Pixel edge length.
        layer_height_mm: Physical height of one layer.
        policy: Optional backend mesher validation policy.
    """

    label_grid = _as_label_array(labels, "labels")
    recipes = np.asarray(palette_recipes)
    if recipes.ndim != 2 or recipes.shape[1] != int(color_layers):
        raise ValueError("palette_recipes must have shape (target_count, color_layers)")
    if recipes.dtype.kind not in "iu":
        raise ValueError("palette_recipes must contain integer material labels")
    if int(color_layers) < 0 or int(backing_layers) < 1:
        raise ValueError("color layer count must be non-negative and backing layers positive")
    if not (0 <= int(backing_material) < int(material_count)):
        raise ValueError("backing material is outside the palette")
    if not (float(pixel_scale_mm) > 0.0 and float(layer_height_mm) > 0.0):
        raise ValueError("pixel and layer scales must be positive")
    _validate_recipe_bounds(recipes, material_count=int(material_count))

    height_px, width_px = label_grid.shape
    if height_px <= 0 or width_px <= 0:
        raise ValueError("label grid must not be empty")
    pixel_area = float(pixel_scale_mm) * float(pixel_scale_mm)
    outputs: list[LayerStackRoleResult] = []
    for role in roles:
        volume, z_edges = _role_volume(
            role,
            label_grid,
            recipes,
            color_layers=int(color_layers),
            backing_layers=int(backing_layers),
            backing_material=int(backing_material),
        )
        if volume.shape[0] == 0:
            outputs.append(
                LayerStackRoleResult(
                    role=role,
                    meshes=(),
                    z_edges=tuple(z_edges),
                    expected_volume_mm3=0.0,
                )
            )
            continue
        widths = np.diff(np.asarray(z_edges, dtype=np.int64))
        role_total = 0.0
        meshes: list[LayerStackMesh] = []
        for material_id in range(int(material_count)):
            selected = volume == material_id
            layer_counts = np.count_nonzero(selected, axis=(1, 2))
            if not int(layer_counts.sum()):
                continue
            expected_volume = (
                float(np.dot(layer_counts, widths))
                * pixel_area
                * float(layer_height_mm)
            )
            role_total += expected_volume
            mesh = build_labeled_surface_mesh(
                volume,
                material_id=material_id,
                height_px=height_px,
                policy=policy,
                z_edges=np.asarray(z_edges, dtype=np.int64),
            )
            if mesh is None:
                continue
            mesh.apply_transform(
                np.diag(
                    [
                        float(pixel_scale_mm),
                        float(pixel_scale_mm),
                        float(layer_height_mm),
                        1.0,
                    ]
                )
            )
            mesh.vertices = np.asarray(mesh.vertices, dtype=np.float32)
            meshes.append(
                LayerStackMesh(
                    material_id=material_id,
                    mesh=mesh,
                    expected_volume_mm3=expected_volume,
                )
            )
        outputs.append(
            LayerStackRoleResult(
                role=role,
                meshes=tuple(meshes),
                z_edges=tuple(int(value) for value in z_edges),
                expected_volume_mm3=role_total,
            )
        )
    return tuple(outputs)


__all__ = [
    "LayerStackMesh",
    "LayerStackRoleResult",
    "build_palette_role_meshes",
]
