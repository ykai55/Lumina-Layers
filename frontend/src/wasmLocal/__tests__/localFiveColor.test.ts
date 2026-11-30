import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { REPO_ROOT, runPythonBridgeTest } from "./pythonBridge";

const EIGHT = "tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy";
const FOUR_JSON = "tests/fixtures/lut_regression/Custom/lumina_lut.json";
const FIVE_EXTENDED =
  "tests/fixtures/lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy";
const SIX =
  "tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&RYBW&红-蓝-黄-绿-白-黑&20260211.npy";

describe("local five-color engine parity", () => {
  it("matches the backend router for base colors, queries and target matches", () => {
    const parity = runPythonBridgeTest(`
import dataclasses
import json
from pathlib import Path

from api.routers import five_color as router
from core.five_color_combination import rgb_to_hex
from local_five_color import (
    LocalFiveColorError,
    local_five_color_base_colors,
    local_five_color_match,
    local_five_color_query,
)

CASES = [
    ("eight", ${JSON.stringify(EIGHT)}, 8),
    ("four-json", ${JSON.stringify(FOUR_JSON)}, 4),
    ("five-extended", ${JSON.stringify(FIVE_EXTENDED)}, 5),
]

def base_colors(engine):
    return [
        {
            "index": index,
            "rgb": [int(value) for value in rgb],
            "name": engine.get_color_names()[index],
            "hex": rgb_to_hex(rgb),
        }
        for index, rgb in enumerate(engine.get_base_colors())
    ]

results = {}
for label, relative, expected_count in CASES:
    lut_path = str(Path(relative).resolve())
    router.resolve_project_lut = lambda name, ctx=None, lut_path=lut_path: lut_path
    router._engine_cache.clear()
    engine, _display = router._load_engine(label)
    local_base = local_five_color_base_colors(lut_path, label)
    assert local_base["ok"], local_base
    base = local_base["base"]
    assert base["color_count"] == expected_count
    assert base["colors"] == base_colors(engine)
    backend_combinations = engine.get_combinations()
    assert base["combinations"] == backend_combinations

    query_results = []
    for selection in (backend_combinations or [])[:3]:
        local_query = local_five_color_query(
            lut_path,
            label,
            selection,
            local_base["handle"],
        )["response"]
        backend_query = engine.query(selection)
        assert local_query["selected_indices"] == list(backend_query.selected_indices)
        assert local_query["row_index"] == backend_query.row_index
        assert local_query["result_hex"] == rgb_to_hex(backend_query.result_rgb)
        query_results.append(local_query)

    target_index = min(123, len(engine.lut_rgb) - 1)
    target_rgb = tuple(int(value) for value in engine.lut_rgb[target_index])
    target_hex = rgb_to_hex(target_rgb)
    local_match = local_five_color_match(
        lut_path,
        label,
        target_hex,
        2,
        local_base["handle"],
    )["response"]
    backend_match = engine.match_color(target_rgb, neighborhood_radius=2)
    assert local_match["target_hex"] == target_hex
    assert local_match["found"] == backend_match.found
    assert local_match["selected_indices"] == list(backend_match.selected_indices)
    assert local_match["row_index"] == backend_match.row_index
    assert local_match["matched_hex"] == rgb_to_hex(backend_match.matched_rgb)
    assert local_match["delta_e"] == round(float(backend_match.delta_e), 6)
    assert local_match["coordinate"] == dataclasses.asdict(backend_match.coordinate)
    assert local_match["neighborhood"] == [
        [dataclasses.asdict(cell) for cell in row]
        for row in backend_match.neighborhood
    ]

    results[label] = {
        "color_count": base["color_count"],
        "combination_count": len(backend_combinations or []),
        "accepted_lengths": [int(value) for value in engine.accepted_selection_lengths()],
        "query_count": len(query_results),
        "matched_row": local_match["row_index"],
    }

print(json.dumps(results))
`);
    expect(parity).toMatchObject({
      eight: {
        color_count: 8,
        combination_count: 2738,
        accepted_lengths: [5],
        query_count: 3,
        matched_row: 123,
      },
      "four-json": {
        color_count: 4,
        accepted_lengths: [5],
        query_count: 3,
      },
      "five-extended": {
        color_count: 5,
        combination_count: 0,
        accepted_lengths: [5],
        query_count: 0,
      },
    });
  });

  it("builds a browser-local swatch from the shared geometry plan", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lumina-five-swatch-"));
    const lutPath = path.resolve(REPO_ROOT, EIGHT);
    try {
      const output = runPythonBridgeTest(`
import base64
import json
import zipfile
from pathlib import Path

from local_five_color import local_five_color_base_colors, local_five_color_swatch

lut_path = ${JSON.stringify(lutPath)}
output_dir = ${JSON.stringify(directory)}
base = local_five_color_base_colors(lut_path, "eight")
swatch = local_five_color_swatch(
    lut_path,
    "eight",
    [{"selected_indices": [0, 0, 0, 1, 3]}],
    15.0,
    2.0,
    0,
    "Single-sided",
    output_dir,
    base["handle"],
)
assert swatch["ok"], swatch
archive_path = Path(swatch["file_path"])
with zipfile.ZipFile(archive_path) as archive:
    names = archive.namelist()
    model = archive.read("3D/3dmodel.model").decode("utf-8")
preview = swatch["response"]["preview_data_url"]
print(json.dumps({
    "names": names,
    "has_basematerials": "<basematerials id=\\"1\\">" in model,
    "has_white": 'displaycolor="#FFFFFF"' in model,
    "has_cyan": 'displaycolor="#0097DA"' in model,
    "object_count": model.count("<object "),
    "preview_prefix": preview[:22] if preview else None,
    "preview_bytes": len(base64.b64decode(preview.split(",", 1)[1])),
    "recipe_count": swatch["response"]["recipe_count"],
    "archive_bytes": archive_path.stat().st_size,
}))
`) as {
        names: string[];
        has_basematerials: boolean;
        has_white: boolean;
        has_cyan: boolean;
        object_count: number;
        preview_prefix: string | null;
        preview_bytes: number;
        recipe_count: number;
        archive_bytes: number;
      };

      expect(output.names).toEqual([
        "[Content_Types].xml",
        "_rels/.rels",
        "3D/3dmodel.model",
      ]);
      expect(output.has_basematerials).toBe(true);
      expect(output.has_white).toBe(true);
      expect(output.has_cyan).toBe(true);
      expect(output.object_count).toBeGreaterThanOrEqual(4);
      expect(output.preview_prefix).toBe("data:image/png;base64,");
      expect(output.preview_bytes).toBeGreaterThan(1000);
      expect(output.recipe_count).toBe(1);
      expect(output.archive_bytes).toBeGreaterThan(1000);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("builds the router and bridge engines from the same shared loader", () => {
    const parity = runPythonBridgeTest(`
import hashlib
import json
from pathlib import Path

from api.routers import five_color as router
from core.five_color_loader import load_five_color_engine
from local_five_color import _load_runtime

CASES = [
    ("four-json", ${JSON.stringify(FOUR_JSON)}),
    ("five-extended", ${JSON.stringify(FIVE_EXTENDED)}),
    ("six", ${JSON.stringify(SIX)}),
    ("eight", ${JSON.stringify(EIGHT)}),
]

def array_hash(array):
    if array is None:
        return None
    return hashlib.sha256(array.tobytes()).hexdigest()

def engine_facts(engine):
    combinations = engine.get_combinations()
    if hasattr(combinations, "tolist"):
        combinations = combinations.tolist()
    metadata = getattr(engine, "_lut_metadata", None)
    return {
        "color_count": int(engine.color_count),
        "rgb_hash": array_hash(engine.lut_rgb),
        "stack_hash": array_hash(engine.stack_lut),
        "sources": list(engine.sources),
        "base_colors": [
            [int(value) for value in rgb] for rgb in engine.get_base_colors()
        ],
        "color_names": list(engine.get_color_names()),
        "combinations": combinations,
        "accepted_lengths": [
            int(value) for value in engine.accepted_selection_lengths()
        ],
        "metadata_mode": metadata.color_mode if metadata is not None else None,
        "metadata_palette": (
            [
                [entry.color, entry.material, entry.hex_color]
                for entry in metadata.palette
            ]
            if metadata is not None
            else None
        ),
    }

results = {}
for label, relative in CASES:
    lut_path = str(Path(relative).resolve())
    load = load_five_color_engine(lut_path)
    router.resolve_project_lut = lambda name, ctx=None, lut_path=lut_path: lut_path
    router._engine_cache.clear()
    router_engine, _display = router._load_engine(label)
    bridge_runtime = _load_runtime(lut_path, label)
    router_facts = engine_facts(router_engine)
    shared_facts = engine_facts(load.engine)
    bridge_facts = engine_facts(bridge_runtime.engine)
    results[label] = {
        "path_bytes": hashlib.sha256(Path(lut_path).read_bytes()).hexdigest(),
        "same_shared": shared_facts == router_facts,
        "same_bridge": bridge_facts == router_facts,
        "color_count": router_facts["color_count"],
    }

print(json.dumps(results))
`);
    expect(parity).toMatchObject({
      "four-json": { same_shared: true, same_bridge: true, color_count: 4 },
      "five-extended": { same_shared: true, same_bridge: true, color_count: 5 },
      six: { same_shared: true, same_bridge: true, color_count: 6 },
      eight: { same_shared: true, same_bridge: true, color_count: 8 },
    });
  });

  it("keeps the backend router swatch recipes unchanged by the local bridge", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "lumina-five-swatch-items-"));
    try {
      const result = runPythonBridgeTest(`
import json
from pathlib import Path
from unittest.mock import patch

from api.routers import five_color as router
from api.schemas.five_color import RecipeSwatchItemRequest, RecipeSwatchRequest
from local_five_color import (
    _load_runtime,
    _swatch_items,
)

lut_path = ${JSON.stringify(path.resolve(REPO_ROOT, EIGHT))}
router.resolve_project_lut = lambda name, ctx=None: lut_path
router._engine_cache.clear()
selected = [0, 0, 2, 3, 2]
backend_items = []
output_path = str(Path(${JSON.stringify(directory)}) / "backend.3mf")

def fake_generate_recipe_swatch(*, recipes, **kwargs):
    backend_items.extend(recipes)
    return (output_path, None, "ok")

class Registry:
    def register_path(self, *args, **kwargs):
        return "download-id"

    def register_bytes(self, *args, **kwargs):
        return "preview-id"

request = RecipeSwatchRequest(
    lut_name="eight",
    recipes=[RecipeSwatchItemRequest(selected_indices=selected, result_hex="#000000")],
)
with patch("core.recipe_swatch.generate_recipe_swatch", side_effect=fake_generate_recipe_swatch):
    response = router.generate_swatch(request, Registry(), None)

runtime = _load_runtime(lut_path, "eight")
local_items, message = _swatch_items(
    runtime,
    lut_path,
    [{"selected_indices": selected}],
)
print(json.dumps({
    "status": response.status,
    "recipe_count": response.recipe_count,
    "selected_indices": [item.selected_indices for item in local_items],
    "result_hexes": [item.result_hex for item in local_items],
    "base_color_names": local_items[0].base_color_names if local_items else [],
    "base_color_hexes": local_items[0].base_color_hexes if local_items else [],
    "message": message,
    "same_selected": [item.selected_indices for item in local_items]
        == [item.selected_indices for item in backend_items],
    "same_result_hexes": [item.result_hex for item in local_items]
        == [item.result_hex for item in backend_items],
    "same_base_names": local_items[0].base_color_names
        == backend_items[0].base_color_names,
    "same_base_hexes": local_items[0].base_color_hexes
        == backend_items[0].base_color_hexes,
    "same_material_types": [
        list(item.material_types or []) for item in local_items
    ] == [list(item.material_types or []) for item in backend_items],
}))
`) as {
        status: string;
        recipe_count: number;
        selected_indices: number[][];
        result_hexes: string[];
        base_color_names: string[];
        base_color_hexes: string[];
        message: string;
        same_selected: boolean;
        same_result_hexes: boolean;
        same_base_names: boolean;
        same_base_hexes: boolean;
        same_material_types: boolean;
      };
      expect(result).toMatchObject({
        status: "ok",
        recipe_count: 1,
        selected_indices: [[0, 0, 2, 3, 2]],
        message: "Generated 1 recipe swatch(es)",
        same_selected: true,
        same_result_hexes: true,
        same_base_names: true,
        same_base_hexes: true,
        same_material_types: true,
      });
      expect(result.result_hexes[0]).toMatch(/^#[0-9A-F]{6}$/);
      expect(result.base_color_names).toHaveLength(8);
      expect(result.base_color_hexes).toHaveLength(8);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
