import { describe, expect, it } from "vitest";

import { REPO_ROOT, runPythonBridgeTest } from "./pythonBridge";

interface CatalogParity {
  rows: number;
  rowsBeforeDedup: number;
  dynamicOrderMatch: boolean;
  enumToDynamicMatch: boolean;
  backingIndexMatch: boolean;
  srgbMatch: boolean;
  labMatch: boolean;
  recipesMatch: boolean;
  minCountsMatch: boolean;
  reachableMatch: boolean;
  candidateBudget: number;
  materialPalette: string[];
  layerDpAlgorithm: string | null;
}

const MATERIAL_FIXTURE = `${REPO_ROOT}/tests/fixtures/dynamic_material_materials`;

function pythonCatalogCase(
  fixturePath: string | null,
  materialCount: number,
  layerCount: number,
): string {
  return `
import json, shutil, tempfile, zipfile
from pathlib import Path
import numpy as np

from core.material_candidate_cache import (
    MaterialCandidateCacheConfig,
    build_material_candidate_runtime,
)
from core.material_color_solver import MaterialParams
from core.material_dynamic_catalog_cache import dynamic_material_canonical_order
from core.material_palette_order import canonical_palette_order
from core.material_dynamic_solver import (
    DynamicMaterialSolveConfig,
    _build_dynamic_candidate_catalog_from_runtimes,
)
from local_catalog import build_catalog

MATERIAL_FIXTURE = ${fixturePath === null ? "None" : JSON.stringify(fixturePath)}
MATERIAL_COUNT = ${materialCount}
LAYER_COUNT = ${layerCount}
BUDGET = 1_048_576


def synthetic_material(index):
    return {
        "directory_name": f"mat{index}",
        "name": f"Mat{index}",
        "E": [
            0.05 + 0.9 * ((index * 37) % 255) / 255.0,
            0.05 + 0.9 * ((index * 67) % 255) / 255.0,
            0.05 + 0.9 * ((index * 97) % 255) / 255.0,
        ],
        "k": [
            0.5 + ((index * 11) % 30) / 5.0,
            0.5 + ((index * 13) % 30) / 5.0,
            0.5 + ((index * 17) % 30) / 5.0,
        ],
    }


def write_archive(root, material):
    directory = root / material["directory_name"]
    directory.mkdir(parents=True)
    stage_a = {
        "parameters": {
            "channels": [{"E": material["E"], "k": material["k"]}],
            "substrates": [
                {"substrate_id": "white", "C0": [1.0, 1.0, 1.0]}
            ],
        }
    }
    (directory / "stage_A_parameters.json").write_text(json.dumps(stage_a))
    (directory / "material.json").write_text(json.dumps({
        "schema_version": "1.1",
        "material_name": material["name"],
        "stage_a_params_file": "stage_A_parameters.json",
        "material_summary": {"estimated_rgb": [128, 128, 128]},
    }))


def load_material(material):
    return MaterialParams(
        name=material["name"],
        directory_name=material["directory_name"],
        E=np.asarray(material["E"], dtype=np.float64),
        k=np.asarray(material["k"], dtype=np.float64),
        C0_white=np.ones(3, dtype=np.float64),
        estimated_rgb=np.asarray([128, 128, 128], dtype=np.uint8),
    )


tmp = Path(tempfile.mkdtemp(prefix="lumina-local-catalog-"))
try:
    if MATERIAL_FIXTURE:
        source = Path(MATERIAL_FIXTURE)
        names = sorted(
            path.parent.relative_to(source).as_posix()
            for path in source.rglob("material.json")
        )
        materials = []
        for name in names:
            directory = source / name
            archive = json.loads((directory / "material.json").read_text())
            stage_a = json.loads((directory / "stage_A_parameters.json").read_text())
            channel = stage_a["parameters"]["channels"][0]
            materials.append({
                "directory_name": name,
                "name": archive["material_name"],
                "E": channel["E"],
                "k": channel["k"],
            })
    else:
        names = [f"mat{index}" for index in range(MATERIAL_COUNT)]
        materials = [synthetic_material(index) for index in range(MATERIAL_COUNT)]
    selected = list(names)
    zip_path = tmp / "materials.zip"
    with zipfile.ZipFile(zip_path, "w") as archive:
        for material in materials:
            write_archive(tmp / "src", material)
            directory = tmp / "src" / material["directory_name"]
            for filename in ("material.json", "stage_A_parameters.json"):
                archive.write(
                    directory / filename,
                    f"materials/{material['directory_name']}/{filename}",
                )

    params = [load_material(material) for material in materials]
    order = dynamic_material_canonical_order(params)
    canonical = [params[index] for index in order]
    config = MaterialCandidateCacheConfig.persisted_for_budget(BUDGET)

    def loader(loader_materials, requested_layers, height, substrate):
        return build_material_candidate_runtime(
            materials=loader_materials,
            layer_count=requested_layers,
            layer_height_mm=height,
            substrate=substrate,
            config=config,
        ), 64

    backend, before_count, _layer_counts = _build_dynamic_candidate_catalog_from_runtimes(
        canonical,
        0,
        0.08,
        "white",
        DynamicMaterialSolveConfig(LAYER_COUNT, LAYER_COUNT, 0.0),
        loader,
    )

    meta = json.loads(build_catalog(
        str(zip_path),
        json.dumps({
            "selected_material_directories": selected,
            "min_layers": LAYER_COUNT,
            "max_layers": LAYER_COUNT,
            "layer_height_mm": 0.08,
            "substrate": "white",
            "backing_index": 0,
            "saved_descriptor_hash": "",
        }),
        str(tmp / "out"),
    ))
    paths = meta["paths"]
    rows = int(meta["rows"])
    width = int(meta["recipes_width"])
    srgb = np.fromfile(paths["srgb"], dtype=np.uint8).reshape(rows, 3)
    lab = np.fromfile(paths["lab"], dtype="<f8").reshape(rows, 3)
    recipes = np.fromfile(paths["recipes"], dtype="<i4").reshape(rows, width)
    min_counts = np.fromfile(paths["min_counts"], dtype="<i2")
    reachable = np.fromfile(paths["reachable"], dtype=np.uint8)

    optical_order = canonical_palette_order(params)
    position = {source: pos for pos, source in enumerate(order)}
    expected_enum = [position[source] for source in optical_order]

    print(json.dumps({
        "rows": rows,
        "rowsBeforeDedup": int(meta["rows_before_dedup"]),
        "dynamicOrderMatch": meta["dynamic_order"] == [int(value) for value in order],
        "enumToDynamicMatch": meta["enum_to_dynamic"] == expected_enum,
        "backingIndexMatch": int(meta["backing_index_user"]) == 0,
        "srgbMatch": bool(np.array_equal(srgb, backend.score_srgb)),
        "labMatch": bool(np.array_equal(lab, backend.score_lab)),
        "recipesMatch": bool(np.array_equal(recipes, backend.print_recipes)),
        "minCountsMatch": bool(
            np.array_equal(min_counts, backend.minimum_actual_layer_counts)
        ),
        "reachableMatch": bool(
            np.array_equal(reachable, backend.max_layer_reachable.astype(np.uint8))
        ),
        "candidateBudget": int(meta["candidate_budget"]),
        "materialPalette": [
            item["directory_name"] for item in meta["material_palette"]
        ],
        "layerDpAlgorithm": (
            (meta.get("candidate_builds") or [{}])[0]
            .get("layer_dp") or {}
        ).get("algorithm"),
    }))
finally:
    shutil.rmtree(tmp, ignore_errors=True)
`;
}

