"""Shared palette layer-stack meshing used by the browser mesh worker."""

from __future__ import annotations

import numpy as np
import pytest

from core.layer_stack_meshing import build_palette_role_meshes


def _labels(width: int, height: int, materials: int = 4) -> np.ndarray:
    return np.fromfunction(
        lambda y, x: (x + 2 * y) % materials,
        (height, width),
        dtype=int,
    ).astype(np.int16)


def _recipes(targets: int, color_layers: int, materials: int) -> np.ndarray:
    return np.asarray(
        [[(target + layer) % materials for layer in range(color_layers)] for target in range(targets)],
        dtype=np.int32,
    )


def _build(
    labels: np.ndarray,
    recipes: np.ndarray,
    *,
    roles: tuple[str, ...] = ("combined",),
    color_layers: int = 5,
    backing_layers: int = 15,
    backing_material: int = 0,
    material_count: int = 8,
):
    return build_palette_role_meshes(
        labels,
        recipes,
        roles=roles,
        color_layers=color_layers,
        backing_layers=backing_layers,
        backing_material=backing_material,
        material_count=material_count,
        pixel_scale_mm=0.1,
        layer_height_mm=0.08,
    )


@pytest.mark.parametrize("material_count", [4, 6, 8])
def test_palette_roles_mesh_every_present_material_watertight(material_count: int) -> None:
    labels = _labels(17, 11, materials=4)
    recipes = _recipes(4, 5, material_count)

    [role] = _build(
        labels,
        recipes,
        material_count=material_count,
    )

    assert role.role == "combined"
    assert role.z_edges == (0, 1, 2, 3, 4, 5, 20)
    assert role.expected_volume_mm3 == pytest.approx(2.992, abs=1e-9)
    assert [item.material_id for item in role.meshes] == list(range(material_count))
    total_volume = 0.0
    for item in role.meshes:
        mesh = item.mesh
        assert mesh.is_watertight
        assert mesh.is_winding_consistent
        assert item.expected_volume_mm3 > 0.0
        assert float(mesh.volume) == pytest.approx(
            item.expected_volume_mm3,
            rel=1e-6,
            abs=1e-6,
        )
        assert mesh.bounds[0][2] >= 0.0
        assert mesh.bounds[1][2] <= 1.6 + 1e-6
        total_volume += float(mesh.volume)
    assert total_volume == pytest.approx(role.expected_volume_mm3, rel=1e-6)


def test_air_recipe_member_keeps_neighbour_layers_and_excludes_its_volume() -> None:
    labels = _labels(17, 11, materials=4)
    recipes = _recipes(4, 6, 5)
    recipes[1, 2] = -1

    [role] = _build(
        labels,
        recipes,
        color_layers=6,
        material_count=5,
    )

    assert role.z_edges == (0, 1, 2, 3, 4, 5, 6, 21)
    assert role.expected_volume_mm3 == pytest.approx(3.1064, abs=1e-9)
    assert len(role.meshes) == 5
    for item in role.meshes:
        assert item.mesh.is_watertight
        assert float(item.mesh.volume) == pytest.approx(
            item.expected_volume_mm3,
            rel=1e-6,
            abs=1e-6,
        )


def test_transparent_labels_leave_the_backing_footprint_open() -> None:
    labels = _labels(17, 11, materials=4)
    recipes = _recipes(4, 5, 4)
    labels[2:5, 3:7] = -1

    [role] = _build(
        labels,
        recipes,
        color_layers=5,
        material_count=4,
    )

    assert role.expected_volume_mm3 == pytest.approx(2.8, abs=1e-9)
    for item in role.meshes:
        assert item.mesh.is_watertight
        assert float(item.mesh.volume) == pytest.approx(
            item.expected_volume_mm3,
            rel=1e-6,
            abs=1e-6,
        )


def test_eleven_layer_recipe_uses_the_layer_schedule_as_z_boundaries() -> None:
    labels = _labels(17, 11, materials=4)
    recipes = _recipes(4, 11, 8)

    [role] = _build(
        labels,
        recipes,
        color_layers=11,
        material_count=8,
    )

    assert role.z_edges == (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 26)
    assert role.expected_volume_mm3 == pytest.approx(3.8896, abs=1e-9)
    for item in role.meshes:
        assert item.mesh.is_watertight
        assert item.mesh.bounds[1][2] <= 26 * 0.08 + 1e-6


def test_separate_backing_roles_keep_independent_surfaces() -> None:
    labels = _labels(17, 11, materials=4)
    recipes = _recipes(4, 5, 4)

    model, backing = _build(
        labels,
        recipes,
        roles=("model", "backing"),
        color_layers=5,
        material_count=4,
    )

    assert model.role == "model"
    assert model.z_edges == (0, 1, 2, 3, 4, 5)
    assert model.expected_volume_mm3 == pytest.approx(0.748, abs=1e-9)
    assert backing.role == "backing"
    assert backing.z_edges == (0, 15)
    assert backing.expected_volume_mm3 == pytest.approx(2.244, abs=1e-9)
    assert [item.material_id for item in backing.meshes] == [0]
    backing_mesh = backing.meshes[0].mesh
    np.testing.assert_allclose(
        backing_mesh.bounds,
        [[0.0, 0.0, 0.0], [1.7, 1.1, 1.2]],
        atol=1e-6,
    )
    assert backing_mesh.is_watertight


def test_absent_material_has_no_mesh_and_invalid_labels_are_rejected() -> None:
    labels = np.zeros((3, 4), dtype=np.int16)
    recipes = np.zeros((1, 5), dtype=np.int32)

    [role] = _build(
        labels,
        recipes,
        color_layers=5,
        backing_layers=2,
        backing_material=1,
        material_count=3,
    )

    assert [item.material_id for item in role.meshes] == [0, 1]
    assert role.expected_volume_mm3 == pytest.approx(3 * 4 * 0.01 * 0.08 * 7)

    bad_labels = labels.copy()
    bad_labels[0, 0] = 1
    with pytest.raises(ValueError, match="target outside the palette"):
        _build(bad_labels, recipes, color_layers=5, material_count=3)

    bad_recipes = recipes.copy()
    bad_recipes[0, 0] = 3
    with pytest.raises(ValueError, match="outside the .*material palette"):
        _build(labels, bad_recipes, color_layers=5, material_count=3)
