import { describe, expect, it } from "vitest";

import {
  LOCAL_HIGH_FIDELITY_PIXEL_MM,
  LOCAL_HIGH_FIDELITY_PIXELS_PER_MM,
} from "../localScale";
import { REPO_ROOT, runPythonBridgeTest } from "./pythonBridge";

const IMAGE = `${REPO_ROOT}/tests/fixtures/local_parity/gradient_64x48.png`;
const TRANSPARENT_IMAGE = `${REPO_ROOT}/tests/fixtures/local_parity/transparent_200x150.png`;
const LUT = `${REPO_ROOT}/tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy`;

interface OracleParity {
  dimsMatch: boolean;
  maskMatch: boolean;
  paletteMatch: boolean;
  indicesMatch: boolean;
  recipesMatch: boolean;
  matrixMatch: boolean;
  matchedRgbMatch: boolean;
  airLabelsMatch: boolean;
  airPixelCount: number;
  palette: number[][];
  indices: number[];
  recipes: number[][];
  pixelsPerMm: number;
  pixelScaleMm: number;
  localSize: [number, number];
  backendDimensions: [number, number];
  dynamicRangeApplied: boolean;
}

interface PipelineGuard {
  quantizerCalls: number;
  quantizerColors: number;
  nearestMatch: boolean;
  labelsMatch: boolean;
  paletteSorted: boolean;
  pixelsPerMm: number;
  pixelScaleMm: number;
}

