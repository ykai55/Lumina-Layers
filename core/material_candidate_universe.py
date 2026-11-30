"""Pure NumPy candidate universe shared by backend runtimes and browser catalogs.

The bounded dynamic material catalog needs the same recipe universe in the
desktop backend and in the Pyodide worker: exact enumeration when ``M ** N``
fits the preview budget, deterministic low-discrepancy sampling plus Lab-cell
coverage selection otherwise, then full-stack Beer-Lambert prediction and
first-encounter RGB deduplication. This module owns that pure path. It avoids
disk caches, worker diagnostics and API logging so the browser bridge can
import it unchanged; the backend keeps its parallel executor, file cache and
error translation around these functions.

有界动态耗材目录需要在桌面后端与 Pyodide worker 中看到相同的候选宇宙：
``M ** N`` 未超过预览预算时精确枚举，否则使用确定性低差异采样与 Lab 网格覆盖
选择，再做完整叠层 Beer-Lambert 预测与按 RGB 首次出现去重。本模块承载这段纯
路径，不依赖磁盘缓存、worker 诊断或 API 日志；后端在其外层保留并行执行器、
文件缓存与错误转换。
"""

from __future__ import annotations

from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
import time
from typing import Any, Callable

import numpy as np

from core.material_candidate_sampling import (
    _low_discrepancy_recipes,
    _pair_ramp_recipes,
    _recipe_space_chunk,
    _safe_total_count,
    _uniform_recipes,
    _unique_rows_preserve_order,
)
from core.material_color_solver import (
    MaterialParams,
    _compute_material_affines,
    forward_batch_model,
    linear_to_srgb_uint8,
    rgb_to_lab,
)
from core.material_layer_dp import (
    DEFAULT_STATE_CELL_LAB as _LAYER_DP_DEFAULT_CELL,
    generate_layer_dp_recipes_cached,
)
from core.material_palette_order import canonical_palette_order, pack_srgb

PREVIEW_SAFE_CANDIDATE_BUDGET = 1_048_576
LEGACY_PERSISTED_CANDIDATE_BUDGET = 4_194_304
QUALITY_8M_CANDIDATE_BUDGET = 8_388_608
RECOMMENDED_PERSISTED_CANDIDATE_BUDGET = 33_554_432
MAX_PERSISTED_CANDIDATE_BUDGET = 67_108_864
DEFAULT_PERSISTED_CANDIDATE_BUDGET = RECOMMENDED_PERSISTED_CANDIDATE_BUDGET
DYNAMIC_CANDIDATE_BUDGET: int = PREVIEW_SAFE_CANDIDATE_BUDGET
"""Base catalog budget shared by dynamic Prepare and conversion.

宽层数范围按 ``dynamic_per_layer_candidate_budget`` 分摊该基础预算。
"""


def candidate_pool_multiplier_for_budget(candidate_budget: int) -> int:
    """Return the evaluated-candidate multiplier for one runtime budget."""
    budget = int(candidate_budget)
    if budget <= LEGACY_PERSISTED_CANDIDATE_BUDGET:
        return 8
    if budget <= QUALITY_8M_CANDIDATE_BUDGET:
        return 4
    if budget <= RECOMMENDED_PERSISTED_CANDIDATE_BUDGET:
        return 2
    return 1


def recipe_dtype_for_material_count(material_count: int) -> np.dtype:
    """Use the narrowest recipe dtype that can address every material."""
    if int(material_count) <= np.iinfo(np.uint8).max + 1:
        return np.dtype(np.uint8)
    return np.dtype(np.uint16)


@dataclass(frozen=True)
class CandidatePredictionBatch:
    recipes: np.ndarray
    achieved_srgb: np.ndarray
    achieved_lab: np.ndarray


@dataclass(frozen=True)
class CandidateUniverseSelection:
    """One layer's bounded candidates plus forward-model predictions."""

    recipes: np.ndarray
    achieved_srgb: np.ndarray
    achieved_lab: np.ndarray
    pinned_mask: np.ndarray
    worker_count: int
    build_info: dict[str, Any] | None = None


def _substrate_linear(substrate: str) -> np.ndarray:
    normalized = str(substrate).lower()
    if normalized == "white":
        return np.ones(3, dtype=np.float64)
    if normalized == "black":
        return np.zeros(3, dtype=np.float64)
    raise ValueError("substrate must be 'white' or 'black'")


