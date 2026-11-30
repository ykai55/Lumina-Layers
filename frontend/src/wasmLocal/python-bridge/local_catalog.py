"""Browser bridge for the shared dynamic material candidate catalog.

The worker extracts ``materials.zip`` and calls :func:`build_catalog`. Recipe
enumeration, bounded sampling, Lab-cell coverage selection, full-stack
Beer-Lambert prediction, packed-RGB deduplication and dynamic order all come
from ``core.material_candidate_universe``. This module only handles browser
files, archive loading and the worker's metadata/array transport.

worker 解压 ``materials.zip`` 后调用 :func:`build_catalog`。配方枚举、有界采样、
Lab 网格覆盖选择、完整叠层 Beer-Lambert 预测、packed-RGB 去重与动态顺序全部来自
``core.material_candidate_universe``；本模块只负责浏览器文件、档案加载以及
worker 的元数据/数组传输。
"""

from __future__ import annotations

import hashlib
import json
import shutil
import time
import zipfile
from pathlib import Path, PureWindowsPath
from typing import Any

import numpy as np

from core.material_archive_params import load_material_params_from_dir
from core.material_candidate_universe import (
    DYNAMIC_CANDIDATE_BUDGET,
    build_dynamic_catalog_rows,
    candidate_pool_multiplier_for_budget,
    select_candidate_recipes,
)
from core.material_color_solver import MaterialParams, find_white_material_index
from core.material_layer_dp import DEFAULT_STATE_CELL_LAB
from core.material_palette_order import (
    canonical_palette_order,
    describe_material,
    dynamic_material_canonical_order,
)

_CATALOG_CACHE: dict[str, dict[str, Any]] = {}


def _safe_relative_name(name: str) -> str:
    normalized = str(name).replace("\\", "/").strip("/")
    windows_path = PureWindowsPath(name)
    parts = tuple(part for part in normalized.split("/") if part)
    if (
        not parts
        or windows_path.drive
        or windows_path.is_absolute()
        or any(part in {".", ".."} for part in parts)
    ):
        raise ValueError(f"invalid material directory: {name}")
    return "/".join(parts)


def _discover_material_directories(root: Path) -> list[str]:
    directories = []
    for archive_path in root.rglob("material.json"):
        relative = archive_path.parent.relative_to(root).as_posix()
        directories.append(relative)
    return sorted(directories)


def _load_materials(
    materials_root: Path,
    selected_directories: list[str],
) -> tuple[list[MaterialParams], bool]:
    if selected_directories:
        names = [_safe_relative_name(name) for name in selected_directories]
        materials = []
        for name in names:
            directory = materials_root / Path(*name.split("/"))
            if not directory.is_dir():
                raise FileNotFoundError(f"Material directory not found: {name}")
            materials.append(
                load_material_params_from_dir(directory, directory_name=name)
            )
        discovered = set(_discover_material_directories(materials_root))
        return materials, set(names) == discovered
    names = _discover_material_directories(materials_root)
    if not names:
        raise FileNotFoundError(f"no material.json below {materials_root}")
    return [
        load_material_params_from_dir(
            materials_root / Path(*name.split("/")),
            directory_name=name,
        )
        for name in names
    ], False


def _extract_materials(zip_path: str, root: Path) -> Path:
    shutil.rmtree(root, ignore_errors=True)
    root.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as archive:
        archive.extractall(root)
    materials_root = root / "materials"
    return materials_root if materials_root.is_dir() else root