describe("browser local catalog parity", () => {
  it("matches the backend dynamic catalog for the four-material fixture", () => {
    const parity = runPythonBridgeTest(
      pythonCatalogCase(MATERIAL_FIXTURE, 4, 5),
    ) as CatalogParity;

    expect(parity.rows).toBeGreaterThan(0);
    expect(parity.rowsBeforeDedup).toBe(4 ** 5);
    expect(parity.dynamicOrderMatch).toBe(true);
    expect(parity.enumToDynamicMatch).toBe(true);
    expect(parity.backingIndexMatch).toBe(true);
    expect(parity.srgbMatch).toBe(true);
    expect(parity.labMatch).toBe(true);
    expect(parity.recipesMatch).toBe(true);
    expect(parity.minCountsMatch).toBe(true);
    expect(parity.reachableMatch).toBe(true);
    expect(parity.candidateBudget).toBe(1_048_576);
    expect(parity.materialPalette).toHaveLength(4);
  });

  it("matches the backend layer-DP catalog for the four-material 11-layer fixture", () => {
    const parity = runPythonBridgeTest(
      pythonCatalogCase(MATERIAL_FIXTURE, 4, 11),
    ) as CatalogParity;

    expect(parity.rows).toBeGreaterThan(0);
    expect(parity.rowsBeforeDedup).toBe(1_048_576);
    expect(parity.dynamicOrderMatch).toBe(true);
    expect(parity.enumToDynamicMatch).toBe(true);
    expect(parity.backingIndexMatch).toBe(true);
    expect(parity.srgbMatch).toBe(true);
    expect(parity.labMatch).toBe(true);
    expect(parity.recipesMatch).toBe(true);
    expect(parity.minCountsMatch).toBe(true);
    expect(parity.reachableMatch).toBe(true);
    expect(parity.candidateBudget).toBe(1_048_576);
    expect(parity.materialPalette).toHaveLength(4);
    expect(parity.layerDpAlgorithm).toBe("layer_dp");
  }, 60_000);

  it.each([
    [6, 8],
    [8, 7],
  ])("matches the backend sampled catalog for %ix%i", (materials, layers) => {
    const parity = runPythonBridgeTest(
      pythonCatalogCase(null, materials, layers),
    ) as CatalogParity;

    expect(parity.rows).toBeGreaterThan(0);
    expect(parity.rowsBeforeDedup).toBe(1_048_576);
    expect(parity.dynamicOrderMatch).toBe(true);
    expect(parity.enumToDynamicMatch).toBe(true);
    expect(parity.backingIndexMatch).toBe(true);
    expect(parity.srgbMatch).toBe(true);
    expect(parity.labMatch).toBe(true);
    expect(parity.recipesMatch).toBe(true);
    expect(parity.minCountsMatch).toBe(true);
    expect(parity.reachableMatch).toBe(true);
    expect(parity.candidateBudget).toBe(1_048_576);
    expect(parity.materialPalette).toHaveLength(materials);
  }, 60_000);
});