def _predict_candidate_srgb_lab(
    *,
    recipes: np.ndarray,
    materials: list[MaterialParams],
    layer_height_mm: float,
    substrate: str,
    execution_rows: int | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    affines = _compute_material_affines(materials, float(layer_height_mm))
    substrate_rgb = _substrate_linear(substrate)
    recipe_arr = np.asarray(recipes)
    row_count = len(recipe_arr)
    block_rows = max(1, int(execution_rows or row_count))
    achieved_srgb = np.empty((row_count, 3), dtype=np.uint8)
    achieved_lab = np.empty((row_count, 3), dtype=np.float32)
    for start in range(0, row_count, block_rows):
        end = min(start + block_rows, row_count)
        block = recipe_arr[start:end]
        colors = np.empty((len(block), 3), dtype=np.float64)
        colors[:] = substrate_rgb
        for material_indices in block.T:
            colors = affines.a[material_indices] * colors + affines.b[material_indices]
        np.clip(colors, 0.0, 1.0, out=colors)
        achieved_srgb[start:end] = linear_to_srgb_uint8(colors)
        achieved_lab[start:end] = rgb_to_lab(achieved_srgb[start:end])
    return achieved_srgb, achieved_lab


def _predict_recipe_batch(
    *,
    recipes: np.ndarray,
    materials: list[MaterialParams],
    layer_height_mm: float,
    substrate: str,
    recipe_dtype_name: str,
    execution_rows: int | None = None,
) -> CandidatePredictionBatch:
    recipe_dtype = np.dtype(recipe_dtype_name)
    recipe_arr = np.asarray(recipes, dtype=recipe_dtype)
    achieved_srgb, achieved_lab = _predict_candidate_srgb_lab(
        recipes=recipe_arr,
        materials=materials,
        layer_height_mm=float(layer_height_mm),
        substrate=substrate,
        execution_rows=execution_rows,
    )
    return CandidatePredictionBatch(
        recipes=recipe_arr,
        achieved_srgb=achieved_srgb,
        achieved_lab=achieved_lab,
    )


def _predict_recipe_space_batch(
    *,
    material_count: int,
    layer_count: int,
    start: int,
    count: int,
    materials: list[MaterialParams],
    layer_height_mm: float,
    substrate: str,
    recipe_dtype_name: str,
) -> CandidatePredictionBatch:
    recipe_dtype = np.dtype(recipe_dtype_name)
    recipes = _recipe_space_chunk(
        material_count,
        layer_count,
        start=int(start),
        count=int(count),
        dtype=recipe_dtype,
    )
    achieved_srgb, achieved_lab = _predict_candidate_srgb_lab(
        recipes=recipes,
        materials=materials,
        layer_height_mm=float(layer_height_mm),
        substrate=substrate,
    )
    return CandidatePredictionBatch(
        recipes=recipes,
        achieved_srgb=achieved_srgb,
        achieved_lab=achieved_lab,
    )


def _predict_low_discrepancy_recipe_batch(
    *,
    material_count: int,
    layer_count: int,
    count: int,
    seed: int,
    materials: list[MaterialParams],
    layer_height_mm: float,
    substrate: str,
    recipe_dtype_name: str,
    execution_rows: int | None = None,
) -> CandidatePredictionBatch:
    recipe_dtype = np.dtype(recipe_dtype_name)
    recipes = _low_discrepancy_recipes(
        material_count=int(material_count),
        layer_count=int(layer_count),
        count=int(count),
        seed=int(seed),
        block_rows=execution_rows,
    ).astype(recipe_dtype, copy=False)
    achieved_srgb, achieved_lab = _predict_candidate_srgb_lab(
        recipes=recipes,
        materials=materials,
        layer_height_mm=float(layer_height_mm),
        substrate=substrate,
        execution_rows=execution_rows,
    )
    return CandidatePredictionBatch(
        recipes=recipes,
        achieved_srgb=achieved_srgb,
        achieved_lab=achieved_lab,
    )


def _anchor_candidate_recipes(
    *,
    material_count: int,
    layer_count: int,
    budget: int,
    recipe_dtype: np.dtype,
) -> np.ndarray:
    pinned = _uniform_recipes(int(material_count), int(layer_count))[: int(budget)]
    ramps = _pair_ramp_recipes(
        material_count=int(material_count),
        layer_count=int(layer_count),
        limit=max(0, int(budget) - pinned.shape[0]),
    )
    anchors = _unique_rows_preserve_order(np.vstack([pinned, ramps]))[: int(budget)]
    return anchors.astype(recipe_dtype, copy=False)


def _chunk_counts(total_count: int, chunk_size: int) -> list[int]:
    remaining = int(total_count)
    counts: list[int] = []
    while remaining > 0:
        count = min(int(chunk_size), remaining)
        counts.append(count)
        remaining -= count
    return counts


def _lab_cell_keys(lab: np.ndarray, grid_resolution: int) -> np.ndarray:
    grid = max(1, int(grid_resolution))
    lab_arr = np.asarray(lab, dtype=np.float64)
    l_idx = np.clip(np.floor(lab_arr[:, 0] / 100.0 * grid), 0, grid - 1)
    a_idx = np.clip(np.floor((lab_arr[:, 1] + 128.0) / 255.0 * grid), 0, grid - 1)
    b_idx = np.clip(np.floor((lab_arr[:, 2] + 128.0) / 255.0 * grid), 0, grid - 1)
    return (
        l_idx.astype(np.int64) * grid * grid
        + a_idx.astype(np.int64) * grid
        + b_idx.astype(np.int64)
    )


def select_candidate_recipes(
    *,
    materials: list[MaterialParams],
    layer_count: int,
    layer_height_mm: float,
    substrate: str,
    candidate_budget: int,
    candidate_pool_multiplier: int = 1,
    batch_recipe_count: int = 524_288,
    execution_rows: int | None = None,
    seed: int = 0,
    lab_grid_resolution: int = 64,
    layer_dp_min_layer_count: int = 11,
    layer_dp_state_cell_lab: float = _LAYER_DP_DEFAULT_CELL,
    worker_count: int = 1,
) -> CandidateUniverseSelection:
    """Select one layer's bounded recipes exactly like the backend runtime.

    ``materials`` must already be in the enumeration (optical) order used by
    ``canonical_palette_order``; callers are responsible for that ordering.
    ``worker_count`` only controls chunk concurrency; consumption order and
    every output array stay identical for any worker count. The browser passes
    ``1`` so Pyodide never starts a thread pool.

    ``materials`` 必须已按 ``canonical_palette_order`` 的枚举顺序排列；
    ``worker_count`` 只控制分块并发，消费顺序与所有输出数组在任何 worker 数下
    都保持一致。浏览器传入 ``1``，使 Pyodide 不启动线程池。
    """
    material_count = len(materials)
    if material_count <= 0:
        raise ValueError("materials must not be empty")
    requested_budget = int(candidate_budget)
    total_count = _safe_total_count(
        material_count=material_count,
        layer_count=int(layer_count),
        limit=requested_budget + 1,
    )
    budget = min(requested_budget, total_count)
    workers = max(1, int(worker_count))
    chunk_size = max(1, int(batch_recipe_count))
    execution_block = None if execution_rows is None else max(1, int(execution_rows))
    recipe_dtype = recipe_dtype_for_material_count(material_count)

    if total_count <= budget:
        exact_count = int(total_count)
        exact_recipes = np.empty((exact_count, int(layer_count)), dtype=recipe_dtype)
        achieved_srgb = np.empty((exact_count, 3), dtype=np.uint8)
        achieved_lab = np.empty((exact_count, 3), dtype=np.float32)
        pinned_mask = np.zeros(exact_count, dtype=bool)
        counts = _chunk_counts(exact_count, execution_block or chunk_size)
        starts: list[int] = []
        offset = 0
        for count in counts:
            starts.append(offset)
            offset += int(count)

        def _compute_exact(count_index: int) -> CandidatePredictionBatch:
            return _predict_recipe_space_batch(
                material_count=material_count,
                layer_count=int(layer_count),
                start=starts[count_index],
                count=counts[count_index],
                materials=materials,
                layer_height_mm=float(layer_height_mm),
                substrate=substrate,
                recipe_dtype_name=recipe_dtype.name,
            )

        if counts:
            for count_index, batch in _ordered_batches(_compute_exact, len(counts), workers):
                start = starts[count_index]
                end = start + batch.recipes.shape[0]
                dest = slice(start, end)
                exact_recipes[dest] = batch.recipes
                achieved_srgb[dest] = batch.achieved_srgb
                achieved_lab[dest] = batch.achieved_lab
                pinned_mask[dest] = np.all(
                    batch.recipes == batch.recipes[:, :1],
                    axis=1,
                )

        return CandidateUniverseSelection(
            recipes=exact_recipes,
            achieved_srgb=achieved_srgb,
            achieved_lab=achieved_lab,
            pinned_mask=pinned_mask,
            worker_count=workers,
        )

    selected = np.empty((budget, int(layer_count)), dtype=recipe_dtype)
    selected_srgb = np.empty((budget, 3), dtype=np.uint8)
    selected_lab = np.empty((budget, 3), dtype=np.float32)
    pinned_mask = np.zeros(budget, dtype=bool)
    cell_keys = np.full(budget, -1, dtype=np.int32)
    cell_counts: dict[int, int] = {}
    seen_cells: set[int] = set()
    selected_count = 0
    replace_cursor = budget - 1

    def _record_cell(index: int, key: int) -> None:
        key_int = int(key)
        cell_keys[index] = key_int
        cell_counts[key_int] = cell_counts.get(key_int, 0) + 1
        seen_cells.add(key_int)

    def _replaceable_index() -> int | None:
        nonlocal replace_cursor
        for _ in range(budget):
            idx = replace_cursor
            replace_cursor = (replace_cursor - 1) % budget
            if pinned_mask[idx]:
                continue
            old_key = int(cell_keys[idx])
            if cell_counts.get(old_key, 0) > 1:
                return idx
        for _ in range(budget):
            idx = replace_cursor
            replace_cursor = (replace_cursor - 1) % budget
            if not pinned_mask[idx]:
                return idx
        return None

    def _consume_batch(batch: CandidatePredictionBatch, *, pinned: bool) -> None:
        nonlocal selected_count
        if batch.recipes.shape[0] == 0:
            return
        keys = _lab_cell_keys(
            batch.achieved_lab, int(lab_grid_resolution)
        ).astype(np.int32, copy=False)
        offset = 0
        if selected_count < budget:
            take = min(budget - selected_count, batch.recipes.shape[0])
            dest = slice(selected_count, selected_count + take)
            selected[dest] = batch.recipes[:take]
            selected_srgb[dest] = batch.achieved_srgb[:take]
            selected_lab[dest] = batch.achieved_lab[:take]
            pinned_mask[dest] = bool(pinned)
            for local_index, key in enumerate(keys[:take]):
                _record_cell(selected_count + local_index, int(key))
            selected_count += take
            offset = take

        if selected_count < budget:
            return
        for local_index in range(offset, batch.recipes.shape[0]):
            key = int(keys[local_index])
            if key in seen_cells:
                continue
            idx = _replaceable_index()
            if idx is None:
                return
            old_key = int(cell_keys[idx])
            cell_counts[old_key] = max(0, cell_counts.get(old_key, 0) - 1)
            if cell_counts[old_key] == 0:
                seen_cells.discard(old_key)
            selected[idx] = batch.recipes[local_index]
            selected_srgb[idx] = batch.achieved_srgb[local_index]
            selected_lab[idx] = batch.achieved_lab[local_index]
            pinned_mask[idx] = False
            _record_cell(idx, key)

    anchors = _anchor_candidate_recipes(
        material_count=material_count,
        layer_count=int(layer_count),
        budget=budget,
        recipe_dtype=recipe_dtype,
    )
    if anchors.shape[0] > 0:
        _consume_batch(
            _predict_recipe_batch(
                recipes=anchors,
                materials=materials,
                layer_height_mm=float(layer_height_mm),
                substrate=substrate,
                recipe_dtype_name=recipe_dtype.name,
                execution_rows=execution_block,
            ),
            pinned=True,
        )

    build_info: dict[str, Any] | None = None
    use_layer_dp = (
        int(layer_dp_min_layer_count) > 0
        and int(layer_count) >= int(layer_dp_min_layer_count)
    )
    if use_layer_dp:
        dp_started = time.perf_counter()
        dp_result = generate_layer_dp_recipes_cached(
            materials,
            int(layer_count),
            float(layer_height_mm),
            substrate,
            state_cell_lab=float(layer_dp_state_cell_lab),
            max_states=max(material_count, budget - selected_count),
            recipe_dtype=recipe_dtype,
        )
        dp_srgb = linear_to_srgb_uint8(dp_result.linear_rgb)
        _consume_batch(
            CandidatePredictionBatch(
                recipes=dp_result.recipes,
                achieved_srgb=dp_srgb,
                achieved_lab=rgb_to_lab(dp_srgb).astype(np.float32, copy=False),
            ),
            pinned=False,
        )
        build_info = {
            **dp_result.metadata(),
            "elapsed_seconds": time.perf_counter() - dp_started,
        }

    total_stream_count = max(0, budget - selected_count)
    multiplier = max(1, int(candidate_pool_multiplier))
    if multiplier > 1 and not use_layer_dp:
        total_stream_count += budget * (multiplier - 1)

    counts = _chunk_counts(total_stream_count, chunk_size)
    if counts:
        def _compute_sample(chunk_index: int) -> CandidatePredictionBatch:
            return _predict_low_discrepancy_recipe_batch(
                material_count=material_count,
                layer_count=int(layer_count),
                count=counts[chunk_index],
                seed=int(seed) + chunk_index,
                materials=materials,
                layer_height_mm=float(layer_height_mm),
                substrate=substrate,
                recipe_dtype_name=recipe_dtype.name,
                execution_rows=execution_block,
            )

        for _chunk_index, batch in _ordered_batches(_compute_sample, len(counts), workers):
            _consume_batch(batch, pinned=False)

    return CandidateUniverseSelection(
        recipes=selected[:selected_count],
        achieved_srgb=selected_srgb[:selected_count],
        achieved_lab=selected_lab[:selected_count],
        pinned_mask=pinned_mask[:selected_count],
        worker_count=workers,
        build_info=build_info,
    )


def _ordered_batches(
    compute: Callable[[int], CandidatePredictionBatch],
    count: int,
    workers: int,
) -> Any:
    """Yield chunks in submission order, optionally with backend threads."""
    if count <= 0:
        return
    if workers <= 1:
        for index in range(count):
            yield index, compute(index)
        return

    max_workers = min(int(workers), int(count))
    pending: deque[tuple[int, Future[CandidatePredictionBatch]]] = deque()
    next_index = 0
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        while next_index < count and len(pending) < max_workers:
            pending.append((next_index, executor.submit(compute, next_index)))
            next_index += 1
        while pending:
            index, future = pending.popleft()
            yield index, future.result()
            if next_index < count:
                pending.append((next_index, executor.submit(compute, next_index)))
                next_index += 1


class DynamicCatalogBuildError(ValueError):
    """A dynamic catalog layer failed while padding or simulating recipes."""

    def __init__(
        self,
        message: str,
        *,
        layer_count: int,
        phase: str,
        cause: BaseException | None = None,
    ) -> None:
        super().__init__(message)
        self.layer_count = int(layer_count)
        self.phase = str(phase)
        self.__cause__ = cause


@dataclass(frozen=True)
class DynamicCatalogRows:
    """Full-stack RGB-deduplicated dynamic catalog rows."""

    score_srgb: np.ndarray
    score_lab: np.ndarray
    print_recipes: np.ndarray
    minimum_actual_layer_counts: np.ndarray
    max_layer_reachable: np.ndarray
    source_indices: np.ndarray
    candidate_count_before_dedup: int
    layer_counts: tuple[int, ...]
    layers: tuple[dict[str, Any], ...] = ()


def build_dynamic_catalog_rows(
    *,
    materials: list[MaterialParams],
    backing_index: int,
    layer_height_mm: float,
    substrate: str,
    min_layer_count: int,
    max_layer_count: int,
    candidate_recipes_for_layer: Callable[[int], np.ndarray],
    block_rows: int = 65_536,
) -> DynamicCatalogRows:
    """Build the padded, RGB-deduplicated dynamic catalog rows.

    ``materials`` is the identity-safe dynamic order, ``backing_index`` is an
    index into it, and ``candidate_recipes_for_layer`` returns that layer's
    runtime recipes in enumeration (optical) order. The returned recipes use
    the same dynamic-order columns as the backend catalog.
    """
    if not materials:
        raise ValueError("materials must not be empty")
    minimum = int(min_layer_count)
    maximum = int(max_layer_count)
    if minimum < 5 or maximum > 30 or minimum > maximum:
        raise ValueError("dynamic layer range must satisfy 5 <= min <= max <= 30")
    backing = int(backing_index)
    if not 0 <= backing < len(materials):
        raise ValueError("backing_index is outside the palette")
    block = max(1, int(block_rows))

    canonical_to_user = np.asarray(
        canonical_palette_order(materials),
        dtype=np.int32,
    )
    if canonical_to_user.shape != (len(materials),):
        raise ValueError("canonical palette mapping has an invalid shape")
    substrate_linear = _substrate_linear(substrate)
    layer_counts = tuple(range(minimum, maximum + 1))
    retained_recipes: list[np.ndarray] = []
    retained_srgb: list[np.ndarray] = []
    retained_counts: list[np.ndarray] = []
    retained_sources: list[np.ndarray] = []
    layer_timings: list[dict[str, Any]] = []
    # RGB8 has a fixed domain. Retain first encounters in ascending layer
    # order, with a separate bit of evidence for the fixed-maximum baseline.
    seen_colors = np.zeros(1 << 24, dtype=np.bool_)
    reaches_maximum = np.zeros_like(seen_colors)
    recipe_dtype = np.min_scalar_type(len(materials) - 1)
    before_count = 0

    for layer_count in layer_counts:
        canonical_recipes = np.asarray(
            candidate_recipes_for_layer(int(layer_count))
        )
        if canonical_recipes.ndim != 2 or canonical_recipes.shape[0] == 0:
            raise DynamicCatalogBuildError(
                "runtime contains no candidate recipes",
                layer_count=layer_count,
                phase="candidate_recipes",
            )
        if canonical_recipes.shape[1] != layer_count:
            raise DynamicCatalogBuildError(
                f"recipe width {canonical_recipes.shape[1]} does not match layer count",
                layer_count=layer_count,
                phase="candidate_recipes",
            )
        if (
            not np.issubdtype(canonical_recipes.dtype, np.integer)
            or int(canonical_recipes.min()) < 0
            or int(canonical_recipes.max()) >= len(materials)
        ):
            raise DynamicCatalogBuildError(
                "runtime recipe values are outside the palette",
                layer_count=layer_count,
                phase="candidate_recipes",
            )

        layer_started = time.perf_counter()
        padding_count = maximum - layer_count
        new_row_count = 0
        for start in range(0, len(canonical_recipes), block):
            recipes = canonical_recipes[start : start + block]
            printed = np.empty((len(recipes), maximum), dtype=recipe_dtype)
            printed[:, :padding_count] = backing
            printed[:, padding_count:] = canonical_to_user[recipes]
            try:
                simulated = forward_batch_model(
                    printed,
                    materials,
                    layer_height_mm,
                    substrate_linear,
                )
                if simulated.shape != (len(printed), 3):
                    raise ValueError(f"simulation returned shape {simulated.shape}")
                if not np.all(np.isfinite(simulated)):
                    raise ValueError("simulation returned non-finite colors")
                srgb = linear_to_srgb_uint8(simulated)
                if srgb.shape != (len(printed), 3):
                    raise ValueError(f"simulation returned shape {srgb.shape}")
            except Exception as exc:
                raise DynamicCatalogBuildError(
                    str(exc),
                    layer_count=layer_count,
                    phase="full_stack_simulation",
                    cause=exc,
                ) from exc
            packed = pack_srgb(srgb)
            if layer_count == maximum:
                reaches_maximum[packed] = True
            _, first_positions = np.unique(packed, return_index=True)
            new_positions = np.sort(first_positions[~seen_colors[packed[first_positions]]])
            if len(new_positions):
                seen_colors[packed[new_positions]] = True
                retained_recipes.append(printed[new_positions])
                retained_srgb.append(srgb[new_positions])
                retained_counts.append(np.full(len(new_positions), layer_count, dtype=np.int16))
                retained_sources.append(before_count + new_positions.astype(np.int64))
                new_row_count += int(len(new_positions))
            before_count += len(printed)
        layer_timings.append(
            {
                "layer_count": int(layer_count),
                "rows": int(len(canonical_recipes)),
                "new_rows": int(new_row_count),
                "retained_rows": int(sum(len(rows) for rows in retained_srgb)),
                "seconds": time.perf_counter() - layer_started,
            }
        )

    if not retained_srgb:
        raise DynamicCatalogBuildError(
            "runtime contains no candidate colours",
            layer_count=layer_counts[-1],
            phase="candidate_recipes",
        )
    scored_srgb = np.concatenate(retained_srgb, axis=0)
    score_lab = np.empty(scored_srgb.shape, dtype=np.float64)
    for start in range(0, len(scored_srgb), block):
        stop = min(start + block, len(scored_srgb))
        score_lab[start:stop] = rgb_to_lab(scored_srgb[start:stop])
    return DynamicCatalogRows(
        score_srgb=scored_srgb,
        score_lab=score_lab,
        print_recipes=np.concatenate(retained_recipes, axis=0),
        minimum_actual_layer_counts=np.concatenate(retained_counts),
        max_layer_reachable=reaches_maximum[pack_srgb(scored_srgb)],
        source_indices=np.concatenate(retained_sources),
        candidate_count_before_dedup=before_count,
        layer_counts=layer_counts,
        layers=tuple(layer_timings),
    )
