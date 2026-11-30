"""Parity tests for the shared pure candidate universe.

The hashes below were captured from the backend candidate runtime and dynamic
catalog builder before the shared extraction. They pin the exact recipe order,
forward-model colours, Lab values, pin masks, RGB deduplication and source
indices for exact (4x10) and sampled (6x8, 8x7) production budgets.
"""

from __future__ import annotations

import hashlib

import numpy as np
import pytest

from core.material_candidate_cache import (
    MaterialCandidateCacheConfig,
    build_material_candidate_runtime,
)
from core.material_dynamic_catalog_cache import dynamic_material_canonical_order
from core.material_dynamic_solver import (
    DynamicMaterialSolveConfig,
    _build_dynamic_candidate_catalog_from_runtimes,
)
from core.material_color_solver import MaterialParams

BUDGET = 1_048_576
FROZEN = {
    "4x10": {
        "runtime": {
            "recipes": "8d8c242269d0b8e60a073523dcb4e9a155785a25fa77007eabaf2a9df1ad69bc",
            "srgb": "4d49033c8b60c6ed100aa4e16262236546976690b1f201f25336320c43940189",
            "lab": "760d3cd09306e4daff631ddd2ee479a13b1587c69226952f1741ece2d46be370",
            "pinned": "18d8727a8b5c847d0cab3258e631fb1dc4b41cbdcdc881a6757a404e1ad76f23",
        },
        "catalog": {
            "srgb": "4554d77d5c202a82de63df3f950ac45ddaece7a9b95581cf8488b4f95ac64b5f",
            "lab": "3808f191b7e8f47bd55fa201f2dfdeb4cfcb1d168698878c2f218e58396d7fe1",
            "recipes": "82c63a8b9d4943b34b5afe3ee44f1bf824d4d90afc02e45834fab6e4a82afe6b",
            "counts": "2ea39f54f76bfb5c60f9dc19afcc5850461b8c5f02409da6820115a5f55b8591",
            "reachable": "b7fa17def4cfdab9b24072bc166e728877fbe0f1028dab506f86bb1b8497a780",
            "sources": "7dab3c14c6cf9a4be53c6b92ab2c88400a173e3a28919a559a12ee3a690c8d6f",
            "rows": 40392,
            "before": 1048576,
        },
    },
    "6x8": {
        "runtime": {
            "recipes": "0954c4d1750eb3226a19279142a6c7984783b68ef4d9ff95cfbe52fc067cd213",
            "srgb": "2cca3973269c8d22ed4b9f04d677f36f7b27a1ecc49fc45d39044909ffbe7b50",
            "lab": "188a86fd29a3b0859fae208dfe4f512587c19f44f0559457cd15ca4f164504e7",
            "pinned": "4519648897857a6ac4f9c27d1db39865d9a8e70ff72abf3f27d3e1a0f0af82b6",
        },
        "catalog": {
            "srgb": "a10b6501517b29241178827d639b09575beef90de1bf7d2eaf8606a39560eb30",
            "lab": "2e815e1d44fd25caa0759aff027bba19ac9a13b40482de6fad67108a8694bc67",
            "recipes": "7f2f03ff5cf3ade0d2b746b5d939389475416201a375f91fe7c311453ec08b3b",
            "counts": "55b16d63484843b85281e3921744675cb079d5516c6ced8d31ed673b1852763e",
            "reachable": "7bd1461c4916860955b0b9d6822eae102a62617eece08fa855ffd55f413c1afa",
            "sources": "3398b256114d25b83bbf78661541a7421bd8ab43b02900b43d6f64ddb7deb5fe",
            "rows": 195865,
            "before": 1048576,
        },
    },
    "8x7": {
        "runtime": {
            "recipes": "ebfba0469e08306fbfdfcf40c704ea554f9043c56b42e7eb094d4adb87e95585",
            "srgb": "79b45be40e3f9c1fdf148b38066efba7fa26829b2f151f4d4116db5c94e4a74f",
            "lab": "e5cf404161a2b3232c45b1690ac6fefac322fa9640ce8cb0b34b3b9d3aaf5138",
            "pinned": "556fff81aa8f532c53fc1ee4d109da450c48917e0688f00327ef81dbdbf4b007",
        },
        "catalog": {
            "srgb": "988d2a2e204864b06751f5bec6d845e4557cf77d1a3da61e59a45292a2a7204f",
            "lab": "8f18330c619523dcc33b4d14eeefff04004d9a1a00a9ff86c8aa20edc60ea83e",
            "recipes": "f3e5edfc8b3f4dec0d6b67a1c798bebe9bb993613442a8484f77f5f590302e78",
            "counts": "a2293b7ec4a00d9196a6de65fab8acdc2e5e3b0a9a5824940c6aa0d69e9aaca6",
            "reachable": "e08f85b07413ff14882ffc1138dbe71607b8c7cda37ff67cbf3c0b5b3ac58c78",
            "sources": "ce9ba1b4c42cacffbdc240b3bd1627d1c36e99d34fccdd818aedcf9700cdd143",
            "rows": 196799,
            "before": 1048576,
        },
    },
}