def _catalog_key(
    canonical_materials: list[MaterialParams],
    *,
    min_layers: int,
    max_layers: int,
    layer_height_mm: float,
    substrate: str,
    backing_index: int,
) -> str:
    payload = {
        "materials": [describe_material(material) for material in canonical_materials],
        "min_layers": int(min_layers),
        "max_layers": int(max_layers),
        "layer_height_mm": round(float(layer_height_mm), 6),
        "substrate": str(substrate),
        "backing_index": int(backing_index),
        "candidate_budget": int(DYNAMIC_CANDIDATE_BUDGET),
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _write_catalog(rows, out_dir: Path) -> dict[str, str]:
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = {
        "srgb": out_dir / "candidate_srgb.u8",
        "lab": out_dir / "candidate_lab.f64",
        "recipes": out_dir / "candidate_recipes.i32",
        "min_counts": out_dir / "min_counts.i16",
        "reachable": out_dir / "max_reachable.u8",
    }
    rows.score_srgb.astype(np.uint8).tofile(paths["srgb"])
    rows.score_lab.astype("<f8").tofile(paths["lab"])
    rows.print_recipes.astype("<i4").tofile(paths["recipes"])
    rows.minimum_actual_layer_counts.astype("<i2").tofile(paths["min_counts"])
    rows.max_layer_reachable.astype(np.uint8).tofile(paths["reachable"])
    return {name: str(path) for name, path in paths.items()}


def _array_hashes(rows) -> tuple[dict[str, str], str]:
    reachable = rows.max_layer_reachable.astype(np.uint8)
    array_sha256 = {
        "score_srgb": hashlib.sha256(rows.score_srgb.astype(np.uint8).tobytes()).hexdigest(),
        "score_lab": hashlib.sha256(rows.score_lab.tobytes()).hexdigest(),
        "print_recipes_canonical": hashlib.sha256(rows.print_recipes.tobytes()).hexdigest(),
        "minimum_actual_layer_counts": hashlib.sha256(
            rows.minimum_actual_layer_counts.tobytes()
        ).hexdigest(),
        "max_layer_reachable": hashlib.sha256(reachable.tobytes()).hexdigest(),
    }
    digest = hashlib.sha256()
    digest.update(str(rows.score_srgb.shape[0]).encode("ascii"))
    for array in (
        rows.score_srgb.astype(np.uint8),
        rows.score_lab,
        rows.print_recipes,
        rows.minimum_actual_layer_counts,
        reachable,
    ):
        digest.update(np.ascontiguousarray(array).tobytes())
    return array_sha256, digest.hexdigest()


def build_catalog(
    materials_zip_path: str,
    config_json: str,
    out_root: str = "/tmp/integration_catalog",
) -> str:
    """Build one dynamic catalog and return the worker metadata JSON string."""
    config = json.loads(config_json)
    selected = list(config.get("selected_material_directories") or [])
    min_layers = int(config.get("min_layers", 5))
    max_layers = int(config.get("max_layers", 10))
    layer_height_mm = float(config.get("layer_height_mm", 0.08))
    substrate = str(config.get("substrate", "white")).lower()
    if substrate not in {"white", "black"}:
        raise ValueError("substrate must be 'white' or 'black'")
    saved_hash = str(config.get("saved_descriptor_hash") or "")

    materials_root = _extract_materials(materials_zip_path, Path("/tmp/lumina_materials"))
    materials, order_matched = _load_materials(materials_root, selected)
    dynamic_order = dynamic_material_canonical_order(materials)
    canonical_materials = [materials[index] for index in dynamic_order]

    backing_raw = config.get("backing_index")
    if backing_raw is None:
        backing_user = find_white_material_index(
            materials, max_linear_distance=float("inf")
        )
        if backing_user is None:
            backing_user = 0
    else:
        backing_user = int(backing_raw)
    if not 0 <= backing_user < len(materials):
        raise ValueError("backing index is outside the palette")
    canonical_backing = dynamic_order.index(backing_user)

    key = _catalog_key(
        canonical_materials,
        min_layers=min_layers,
        max_layers=max_layers,
        layer_height_mm=layer_height_mm,
        substrate=substrate,
        backing_index=canonical_backing,
    )
    cached = _CATALOG_CACHE.get(key)
    if cached is not None:
        meta = dict(cached)
        meta["cache_hit"] = True
        return json.dumps(meta)

    started = time.perf_counter()
    enumeration_materials = [
        canonical_materials[index]
        for index in canonical_palette_order(canonical_materials)
    ]
    candidate_builds: list[dict[str, Any]] = []

    def recipes_for_layer(layer_count: int) -> np.ndarray:
        selection = select_candidate_recipes(
            materials=enumeration_materials,
            layer_count=layer_count,
            layer_height_mm=layer_height_mm,
            substrate=substrate,
            candidate_budget=DYNAMIC_CANDIDATE_BUDGET,
            candidate_pool_multiplier=candidate_pool_multiplier_for_budget(
                DYNAMIC_CANDIDATE_BUDGET
            ),
            batch_recipe_count=524_288,
            execution_rows=65_536,
            seed=0,
            lab_grid_resolution=64,
            layer_dp_min_layer_count=11,
            layer_dp_state_cell_lab=DEFAULT_STATE_CELL_LAB,
            worker_count=1,
        )
        candidate_builds.append(
            {
                "layer_count": int(layer_count),
                "rows": int(selection.recipes.shape[0]),
                "worker_count": int(selection.worker_count),
                "layer_dp": selection.build_info,
            }
        )
        return selection.recipes

    rows = build_dynamic_catalog_rows(
        materials=canonical_materials,
        backing_index=canonical_backing,
        layer_height_mm=layer_height_mm,
        substrate=substrate,
        min_layer_count=min_layers,
        max_layer_count=max_layers,
        candidate_recipes_for_layer=recipes_for_layer,
        block_rows=65_536,
    )
    build_seconds = time.perf_counter() - started
    out_dir = Path(out_root) / key
    paths = _write_catalog(rows, out_dir)
    array_sha256, catalog_hash = _array_hashes(rows)

    optical_order = canonical_palette_order(materials)
    position_in_dynamic = {
        source: position for position, source in enumerate(dynamic_order)
    }
    enum_to_dynamic = [position_in_dynamic[source] for source in optical_order]
    meta = {
        "ok": True,
        "source": "project",
        "key": key,
        "descriptor_hash": key,
        "descriptor_match_saved": key == saved_hash if saved_hash else None,
        "saved_descriptor_hash": saved_hash,
        "rows": int(rows.score_srgb.shape[0]),
        "rows_before_dedup": int(rows.candidate_count_before_dedup),
        "array_sha256": array_sha256,
        "catalog_hash": catalog_hash,
        "build_seconds": build_seconds,
        "layers": list(rows.layers),
        "dedup_seconds": None,
        "lab_seconds": None,
        "dynamic_order": [int(value) for value in dynamic_order],
        "enum_to_dynamic": [int(value) for value in enum_to_dynamic],
        "backing_index_canonical": int(canonical_backing),
        "backing_index_user": int(dynamic_order[canonical_backing]),
        "min_layers": int(min_layers),
        "max_layers": int(max_layers),
        "recipes_width": int(rows.print_recipes.shape[1]),
        "layer_height_mm": float(layer_height_mm),
        "candidate_budget": int(DYNAMIC_CANDIDATE_BUDGET),
        "candidate_builds": candidate_builds,
        "material_order_matched": bool(order_matched),
        "materials": [describe_material(material) for material in materials],
        "material_palette": [
            {
                "directory_name": material.directory_name,
                "name": material.name,
                "estimated_rgb": [int(value) for value in material.estimated_rgb],
            }
            for material in materials
        ],
        "canonical_materials": [
            describe_material(material) for material in canonical_materials
        ],
        "output_dir": str(out_dir),
        "paths": paths,
        "cache_hit": False,
    }
    _CATALOG_CACHE[key] = dict(meta)
    return json.dumps(meta)