describe("local high-fidelity pipeline parity", () => {
  it("matches the backend processor on a fixed 8-color LUT fixture", () => {
    const parity = runPythonBridgeTest(`
import json
import numpy as np

from config import ModelingMode
from core.image_processing import LuminaImageProcessor, _unique_rgb_rows_fast
from local_algorithms import cleanup_label_grid
from local_lut_bridge import load_local_lut, match_centers
from local_pipeline import run_browser_high_fidelity_raster

image_path = ${JSON.stringify(IMAGE)}
lut_path = ${JSON.stringify(LUT)}
raw = open(image_path, "rb").read()

loaded = load_local_lut(lut_path, require_runtime=True)
local = run_browser_high_fidelity_raster(
    raw,
    target_width_mm=20.0,
    quantize_colors=8,
    auto_dynamic_range=True,
    lut_rgb=loaded["_rgb"],
    preview_max_width=300,
    preview_max_height=375,
    palette_scope="all",
)
palette = local["palette"]
indices = match_centers(loaded["handle"], palette)
recipes = loaded["_stacks"][indices]
cleaned, _replaced = cleanup_label_grid(
    local["labels"].reshape(-1),
    local["labels"].shape[1],
    local["labels"].shape[0],
    recipes.reshape(-1),
    5,
    palette.shape[0],
)
cleaned_labels = cleaned.reshape(local["labels"].shape)
local_matrix = recipes[cleaned_labels]

processor = LuminaImageProcessor(lut_path, "8-Color Max", color_layers=5)
backend = processor.process_image(
    image_path,
    20.0,
    ModelingMode.HIGH_FIDELITY,
    8,
    blur_kernel=0,
    smooth_sigma=10,
)
backend_colors = _unique_rgb_rows_fast(backend["quantized_image"].reshape(-1, 3))
backend_indices = np.asarray(
    processor._match_high_fidelity_unique_colors(backend_colors),
    dtype=np.int32,
)
backend_recipes = processor.ref_stacks[backend_indices]

print(json.dumps({
    "dimsMatch": local["target_size"] == (backend["dimensions"][1], backend["dimensions"][0]),
    "paletteMatch": bool(np.array_equal(palette, backend_colors)),
    "indicesMatch": bool(np.array_equal(indices, backend_indices)),
    "recipesMatch": bool(np.array_equal(recipes, backend_recipes)),
    "matrixMatch": bool(np.array_equal(local_matrix, backend["material_matrix"])),
    "matchedRgbMatch": bool(np.array_equal(
        loaded["_rgb"][indices][cleaned_labels],
        backend["matched_rgb"],
    )),
    "palette": palette.tolist(),
    "indices": indices.tolist(),
    "recipes": recipes.tolist(),
    "pixelsPerMm": int(local["pixels_per_mm"]),
    "pixelScaleMm": float(local["pixel_scale_mm"]),
    "localSize": [int(local["target_size"][0]), int(local["target_size"][1])],
    "backendDimensions": [int(backend["dimensions"][0]), int(backend["dimensions"][1])],
    "dynamicRangeApplied": bool(local["dynamic_range"]["applied"]),
}))
`) as OracleParity;

    expect(parity.dimsMatch).toBe(true);
    expect(parity.paletteMatch).toBe(true);
    expect(parity.indicesMatch).toBe(true);
    expect(parity.recipesMatch).toBe(true);
    expect(parity.matrixMatch).toBe(true);
    expect(parity.matchedRgbMatch).toBe(true);
    expect(parity.localSize).toEqual([150, 200]);
    expect(parity.backendDimensions).toEqual([200, 150]);
    expect(parity.palette).toHaveLength(8);
    expect(parity.indices).toHaveLength(8);
    expect(parity.recipes).toHaveLength(8);
    expect(parity.recipes[0]).toHaveLength(5);
    expect(parity.palette).toEqual([...parity.palette].sort((a, b) => (
      a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
    )));
    expect(parity.pixelsPerMm).toBe(LOCAL_HIGH_FIDELITY_PIXELS_PER_MM);
    expect(parity.pixelScaleMm).toBeCloseTo(LOCAL_HIGH_FIDELITY_PIXEL_MM);
  });

  it("marks transparent pixels as air like LuminaImageProcessor", () => {
    const parity = runPythonBridgeTest(`
import json
import numpy as np

from config import ModelingMode
from core.image_processing import LuminaImageProcessor, _unique_rgb_rows_fast
from local_algorithms import cleanup_label_grid
from local_lut_bridge import load_local_lut, match_centers
from local_pipeline import run_browser_high_fidelity_raster

image_path = ${JSON.stringify(TRANSPARENT_IMAGE)}
lut_path = ${JSON.stringify(LUT)}
raw = open(image_path, "rb").read()

loaded = load_local_lut(lut_path, require_runtime=True)
local = run_browser_high_fidelity_raster(
    raw,
    target_width_mm=20.0,
    quantize_colors=8,
    auto_dynamic_range=True,
    lut_rgb=loaded["_rgb"],
    preview_max_width=300,
    preview_max_height=375,
    palette_scope="all",
)
palette = local["palette"]
indices = match_centers(loaded["handle"], palette)
recipes = loaded["_stacks"][indices]
air = ~local["mask_solid"]
cleaned, _replaced = cleanup_label_grid(
    local["labels"].reshape(-1),
    local["labels"].shape[1],
    local["labels"].shape[0],
    recipes.reshape(-1),
    5,
    palette.shape[0],
    air_mask=air.reshape(-1),
)
cleaned_labels = cleaned.reshape(local["labels"].shape)
local_matrix = recipes[np.maximum(cleaned_labels, 0)]
local_matrix[cleaned_labels < 0] = -1
local_rgb = loaded["_rgb"][indices][np.maximum(cleaned_labels, 0)]

processor = LuminaImageProcessor(lut_path, "8-Color Max", color_layers=5)
backend = processor.process_image(
    image_path,
    20.0,
    ModelingMode.HIGH_FIDELITY,
    8,
    blur_kernel=0,
    smooth_sigma=10,
)
backend_colors = _unique_rgb_rows_fast(backend["quantized_image"].reshape(-1, 3))
backend_indices = np.asarray(
    processor._match_high_fidelity_unique_colors(backend_colors),
    dtype=np.int32,
)
backend_recipes = processor.ref_stacks[backend_indices]
solid = backend["mask_solid"]

print(json.dumps({
    "dimsMatch": local["target_size"] == (backend["dimensions"][1], backend["dimensions"][0]),
    "maskMatch": bool(np.array_equal(local["mask_solid"], backend["mask_solid"])),
    "paletteMatch": bool(np.array_equal(palette, backend_colors)),
    "indicesMatch": bool(np.array_equal(indices, backend_indices)),
    "recipesMatch": bool(np.array_equal(recipes, backend_recipes)),
    "matrixMatch": bool(np.array_equal(local_matrix, backend["material_matrix"])),
    "matchedRgbMatch": bool(np.array_equal(local_rgb[solid], backend["matched_rgb"][solid])),
    "airLabelsMatch": bool(np.all(cleaned_labels[~solid] == -1)),
    "airPixelCount": int(np.count_nonzero(~solid)),
    "palette": palette.tolist(),
    "indices": indices.tolist(),
    "recipes": recipes.tolist(),
    "pixelsPerMm": int(local["pixels_per_mm"]),
    "pixelScaleMm": float(local["pixel_scale_mm"]),
    "localSize": [int(local["target_size"][0]), int(local["target_size"][1])],
    "backendDimensions": [int(backend["dimensions"][0]), int(backend["dimensions"][1])],
    "dynamicRangeApplied": bool(local["dynamic_range"]["applied"]),
}))
`) as OracleParity;

    expect(parity.dimsMatch).toBe(true);
    expect(parity.maskMatch).toBe(true);
    expect(parity.paletteMatch).toBe(true);
    expect(parity.indicesMatch).toBe(true);
    expect(parity.recipesMatch).toBe(true);
    expect(parity.matrixMatch).toBe(true);
    expect(parity.matchedRgbMatch).toBe(true);
    expect(parity.airLabelsMatch).toBe(true);
    expect(parity.airPixelCount).toBeGreaterThan(0);
    expect(parity.localSize).toEqual([150, 200]);
    expect(parity.backendDimensions).toEqual([200, 150]);
    expect(parity.palette).toEqual([...parity.palette].sort((a, b) => (
      a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
    )));
    expect(parity.pixelsPerMm).toBe(LOCAL_HIGH_FIDELITY_PIXELS_PER_MM);
    expect(parity.pixelScaleMm).toBeCloseTo(LOCAL_HIGH_FIDELITY_PIXEL_MM);
  });

  it("matches the backend processor with LUT-constrained quantization and matching", () => {
    const parity = runPythonBridgeTest(`
import json
import numpy as np

from config import ModelingMode
from core.image_processing import LuminaImageProcessor, _unique_rgb_rows_fast
from local_algorithms import cleanup_label_grid
from local_lut_bridge import get_lut_runtime, load_local_lut, match_centers
from local_pipeline import run_browser_high_fidelity_raster

image_path = ${JSON.stringify(IMAGE)}
lut_path = ${JSON.stringify(LUT)}
raw = open(image_path, "rb").read()

loaded = load_local_lut(lut_path, require_runtime=True)
runtime = get_lut_runtime(loaded["handle"])
local = run_browser_high_fidelity_raster(
    raw,
    target_width_mm=20.0,
    quantize_colors=8,
    auto_dynamic_range=True,
    lut_rgb=runtime.rgb,
    lut_lab=runtime.lut_lab,
    lut_tree=runtime.kdtree,
    use_lut_constrained=True,
    preview_max_width=300,
    preview_max_height=375,
    palette_scope="all",
)
palette = local["palette"]
indices = match_centers(
    loaded["handle"],
    palette,
    use_lut_constrained=True,
    hue_weight=0.5,
    chroma_gate=15,
)
recipes = runtime.stacks[indices]
cleaned, _replaced = cleanup_label_grid(
    local["labels"].reshape(-1),
    local["labels"].shape[1],
    local["labels"].shape[0],
    recipes.reshape(-1),
    5,
    palette.shape[0],
)
cleaned_labels = cleaned.reshape(local["labels"].shape)
local_matrix = recipes[cleaned_labels]

processor = LuminaImageProcessor(
    lut_path,
    "8-Color Max",
    color_layers=5,
    hue_weight=0.5,
    use_lut_constrained=True,
)
backend = processor.process_image(
    image_path,
    20.0,
    ModelingMode.HIGH_FIDELITY,
    8,
    blur_kernel=0,
    smooth_sigma=10,
)
backend_colors = _unique_rgb_rows_fast(backend["quantized_image"].reshape(-1, 3))
backend_indices = np.asarray(
    processor._match_high_fidelity_unique_colors(backend_colors),
    dtype=np.int32,
)
backend_recipes = processor.ref_stacks[backend_indices]

print(json.dumps({
    "paletteMatch": bool(np.array_equal(palette, backend_colors)),
    "indicesMatch": bool(np.array_equal(indices, backend_indices)),
    "recipesMatch": bool(np.array_equal(recipes, backend_recipes)),
    "matrixMatch": bool(np.array_equal(local_matrix, backend["material_matrix"])),
    "matchedRgbMatch": bool(np.array_equal(
        runtime.rgb[indices][cleaned_labels],
        backend["matched_rgb"],
    )),
    "lutRgbMatch": bool(np.array_equal(runtime.rgb, processor.lut_rgb)),
    "lutLabMatch": bool(np.array_equal(runtime.lut_lab, processor.lut_lab)),
    "hueDisabled": processor.hue_weight == 0.0 and processor.hue_matcher is None,
    "palette": palette.tolist(),
    "indices": indices.tolist(),
}))
`) as {
      paletteMatch: boolean;
      indicesMatch: boolean;
      recipesMatch: boolean;
      matrixMatch: boolean;
      matchedRgbMatch: boolean;
      lutRgbMatch: boolean;
      lutLabMatch: boolean;
      hueDisabled: boolean;
      palette: number[][];
      indices: number[];
    };

    expect(parity.paletteMatch).toBe(true);
    expect(parity.indicesMatch).toBe(true);
    expect(parity.recipesMatch).toBe(true);
    expect(parity.matrixMatch).toBe(true);
    expect(parity.matchedRgbMatch).toBe(true);
    expect(parity.lutRgbMatch).toBe(true);
    expect(parity.lutLabMatch).toBe(true);
    expect(parity.hueDisabled).toBe(true);
    expect(parity.palette).toHaveLength(8);
    expect(parity.indices).toHaveLength(8);
  });

  it("matches the backend processor with hue protection and precise matching off", () => {
    const parity = runPythonBridgeTest(`
import json
import numpy as np

from config import ModelingMode
from core.image_processing import LuminaImageProcessor, _unique_rgb_rows_fast
from local_algorithms import cleanup_label_grid
from local_lut_bridge import load_local_lut, match_centers
from local_pipeline import run_browser_high_fidelity_raster

image_path = ${JSON.stringify(IMAGE)}
lut_path = ${JSON.stringify(LUT)}
raw = open(image_path, "rb").read()

loaded = load_local_lut(lut_path, require_runtime=True)
local = run_browser_high_fidelity_raster(
    raw,
    target_width_mm=20.0,
    quantize_colors=8,
    auto_dynamic_range=True,
    lut_rgb=loaded["_rgb"],
    preview_max_width=300,
    preview_max_height=375,
    palette_scope="all",
)
palette = local["palette"]
indices = match_centers(
    loaded["handle"],
    palette,
    hue_weight=0.5,
    chroma_gate=25,
    use_lut_constrained=False,
)
recipes = loaded["_stacks"][indices]
cleaned, _replaced = cleanup_label_grid(
    local["labels"].reshape(-1),
    local["labels"].shape[1],
    local["labels"].shape[0],
    recipes.reshape(-1),
    5,
    palette.shape[0],
)
cleaned_labels = cleaned.reshape(local["labels"].shape)
local_matrix = recipes[cleaned_labels]

processor = LuminaImageProcessor(
    lut_path,
    "8-Color Max",
    color_layers=5,
    hue_weight=0.5,
    chroma_gate=25,
    use_lut_constrained=False,
)
backend = processor.process_image(
    image_path,
    20.0,
    ModelingMode.HIGH_FIDELITY,
    8,
    blur_kernel=0,
    smooth_sigma=10,
)
backend_colors = _unique_rgb_rows_fast(backend["quantized_image"].reshape(-1, 3))
backend_indices = np.asarray(
    processor._match_high_fidelity_unique_colors(backend_colors),
    dtype=np.int32,
)
backend_recipes = processor.ref_stacks[backend_indices]
plain_indices = match_centers(loaded["handle"], palette, use_lut_constrained=False)
backend_plain = np.asarray(
    LuminaImageProcessor(lut_path, "8-Color Max", color_layers=5)
    ._match_high_fidelity_unique_colors(backend_colors),
    dtype=np.int32,
)

print(json.dumps({
    "paletteMatch": bool(np.array_equal(palette, backend_colors)),
    "indicesMatch": bool(np.array_equal(indices, backend_indices)),
    "recipesMatch": bool(np.array_equal(recipes, backend_recipes)),
    "matrixMatch": bool(np.array_equal(local_matrix, backend["material_matrix"])),
    "matchedRgbMatch": bool(np.array_equal(
        loaded["_rgb"][indices][cleaned_labels],
        backend["matched_rgb"],
    )),
    "hueChangedMatches": bool(np.any(indices != plain_indices)),
    "backendHueChangedMatches": bool(np.any(backend_indices != backend_plain)),
    "hueWeight": processor.hue_weight,
    "palette": palette.tolist(),
    "indices": indices.tolist(),
}))
`) as {
      paletteMatch: boolean;
      indicesMatch: boolean;
      recipesMatch: boolean;
      matrixMatch: boolean;
      matchedRgbMatch: boolean;
      hueChangedMatches: boolean;
      backendHueChangedMatches: boolean;
      hueWeight: number;
      palette: number[][];
      indices: number[];
    };

    expect(parity.paletteMatch).toBe(true);
    expect(parity.indicesMatch).toBe(true);
    expect(parity.recipesMatch).toBe(true);
    expect(parity.matrixMatch).toBe(true);
    expect(parity.matchedRgbMatch).toBe(true);
    expect(parity.hueChangedMatches).toBe(true);
    expect(parity.backendHueChangedMatches).toBe(true);
    expect(parity.hueWeight).toBe(0.5);
    expect(parity.palette).toHaveLength(8);
    expect(parity.indices).toHaveLength(8);
  });

  it("uses the visible palette for material-source runs", () => {
    const scope = runPythonBridgeTest(`
import json
import numpy as np

from core.pipeline.processing_ops.color_histogram import count_visible_rgb
from local_pipeline import run_browser_high_fidelity_raster

transparent_path = ${JSON.stringify(TRANSPARENT_IMAGE)}
opaque_path = ${JSON.stringify(IMAGE)}
transparent_raw = open(transparent_path, "rb").read()
opaque_raw = open(opaque_path, "rb").read()

material = run_browser_high_fidelity_raster(
    transparent_raw,
    target_width_mm=20.0,
    quantize_colors=8,
    auto_dynamic_range=False,
    palette_scope="visible",
)
# The material-archive branch resolves its palette with this same shared
# helper and mask; do not reimplement the rule in the test.
visible, _counts = count_visible_rgb(material["quantized"], material["mask_solid"])
all_palette, _all_counts = count_visible_rgb(
    material["quantized"],
    np.ones_like(material["mask_solid"], dtype=bool),
)
visible_rows = {tuple(row) for row in visible.tolist()}
all_rows = {tuple(row) for row in all_palette.tolist()}
transparent_only = sorted(all_rows - visible_rows)
labels = material["labels"]

opaque_all = run_browser_high_fidelity_raster(
    opaque_raw,
    target_width_mm=20.0,
    quantize_colors=8,
    auto_dynamic_range=False,
    palette_scope="all",
)
opaque_visible = run_browser_high_fidelity_raster(
    opaque_raw,
    target_width_mm=20.0,
    quantize_colors=8,
    auto_dynamic_range=False,
    palette_scope="visible",
)

print(json.dumps({
    "paletteMatch": bool(np.array_equal(material["palette"], visible)),
    "transparentOnlyCount": len(transparent_only),
    "transparentOnlyAbsent": all(
        tuple(row) not in visible_rows for row in transparent_only
    ),
    "labelRangeOk": bool(labels.size == 0 or int(labels.max()) < visible.shape[0]),
    "opaquePaletteMatch": bool(
        np.array_equal(opaque_all["palette"], opaque_visible["palette"])
    ),
    "opaqueLabelsMatch": bool(
        np.array_equal(opaque_all["labels"], opaque_visible["labels"])
    ),
    "visiblePaletteSize": int(visible.shape[0]),
    "allPaletteSize": int(all_palette.shape[0]),
}))
`) as {
      paletteMatch: boolean;
      transparentOnlyCount: number;
      transparentOnlyAbsent: boolean;
      labelRangeOk: boolean;
      opaquePaletteMatch: boolean;
      opaqueLabelsMatch: boolean;
      visiblePaletteSize: number;
      allPaletteSize: number;
    };

    expect(scope.paletteMatch).toBe(true);
    expect(scope.transparentOnlyCount).toBeGreaterThan(0);
    expect(scope.transparentOnlyAbsent).toBe(true);
    expect(scope.labelRangeOk).toBe(true);
    expect(scope.opaquePaletteMatch).toBe(true);
    expect(scope.opaqueLabelsMatch).toBe(true);
    expect(scope.allPaletteSize).toBeGreaterThan(scope.visiblePaletteSize);
  });

  it("uses the shared quantizer, nearest-neighbour resize and sorted palette", () => {
    const guard = runPythonBridgeTest(`
import json
import numpy as np
from PIL import Image

import local_pipeline
from local_lut_bridge import load_local_lut

image_path = ${JSON.stringify(IMAGE)}
lut_path = ${JSON.stringify(LUT)}
raw = open(image_path, "rb").read()
loaded = load_local_lut(lut_path, require_runtime=True)

original = local_pipeline.quantize_high_fidelity_raster
calls = []

def spy(rgb, n_colors, **kwargs):
    calls.append(int(n_colors))
    return original(rgb, n_colors, **kwargs)

local_pipeline.quantize_high_fidelity_raster = spy
try:
    local = local_pipeline.run_browser_high_fidelity_raster(
        raw,
        target_width_mm=20.0,
        quantize_colors=8,
        auto_dynamic_range=False,
        lut_rgb=loaded["_rgb"],
        preview_max_width=300,
        preview_max_height=375,
    )
finally:
    local_pipeline.quantize_high_fidelity_raster = original

source = Image.open(image_path).convert("RGBA")
expected = np.array(
    source.resize(
        (local["target_size"][1], local["target_size"][0]),
        Image.Resampling.NEAREST,
    )
)
visible = expected[:, :, 3] >= 10
palette = local["palette"]
quantized = local["quantized"]
labels = local["labels"]
sample = np.argwhere(visible)[::37]
labels_match = all(
    np.array_equal(palette[labels[y, x]], quantized[y, x])
    for y, x in sample
)
palette_sorted = bool(
    np.array_equal(
        palette,
        np.unique(quantized[visible].reshape(-1, 3), axis=0),
    )
)
print(json.dumps({
    "quantizerCalls": len(calls),
    "quantizerColors": calls[0] if calls else 0,
    "nearestMatch": bool(np.array_equal(local["rgb"], expected[:, :, :3])),
    "labelsMatch": bool(labels_match),
    "paletteSorted": palette_sorted,
    "pixelsPerMm": int(local["pixels_per_mm"]),
    "pixelScaleMm": float(local["pixel_scale_mm"]),
}))
`) as PipelineGuard;

    expect(guard.quantizerCalls).toBe(1);
    expect(guard.quantizerColors).toBe(8);
    expect(guard.nearestMatch).toBe(true);
    expect(guard.labelsMatch).toBe(true);
    expect(guard.paletteSorted).toBe(true);
    expect(guard.pixelsPerMm).toBe(LOCAL_HIGH_FIDELITY_PIXELS_PER_MM);
    expect(guard.pixelScaleMm).toBeCloseTo(LOCAL_HIGH_FIDELITY_PIXEL_MM);
  });
});