def _material(index: int) -> MaterialParams:
    return MaterialParams(
        name=f"Mat{index}",
        directory_name=f"mat{index}",
        E=np.asarray([
            0.05 + 0.9 * ((index * 37) % 255) / 255.0,
            0.05 + 0.9 * ((index * 67) % 255) / 255.0,
            0.05 + 0.9 * ((index * 97) % 255) / 255.0,
        ], dtype=np.float64),
        k=np.asarray([
            0.5 + ((index * 11) % 30) / 5.0,
            0.5 + ((index * 13) % 30) / 5.0,
            0.5 + ((index * 17) % 30) / 5.0,
        ], dtype=np.float64),
        C0_white=np.ones(3, dtype=np.float64),
        estimated_rgb=np.asarray([128, 128, 128], dtype=np.uint8),
    )


def _digest(value: np.ndarray) -> str:
    return hashlib.sha256(np.ascontiguousarray(value).tobytes()).hexdigest()


@pytest.mark.parametrize(
    ("material_count", "layer_count", "key"),
    [(4, 10, "4x10"), (6, 8, "6x8"), (8, 7, "8x7")],
)
def test_shared_candidate_path_matches_pre_refactor_bytes(
    material_count: int,
    layer_count: int,
    key: str,
) -> None:
    materials = [_material(index) for index in range(material_count)]
    config = MaterialCandidateCacheConfig.persisted_for_budget(BUDGET)
    runtime = build_material_candidate_runtime(
        materials=materials,
        layer_count=layer_count,
        layer_height_mm=0.08,
        config=config,
    )

    frozen = FROZEN[key]
    assert _digest(runtime.candidate_recipes) == frozen["runtime"]["recipes"]
    assert _digest(runtime.achieved_srgb) == frozen["runtime"]["srgb"]
    assert _digest(runtime.achieved_lab) == frozen["runtime"]["lab"]
    assert _digest(runtime.pinned_mask) == frozen["runtime"]["pinned"]
    assert runtime.valid_cell_count == BUDGET

    canonical = [
        materials[index]
        for index in dynamic_material_canonical_order(materials)
    ]

    def loader(loader_materials, requested_layers, height, substrate):
        return build_material_candidate_runtime(
            materials=loader_materials,
            layer_count=requested_layers,
            layer_height_mm=height,
            substrate=substrate,
            config=config,
        ), 64

    catalog, before_count, layer_counts = _build_dynamic_candidate_catalog_from_runtimes(
        canonical,
        0,
        0.08,
        "white",
        DynamicMaterialSolveConfig(layer_count, layer_count, 0.0),
        loader,
    )

    assert layer_counts == (layer_count,)
    assert _digest(catalog.score_srgb) == frozen["catalog"]["srgb"]
    assert _digest(catalog.score_lab) == frozen["catalog"]["lab"]
    assert _digest(catalog.print_recipes) == frozen["catalog"]["recipes"]
    assert _digest(catalog.minimum_actual_layer_counts) == frozen["catalog"]["counts"]
    assert _digest(catalog.max_layer_reachable) == frozen["catalog"]["reachable"]
    assert _digest(catalog.source_indices) == frozen["catalog"]["sources"]
    assert catalog.score_srgb.shape[0] == frozen["catalog"]["rows"]
    assert before_count == frozen["catalog"]["before"]
