/*
 * Lumina integration pipeline worker.
 *
 * Upstream kernel baseline: integration-app/pipeline-worker.js in
 * lumina-wasm-kernel, pinned by scripts/wasm-local.lock.json. This tracked
 * whole-file override carries:
 *   - the shared Python MEMFS bridge (msgpack plus core/utils modules and
 *     local_algorithms/local_lut_bridge) used by the A2/A3/A4 refactors
 *   - the "lut" catalog source: 4/5/6/8-color input validation, LUT recipe
 *     matching through the shared Python matcher, LUT catalog summary and the
 *     LUT bridge worker message
 *   - the isolated-pixel cleanup and auto dynamic-range stages
 *   - fail-closed project catalogs for non-4-material projects instead of a
 *     fallback to the saved 4-material fixture, and no invented backing slot
 *   - FatCat requestKey/projectRole routing plus the local result fields such
 *     as cleanup, dynamicRange and the LUT catalog summary
 *
 * Everything else is the kernel worker. Keep this list and the hunk table in
 * docs/local-web-reuse-audit.md A8 in sync when a change moves upstream.
 *
 * Classic worker: Pyodide + NumPy + OpenCV + Pillow + SciPy, the project's dynamic
 * candidate catalog (built on demand with catalog_builder.py), the Rust WASM
 * CIEDE2000 search, and both label sets needed by the page:
 *   - target-resolution labels for the mesh, on the shared 10 px/mm grid
 *   - a display-only downsample of those labels for the interactive preview
 *
 * Catalog sources:
 *   project - build from the actual .lum materials.zip, lab_mode=opencv,
 *             cached by descriptor hash + layer range + backing + layer height.
 *   saved   - the fixed 43,345-row catalog in data/, for parity/debug only.
 *             It is stale when the project's material descriptors differ.
 *
 * Mesh generation and 3MF writing live in a second module worker so Pyodide
 * never blocks the geometry stage; this worker hands over labels, search
 * indices, and the resolved 5-layer recipes in the project's material order.
 */
"use strict";

const PYODIDE_VERSION = "0.28.0";
// Assets live beside the worker.  The standalone app serves this file from
// "/", while the Lumina frontend mounts the same bundle under
// "/wasm-local/"; a relative base keeps both layouts working.
const ASSET_BASE = new URL("./", self.location.href).href;
function assetUrl(path) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return path;
  return new URL(String(path).replace(/^\/+/, ""), ASSET_BASE).href;
}
const PYODIDE_INDEX = assetUrl("offline-runtime/vendor/pyodide/v0.28.0/");
const EXPECTED_TARGETS = 48;
const EXPECTED_MIN_CAP = 5;
const EXPECTED_MAX_CAP = 10;

const DEFAULTS = {
  paletteSource: "reference",
  quantizeColors: 48,
  minCap: 5,
  maxCap: 10,
  colorLayers: 5,
  previewMaxWidth: 300,
  previewMaxHeight: 375,
  labelChunk: 16384,
};

const state = {
  pyodide: null,
  wasm: null,
  expected: null,
  reference: null,
  savedCatalogInfo: null,
  savedCatalog: null,
  projectCatalogs: new Map(),
  catalogBuffers: null,
  catalogBuilderText: null,
  imageBytes: null,
  imageKey: null,
  materialsBytes: null,
  materialsKey: null,
  search: null,
  referenceSearchCache: new Map(),
  fatcatLoaded: false,
  fatcatModules: null,
  pythonModules: false,
  lutPackages: false,
  runSerial: 0,
  scipyLoadMs: null,
  scipyImportColdMs: null,
  scipyImportWarmMs: null,
};

function now() {
  return performance.now();
}

function progress(text) {
  self.postMessage({ type: "progress", text });
}

function intOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/**
 * Read an int16 label grid written by the Python bridge. The copy keeps the
 * transferred buffer independent of Pyodide's MEMFS; every label fits int16
 * and -1 is the air sentinel.
 */
function readInt16File(path) {
  const bytes = state.pyodide.FS.readFile(path).slice();
  if (bytes.byteLength % 2 !== 0) throw new Error(`int16 label file has odd size: ${path}`);
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
}

function normalizeConfig(raw) {
  const input = raw || {};
  const settings = input.settings || {};
  const paletteSource = input.paletteSource === "reference" ? "reference" : "browser";
  const quantizeColors = Math.max(1, Math.min(255, intOr(settings.quantizeColors, DEFAULTS.quantizeColors)));
  let minCap = Math.max(1, intOr(settings.minLayerCount ?? settings.minCap, DEFAULTS.minCap));
  let maxCap = Math.max(minCap, intOr(settings.maxLayerCount ?? settings.maxCap, DEFAULTS.maxCap));
  if (maxCap - minCap + 1 > 32) maxCap = minCap + 31;
  return {
    paletteSource,
    quantizeColors,
    minCap,
    maxCap,
    capCount: maxCap - minCap + 1,
    colorLayers: Math.max(1, Math.min(30, intOr(input.colorLayers ?? settings.colorLayers, DEFAULTS.colorLayers))),
    enableCleanup: input.enableCleanup !== false && settings.enableCleanup !== false,
    autoDynamicRange: input.autoDynamicRange === true || settings.autoDynamicRange === true,
    useLutConstrained:
      input.useLutConstrained === true || settings.useLutConstrained === true,
    hueWeight: Math.max(
      0,
      Math.min(
        1,
        Number(settings.hueWeight ?? input.hueWeight ?? 0) || 0,
      ),
    ),
    chromaGate: Math.max(
      0,
      Math.min(
        50,
        Number(settings.chromaGate ?? input.chromaGate ?? 0) || 0,
      ),
    ),
    previewMaxWidth: Math.max(32, intOr(input.previewMaxWidth, DEFAULTS.previewMaxWidth)),
    previewMaxHeight: Math.max(32, intOr(input.previewMaxHeight, DEFAULTS.previewMaxHeight)),
    targetWidthMm: Math.max(1, Number(input.targetWidthMm) || 1),
    labelChunk: Math.max(1024, intOr(input.labelChunk, DEFAULTS.labelChunk)),
    imageKey: input.imageKey || "fallback:lynx.png",
    imageBytes: input.imageBytes || null,
    imageMime: input.imageMime || "image/png",
    materialsBytes: input.materialsBytes || null,
    materialsKey: input.materialsKey || null,
    catalogSource:
      input.catalogSource === "saved"
        ? "saved"
        : input.catalogSource === "lut"
          ? "lut"
          : "project",
    lutRgb:
      input.lutRgb instanceof Uint8Array || Array.isArray(input.lutRgb)
        ? input.lutRgb
        : null,
    lutStacks:
      input.lutStacks instanceof Int32Array || Array.isArray(input.lutStacks)
        ? input.lutStacks
        : null,
    lutSlotNames: Array.isArray(input.lutSlotNames) ? input.lutSlotNames : [],
    lutSlotColors: Array.isArray(input.lutSlotColors) ? input.lutSlotColors : [],
    lutColorMode: typeof input.lutColorMode === "string" ? input.lutColorMode : null,
    lutHandle: typeof input.lutHandle === "string" ? input.lutHandle : null,
    lutName: typeof input.lutName === "string" ? input.lutName : null,
    lutBackingIndex: Number.isInteger(input.lutBackingIndex) ? input.lutBackingIndex : 0,
    lutLayerCount: Math.max(1, intOr(input.lutLayerCount, DEFAULTS.colorLayers)),
    lutRowCount: Math.max(0, intOr(input.lutRowCount, 0)),
    selectedMaterialDirectories: Array.isArray(input.selectedMaterialDirectories)
      ? input.selectedMaterialDirectories
      : [],
    backingIndex: Number.isInteger(input.backingIndex) ? input.backingIndex : null,
    project: input.project || null,
    referenceAllowed: input.referenceAllowed !== false,
  };
}

function canCompareWithExpected(config) {
  return config.quantizeColors === EXPECTED_TARGETS
    && config.minCap === EXPECTED_MIN_CAP
    && config.maxCap === EXPECTED_MAX_CAP;
}

async function fetchArray(url, ctor) {
  const resolved = assetUrl(url);
  const response = await fetch(resolved);
  if (!response.ok) throw new Error(`${resolved}: HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  return new ctor(buffer);
}

async function ensurePyodide(run) {
  if (state.pyodide) return;
  const loadStart = now();
  progress("loading Pyodide 0.28.0…");
  importScripts(`${PYODIDE_INDEX}pyodide.js`);
  const pyodide = await loadPyodide({ indexURL: PYODIDE_INDEX });
  run.pyodide_init_ms = now() - loadStart;

  const packageStart = now();
  progress("loading numpy + opencv-python + pillow + msgpack…");
  await pyodide.loadPackage(["numpy", "opencv-python", "pillow", "msgpack"]);
  const scipyStart = now();
  progress("loading scipy + openblas…");
  await pyodide.loadPackage(["scipy"]);
  run.scipy_load_ms = now() - scipyStart;
  run.package_load_ms = now() - packageStart;
  state.scipyLoadMs = run.scipy_load_ms;
  state.pyodide = pyodide;
}

const PYTHON_MODULES = [
  ["python/api/structured_logging.py", "/tmp/python/api/structured_logging.py"],
  ["python/config.py", "/tmp/python/config.py"],
  ["python/core/color_modes.py", "/tmp/python/core/color_modes.py"],
  ["python/core/filament_display.py", "/tmp/python/core/filament_display.py"],
  ["python/core/isolated_pixel_cleanup.py", "/tmp/python/core/isolated_pixel_cleanup.py"],
  ["python/core/color_matching_hue_aware.py", "/tmp/python/core/color_matching_hue_aware.py"],
  ["python/core/five_color_combination.py", "/tmp/python/core/five_color_combination.py"],
  ["python/core/lut_board_preview.py", "/tmp/python/core/lut_board_preview.py"],
  ["python/core/lut_card_layout.py", "/tmp/python/core/lut_card_layout.py"],
  ["python/core/lut_merger.py", "/tmp/python/core/lut_merger.py"],
  ["python/core/lut_details/__init__.py", "/tmp/python/core/lut_details/__init__.py"],
  ["python/core/lut_details/aliases.py", "/tmp/python/core/lut_details/aliases.py"],
  ["python/core/lut_details/catalog.py", "/tmp/python/core/lut_details/catalog.py"],
  ["python/core/lut_details/identity.py", "/tmp/python/core/lut_details/identity.py"],
  ["python/core/lut_details/parser.py", "/tmp/python/core/lut_details/parser.py"],
  ["python/core/lut_details/service.py", "/tmp/python/core/lut_details/service.py"],
  ["python/core/native_reference.py", "/tmp/python/core/native_reference.py"],
  ["python/core/predictive_lut.py", "/tmp/python/core/predictive_lut.py"],
  ["python/core/recipe_order.py", "/tmp/python/core/recipe_order.py"],
  ["python/core/pipeline/__init__.py", "/tmp/python/core/pipeline/__init__.py"],
  ["python/core/pipeline/processing_ops/__init__.py", "/tmp/python/core/pipeline/processing_ops/__init__.py"],
  ["python/core/pipeline/processing_ops/bilateral_filter.py", "/tmp/python/core/pipeline/processing_ops/bilateral_filter.py"],
  ["python/core/pipeline/processing_ops/color_histogram.py", "/tmp/python/core/pipeline/processing_ops/color_histogram.py"],
  ["python/core/pipeline/processing_ops/dynamic_range_compressor.py", "/tmp/python/core/pipeline/processing_ops/dynamic_range_compressor.py"],
  ["python/core/pipeline/processing_ops/kmeans_quantizer.py", "/tmp/python/core/pipeline/processing_ops/kmeans_quantizer.py"],
  ["python/core/pipeline/processing_ops/lut_color_matcher.py", "/tmp/python/core/pipeline/processing_ops/lut_color_matcher.py"],
  ["python/core/pipeline/processing_ops/median_filter.py", "/tmp/python/core/pipeline/processing_ops/median_filter.py"],
  ["python/core/pipeline/processing_ops/raster_quantize.py", "/tmp/python/core/pipeline/processing_ops/raster_quantize.py"],
  ["python/core/pipeline/processing_ops/raster_scale.py", "/tmp/python/core/pipeline/processing_ops/raster_scale.py"],
  ["python/core/pipeline/preview_color_utils.py", "/tmp/python/core/pipeline/preview_color_utils.py"],
  ["python/core/recipe_swatch.py", "/tmp/python/core/recipe_swatch.py"],
  ["python/utils/lut_manager.py", "/tmp/python/utils/lut_manager.py"],
  ["python/local_algorithms.py", "/tmp/python/local_algorithms.py"],
  ["python/local_five_color.py", "/tmp/python/local_five_color.py"],
  ["python/local_lut_bridge.py", "/tmp/python/local_lut_bridge.py"],
  ["python/local_pipeline.py", "/tmp/python/local_pipeline.py"],
];

const PYTHON_ASSETS = [
  ["python/assets/lut_details_aliases.json", "/tmp/python/assets/lut_details_aliases.json"],
  ["python/assets/smart_5color_stacks.npy", "/tmp/python/assets/smart_5color_stacks.npy"],
  ["python/assets/smart_6color_stacks.npy", "/tmp/python/assets/smart_6color_stacks.npy"],
  ["python/assets/smart_8color_stacks.npy", "/tmp/python/assets/smart_8color_stacks.npy"],
];

// Shared Python modules stay source files in the repo; only their MEMFS
// placement and sys.path entry are browser glue.
async function ensurePythonModules() {
  if (state.pythonModules) return;
  const files = await Promise.all(
    PYTHON_MODULES.map(async ([url, target]) => {
      const response = await fetch(assetUrl(url));
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      return [target, await response.text()];
    }),
  );
  const assets = await Promise.all(
    PYTHON_ASSETS.map(async ([url, target]) => {
      const response = await fetch(assetUrl(url));
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      return [target, await response.arrayBuffer()];
    }),
  );
  for (const [target, text] of files) {
    const directory = target.slice(0, target.lastIndexOf("/"));
    state.pyodide.FS.mkdirTree(directory);
    state.pyodide.FS.writeFile(target, text);
  }
  for (const [target, bytes] of assets) {
    const directory = target.slice(0, target.lastIndexOf("/"));
    state.pyodide.FS.mkdirTree(directory);
    state.pyodide.FS.writeFile(target, new Uint8Array(bytes));
  }
  state.pyodide.runPython(
    'import sys\nif "/tmp/python" not in sys.path: sys.path.insert(0, "/tmp/python")',
  );
  state.pythonModules = true;
}

// colormath 3.0.0 is sdist-only on PyPI; the offline runtime stores the
// reviewed pure-Python wheel. networkx is loaded through Pyodide's local
// package installer, colormath is unpacked into MEMFS and added to sys.path.
const PYTHON_PACKAGES = "offline-runtime/vendor/python-packages/";
const COLORMATH_WHEEL = `${PYTHON_PACKAGES}colormath-3.0.0-py3-none-any.whl`;
const NETWORKX_WHEEL = `${PYTHON_PACKAGES}networkx-3.4.2-py3-none-any.whl`;

async function ensureLutPackages() {
  if (state.lutPackages) return;
  const pyodide = state.pyodide;
  progress("loading color-diff packages…");
  await pyodide.loadPackage([assetUrl(NETWORKX_WHEEL)]);
  const response = await fetch(assetUrl(COLORMATH_WHEEL));
  if (!response.ok) {
    throw new Error(`colormath wheel: HTTP ${response.status}`);
  }
  pyodide.FS.mkdirTree("/tmp/python-packages");
  pyodide.FS.writeFile(
    "/tmp/python-packages/colormath.whl",
    new Uint8Array(await response.arrayBuffer()),
  );
  pyodide.runPython(`
import sys, zipfile
with zipfile.ZipFile("/tmp/python-packages/colormath.whl") as archive:
    archive.extractall("/tmp/python-packages")
if "/tmp/python-packages" not in sys.path:
    sys.path.insert(0, "/tmp/python-packages")
`);
  state.lutPackages = true;
}

async function fetchJson(url) {
  const resolved = assetUrl(url);
  const response = await fetch(resolved);
  if (!response.ok) throw new Error(`${resolved}: HTTP ${response.status}`);
  return response.json();
}

async function ensureAssets(run) {
  if (!state.wasm) {
    const wasmStart = now();
    progress("loading Rust WASM kernel…");
    const response = await fetch(assetUrl("wasm/lumina_search_kernel.wasm"));
    if (!response.ok) throw new Error(`wasm: HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const exports = instance.exports;
    if (!exports.memory || !exports.alloc_bytes || !exports.dealloc_bytes || !exports.search) {
      throw new Error("WASM module is missing expected exports");
    }
    state.wasm = { exports, bytes: bytes.byteLength };
    run.wasm_load_ms = now() - wasmStart;
  }

  if (!state.expected) {
    const dataStart = now();
    progress("loading reference palette + saved numba outputs…");
    const [
      targetLab,
      targetSrgb,
      expectedIndices,
      expectedValues,
      expectedFixed,
      savedInfo,
    ] = await Promise.all([
      fetchArray("/data/target_lab.f64", Float64Array),
      fetchArray("/data/target_srgb.u8", Uint8Array),
      fetchArray("/results/expected_indices.i64", BigInt64Array),
      fetchArray("/results/expected_values.f64", Float64Array),
      fetchArray("/results/expected_fixed.f64", Float64Array),
      fetchJson("/validation/saved-catalog.json").catch(() => null),
    ]);

    if (targetSrgb.length / 3 !== EXPECTED_TARGETS) throw new Error("reference target count mismatch");
    state.reference = { targetLab, targetSrgb };
    state.expected = { expectedIndices, expectedValues, expectedFixed };
    state.savedCatalogInfo = savedInfo?.saved || null;
    run.data_load_ms = now() - dataStart;
  }
}

async function ensureCatalogBuilder() {
  if (state.catalogBuilderText) {
    state.pyodide.FS.writeFile("/tmp/catalog_builder.py", state.catalogBuilderText);
    return;
  }
  progress("loading catalog builder…");
  const response = await fetch(assetUrl("catalog_builder.py"));
  if (!response.ok) throw new Error(`catalog_builder.py: HTTP ${response.status}`);
  state.catalogBuilderText = await response.text();
  state.pyodide.FS.writeFile("/tmp/catalog_builder.py", state.catalogBuilderText);
}

async function ensureMaterials(config, run) {
  if (config.materialsBytes) {
    const started = now();
    state.materialsBytes = new Uint8Array(config.materialsBytes);
    state.materialsKey = config.materialsKey || `materials:${state.materialsBytes.length}`;
    run.materials_fetch_ms = now() - started;
  } else if (config.materialsKey && config.materialsKey !== state.materialsKey) {
    return false;
  }
  if (config.catalogSource === "project" && !state.materialsBytes) {
    return false;
  }
  return Boolean(state.materialsBytes);
}

async function ensureSavedCatalog(run) {
  if (state.savedCatalog) return state.savedCatalog;
  const started = now();
  progress("loading saved 43,345-row catalog (reference/debug)…");
  const [lab, minCounts, reachable, srgb] = await Promise.all([
    fetchArray("/data/candidate_lab.f64", Float64Array),
    fetchArray("/data/min_counts.i16", Int16Array),
    fetchArray("/data/max_reachable.u8", Uint8Array),
    fetchArray("/data/candidate_srgb.u8", Uint8Array),
  ]);
  const rows = lab.length / 3;
  if (minCounts.length !== rows || reachable.length !== rows || srgb.length !== rows * 3) {
    throw new Error("saved catalog array length mismatch");
  }
  state.savedCatalog = {
    key: `saved:${rows}`,
    source: "saved",
    rows,
    arrays: { lab, minCounts, reachable, srgb },
    descriptor_hash: state.savedCatalogInfo?.descriptor_hash || null,
    descriptor_match_saved: null,
    saved_descriptor_hash: state.savedCatalogInfo?.descriptor_hash || null,
    saved_rows: rows,
    stale: true,
    fallback_reason: null,
    build_ms: null,
    cache_hit: true,
    heap_before_bytes: null,
    heap_after_bytes: null,
    heap_growth_bytes: null,
  };
  run.saved_catalog_load_ms = now() - started;
  return state.savedCatalog;
}

async function ensureImage(config, run) {
  if (config.imageKey !== state.imageKey) {
    const imageStart = now();
    if (config.imageBytes) {
      state.imageBytes = new Uint8Array(config.imageBytes);
    } else if (config.imageKey === "fallback:lynx.png") {
      progress("fetching demo image fallback…");
      const response = await fetch(assetUrl("image/lynx.png"));
      if (!response.ok) throw new Error(`image: HTTP ${response.status}`);
      state.imageBytes = new Uint8Array(await response.arrayBuffer());
    } else {
      throw new Error(`image bytes missing for ${config.imageKey}`);
    }
    state.imageKey = config.imageKey;
    run.image_fetch_ms = now() - imageStart;
  }
  if (!state.imageBytes) throw new Error("no image loaded");
}

const CATALOG_PIPELINE = `
import sys, json, time, zipfile, shutil, os, hashlib, traceback
import numpy as np
sys.path.insert(0, "/tmp")
import catalog_builder as cb

cfg = json.loads(CATALOG_CONFIG)
saved_hash = str(SAVED_DESCRIPTOR_HASH or "")
meta = {"ok": False, "source": "project", "saved_descriptor_hash": saved_hash}
try:
    _CATALOG_CACHE
except NameError:
    _CATALOG_CACHE = {}


def catalog_key(manifest):
    canonical = [manifest["materials"][int(index)] for index in manifest["dynamic_order"]]
    descriptors = []
    for material in canonical:
        descriptors.append({
            "directory_name": str(material["directory_name"]),
            "name": str(material["name"]),
            "E": [round(float(value), 6) for value in material["E"]],
            "k": [round(float(value), 6) for value in material["k"]],
            "C0_white": [round(float(value), 6) for value in material["C0_white"]],
        })
    payload = {
        "materials": descriptors,
        "min_layers": int(manifest["min_layers"]),
        "max_layers": int(manifest["max_layers"]),
        "layer_height_mm": round(float(manifest["layer_height_mm"]), 6),
        "substrate": str(manifest["substrate"]),
        "backing_index": int(manifest["backing_index"]),
        "candidate_budget": int(manifest["candidate_budget"]),
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


if cfg.get("catalog_source", "project") == "project":
    try:
        if not os.path.exists("/tmp/lumina_materials.zip"):
            raise RuntimeError("materials.zip is missing for catalog build")
        root = "/tmp/lumina_materials"
        shutil.rmtree(root, ignore_errors=True)
        with zipfile.ZipFile("/tmp/lumina_materials.zip") as archive:
            archive.extractall(root)
        materials_root = os.path.join(root, "materials")
        if not os.path.isdir(materials_root):
            materials_root = root
        materials = cb.load_material_package(materials_root)

        selected = cfg.get("selected_material_directories") or []
        order_matched = False
        if selected:
            by_dir = {material.directory_name: material for material in materials}
            ordered = [by_dir[name] for name in selected if name in by_dir]
            if len(ordered) == len(materials):
                materials = ordered
                order_matched = True

        manifest = cb.build_manifest(
            materials,
            min_layers=int(cfg["min_layers"]),
            max_layers=int(cfg["max_layers"]),
            layer_height_mm=float(cfg["layer_height_mm"]),
            substrate="white",
            backing_index=cfg.get("backing_index"),
            candidate_budget=int(cfg.get("candidate_budget", 1048576)),
        )
        manifest["lab_mode"] = "opencv"
        key = catalog_key(manifest)
        canonical = [manifest["materials"][int(index)] for index in manifest["dynamic_order"]]
        meta.update({
            "key": key,
            "descriptor_hash": key,
            "descriptor_match_saved": key == saved_hash if saved_hash else None,
            "rows": None,
            "dynamic_order": [int(value) for value in manifest["dynamic_order"]],
            "enum_to_dynamic": [int(value) for value in manifest["enum_to_dynamic"]],
            "backing_index_canonical": int(manifest["backing_index"]),
            "backing_index_user": int(manifest["dynamic_order"][int(manifest["backing_index"])]),
            "min_layers": int(manifest["min_layers"]),
            "max_layers": int(manifest["max_layers"]),
            "recipes_width": int(manifest["max_layers"]),
            "layer_height_mm": float(manifest["layer_height_mm"]),
            "candidate_budget": int(manifest["candidate_budget"]),
            "material_order_matched": bool(order_matched),
            "materials": [material.descriptor() for material in materials],
            "material_palette": [
                {
                    "directory_name": material.directory_name,
                    "name": material.name,
                    "estimated_rgb": (
                        [int(value) for value in material.estimated_rgb]
                        if material.estimated_rgb is not None
                        else None
                    ),
                }
                for material in materials
            ],
            "canonical_materials": [
                {
                    "directory_name": material["directory_name"],
                    "name": material["name"],
                    "E": material["E"],
                    "k": material["k"],
                    "C0_white": material["C0_white"],
                }
                for material in canonical
            ],
        })

        cached = _CATALOG_CACHE.get(key)
        if cached is not None:
            meta.update(cached)
            meta["cache_hit"] = True
            meta["ok"] = True
        else:
            started = time.perf_counter()
            result, timings = cb.build_from_manifest(manifest, lab_mode="opencv")
            build_seconds = time.perf_counter() - started
            out_dir = os.path.join("/tmp/integration_catalog", key)
            os.makedirs(out_dir, exist_ok=True)
            paths = {
                "srgb": os.path.join(out_dir, "candidate_srgb.u8"),
                "lab": os.path.join(out_dir, "candidate_lab.f64"),
                "recipes": os.path.join(out_dir, "candidate_recipes.i32"),
                "min_counts": os.path.join(out_dir, "min_counts.i16"),
                "reachable": os.path.join(out_dir, "max_reachable.u8"),
            }
            result.score_srgb.astype(np.uint8).tofile(paths["srgb"])
            result.score_lab.astype("<f8").tofile(paths["lab"])
            result.print_recipes.astype("<i4").tofile(paths["recipes"])
            result.minimum_actual_layer_counts.astype("<i2").tofile(paths["min_counts"])
            result.max_layer_reachable.astype(np.uint8).tofile(paths["reachable"])
            rows = int(result.score_srgb.shape[0])
            array_sha256 = {
                "score_srgb": hashlib.sha256(result.score_srgb.tobytes()).hexdigest(),
                "score_lab": hashlib.sha256(result.score_lab.tobytes()).hexdigest(),
                "print_recipes_canonical": hashlib.sha256(result.print_recipes.tobytes()).hexdigest(),
                "minimum_actual_layer_counts": hashlib.sha256(
                    result.minimum_actual_layer_counts.tobytes()
                ).hexdigest(),
                "max_layer_reachable": hashlib.sha256(
                    result.max_layer_reachable.astype(np.uint8).tobytes()
                ).hexdigest(),
            }
            digest = hashlib.sha256()
            digest.update(str(rows).encode("ascii"))
            for array in (
                result.score_srgb,
                result.score_lab,
                result.print_recipes,
                result.minimum_actual_layer_counts,
                result.max_layer_reachable.astype(np.uint8),
            ):
                digest.update(np.ascontiguousarray(array).tobytes())
            cached = {
                "rows": rows,
                "rows_before_dedup": int(result.metadata["candidate_count_before_dedup"]),
                "array_sha256": array_sha256,
                "catalog_hash": digest.hexdigest(),
                "build_seconds": build_seconds,
                "layers": timings.layers,
                "dedup_seconds": timings.dedup_seconds,
                "lab_seconds": timings.lab_seconds,
                "output_dir": out_dir,
                "paths": paths,
                "recipes_width": int(result.print_recipes.shape[1]),
                "source": "project",
            }
            _CATALOG_CACHE[key] = cached
            meta.update(cached)
            meta["cache_hit"] = False
            meta["ok"] = True
            del result, timings
    except Exception as error:
        meta.update({
            "ok": False,
            "source": "project",
            "fallback": "saved",
            "reason": f"{type(error).__name__}: {error}",
            "traceback": traceback.format_exc()[-4000:],
        })
else:
    meta.update({
        "ok": True,
        "source": "saved",
        "key": "saved:43345",
        "descriptor_hash": saved_hash,
        "descriptor_match_saved": None,
        "cache_hit": True,
    })

__catalog_meta_json = json.dumps(meta)
__catalog_meta_json
`;

async function buildProjectCatalog(config, run) {
  const pyodide = state.pyodide;
  await ensureCatalogBuilder();
  if (!state.materialsBytes) throw new Error("project materials are missing");
  pyodide.FS.writeFile("/tmp/lumina_materials.zip", state.materialsBytes);
  pyodide.globals.set("CATALOG_CONFIG", JSON.stringify({
    catalog_source: "project",
    selected_material_directories: config.selectedMaterialDirectories,
    min_layers: config.minCap,
    max_layers: config.maxCap,
    layer_height_mm: config.project?.settings?.layerHeightMm || 0.08,
    backing_index: config.backingIndex,
    candidate_budget: 1048576,
  }));
  pyodide.globals.set(
    "SAVED_DESCRIPTOR_HASH",
    state.savedCatalogInfo?.descriptor_hash || "",
  );
  progress("catalog: building project catalog (Beer-Lambert + OpenCV Lab)…");
  const heapBefore = pyodide._module ? pyodide._module.HEAPU8.length : null;
  const started = now();
  const raw = await pyodide.runPythonAsync(CATALOG_PIPELINE);
  const wallMs = now() - started;
  const heapAfter = pyodide._module ? pyodide._module.HEAPU8.length : null;
  const meta = JSON.parse(raw);
  meta.wall_ms = wallMs;
  meta.heap_before_bytes = heapBefore;
  meta.heap_after_bytes = heapAfter;
  meta.heap_growth_bytes = heapBefore == null || heapAfter == null ? null : heapAfter - heapBefore;
  run.catalog_build_ms = meta.cache_hit ? null : meta.wall_ms;
  run.catalog_total_ms = wallMs;
  run.catalog_heap_before_bytes = heapBefore;
  run.catalog_heap_after_bytes = heapAfter;
  if (!meta.ok) return meta;

  const cached = state.projectCatalogs.get(meta.key);
  if (cached) {
    meta.arrays = cached.arrays;
    return meta;
  }
  const paths = meta.paths;
  const arrays = {
    srgb: pyodide.FS.readFile(paths.srgb).slice(),
    lab: pyodide.FS.readFile(paths.lab).slice(),
    recipes: pyodide.FS.readFile(paths.recipes).slice(),
    minCounts: pyodide.FS.readFile(paths.min_counts).slice(),
    reachable: pyodide.FS.readFile(paths.reachable).slice(),
  };
  const rows = arrays.lab.byteLength / 24;
  const srgb = new Uint8Array(arrays.srgb);
  const lab = new Float64Array(arrays.lab.buffer, arrays.lab.byteOffset, arrays.lab.byteLength / 8);
  const recipes = new Int32Array(arrays.recipes.buffer, arrays.recipes.byteOffset, arrays.recipes.byteLength / 4);
  const minCounts = new Int16Array(arrays.minCounts.buffer, arrays.minCounts.byteOffset, arrays.minCounts.byteLength / 2);
  const reachable = new Uint8Array(arrays.reachable);
  if (srgb.length !== rows * 3 || minCounts.length !== rows || reachable.length !== rows) {
    throw new Error("project catalog array length mismatch");
  }
  if (recipes.length !== rows * meta.recipes_width) {
    throw new Error("project catalog recipe length mismatch");
  }
  meta.rows = rows;
  meta.arrays = { srgb, lab, recipes, minCounts, reachable };
  state.projectCatalogs.set(meta.key, { meta, arrays: meta.arrays });
  return meta;
}

async function selectCatalog(config, run) {
  if (config.catalogSource === "project") {
    const materialCount = config.selectedMaterialDirectories.length;
    let meta = null;
    let failure = null;
    try {
      meta = await buildProjectCatalog(config, run);
    } catch (error) {
      failure = String(error && error.message ? error.message : error);
    }
    if (meta && meta.ok) return meta;
    const reason = meta ? (meta.reason || "unknown error") : failure;
    // The saved catalog is a 4-material fixture. Falling back to it for a
    // 6/8-material project only produces a misleading "no 5-layer recipes"
    // error later, so multi-color projects fail with the real cause.
    if (materialCount !== 4) {
      throw new Error(`Project catalog failed for ${materialCount} materials: ${reason}`);
    }
    progress(`project catalog unavailable: ${reason}; falling back to saved catalog`);
    const saved = await ensureSavedCatalog(run);
    return {
      ...saved,
      source: "saved-fallback",
      fallback_reason: reason,
      descriptor_match_saved: false,
      project_descriptor_hash: meta?.descriptor_hash || null,
    };
  }
  const saved = await ensureSavedCatalog(run);
  return { ...saved, source: "saved", descriptor_match_saved: null };
}

function configureCatalog(catalog) {
  const key = catalog.key;
  if (state.catalogBuffers && state.catalogBuffers.key === key) return state.catalogBuffers;
  const { exports } = state.wasm;
  const { alloc_bytes, dealloc_bytes } = exports;
  if (state.catalogBuffers) {
    const old = state.catalogBuffers;
    dealloc_bytes(old.ptr.candidate, old.sizes.candidate);
    dealloc_bytes(old.ptr.minCounts, old.sizes.minCounts);
    dealloc_bytes(old.ptr.reachable, old.sizes.reachable);
  }
  const { lab, minCounts, reachable } = catalog.arrays;
  const sizes = {
    candidate: lab.byteLength,
    minCounts: minCounts.byteLength,
    reachable: reachable.byteLength,
  };
  const ptr = {
    candidate: alloc_bytes(sizes.candidate),
    minCounts: alloc_bytes(sizes.minCounts),
    reachable: alloc_bytes(sizes.reachable),
  };
  for (const [name, value] of Object.entries(ptr)) {
    if (!value) throw new Error(`WASM catalog allocation failed: ${name}`);
  }
  const { memory } = exports;
  new Float64Array(memory.buffer, ptr.candidate, lab.length).set(lab);
  new Int16Array(memory.buffer, ptr.minCounts, minCounts.length).set(minCounts);
  new Uint8Array(memory.buffer, ptr.reachable, reachable.length).set(reachable);
  state.catalogBuffers = {
    key,
    candidateCount: lab.length / 3,
    ptr,
    sizes,
  };
  return state.catalogBuffers;
}

function buildMeshRecipes(catalog, bestIndices, config, targetCount) {
  if (catalog.source !== "project") return null;
  const colorLayers = config.colorLayers;
  const capOffset = colorLayers - config.minCap;
  if (capOffset < 0 || capOffset >= config.capCount) return null;
  const { recipes, minCounts } = catalog.arrays;
  const width = catalog.recipes_width;
  const dynamicOrder = catalog.dynamic_order;
  if (!Array.isArray(dynamicOrder) || dynamicOrder.length === 0) {
    throw new Error("project catalog dynamic order is missing");
  }
  const output = new Int32Array(targetCount * colorLayers);
  for (let target = 0; target < targetCount; target++) {
    const candidate = bestIndices[target * config.capCount + capOffset];
    if (!Number.isInteger(candidate) || candidate < 0 || candidate >= catalog.rows) {
      throw new Error(`target ${target} has invalid candidate ${candidate}`);
    }
    const actualCount = minCounts[candidate];
    if (actualCount !== colorLayers) {
      throw new Error(`target ${target} needs ${actualCount} layers; mesh expects ${colorLayers}`);
    }
    const start = candidate * width + (width - actualCount);
    for (let layer = 0; layer < colorLayers; layer++) {
      const canonical = recipes[start + (actualCount - 1 - layer)];
      output[target * colorLayers + layer] = dynamicOrder[canonical];
    }
  }
  return output;
}

function configureSearch(config, targetCount) {
  const key = `${targetCount}:${config.minCap}:${config.maxCap}`;
  if (state.search && state.search.key === key) return state.search;

  const { exports } = state.wasm;
  const { alloc_bytes, dealloc_bytes } = exports;
  if (state.search) {
    const old = state.search;
    dealloc_bytes(old.ptr.targetPipeline, old.sizes.target);
    dealloc_bytes(old.ptr.indices, old.sizes.indices);
    dealloc_bytes(old.ptr.values, old.sizes.indices);
    dealloc_bytes(old.ptr.fixed, old.sizes.fixed);
  }

  const capCount = config.capCount;
  const sizes = {
    target: targetCount * 3 * 8,
    indices: targetCount * capCount * 8,
    fixed: targetCount * 8,
  };
  const ptr = {
    targetPipeline: alloc_bytes(sizes.target),
    indices: alloc_bytes(sizes.indices),
    values: alloc_bytes(sizes.indices),
    fixed: alloc_bytes(sizes.fixed),
  };
  for (const [name, value] of Object.entries(ptr)) {
    if (!value) throw new Error(`WASM search allocation failed: ${name}`);
  }
  state.search = {
    key,
    targetCount,
    capCount,
    minCap: config.minCap,
    maxCap: config.maxCap,
    ptr,
    sizes,
  };
  return state.search;
}

function searchWithWasm(targetLab, config, catalog, targetCount) {
  const { exports } = state.wasm;
  const { memory, search } = exports;
  const buffers = configureCatalog(catalog);
  const s = configureSearch(config, targetCount);
  if (targetLab.length !== s.targetCount * 3) {
    throw new Error(`target lab length ${targetLab.length}, expected ${s.targetCount * 3}`);
  }
  new Float64Array(memory.buffer, s.ptr.targetPipeline, s.targetCount * 3).set(targetLab);
  const start = now();
  search(
    s.ptr.targetPipeline,
    s.targetCount,
    buffers.ptr.candidate,
    buffers.candidateCount,
    buffers.ptr.minCounts,
    buffers.ptr.reachable,
    s.minCap,
    s.maxCap,
    s.ptr.indices,
    s.ptr.values,
    s.ptr.fixed,
  );
  const elapsed = now() - start;
  const indices = new BigInt64Array(memory.buffer, s.ptr.indices, s.targetCount * s.capCount);
  const values = new Float64Array(memory.buffer, s.ptr.values, s.targetCount * s.capCount);
  const fixed = new Float64Array(memory.buffer, s.ptr.fixed, s.targetCount);
  return {
    indices: Array.from(indices, Number),
    values: Array.from(values),
    fixed: Array.from(fixed),
    elapsed_ms: elapsed,
    memory_bytes: memory.buffer.byteLength,
    target_count: s.targetCount,
    cap_count: s.capCount,
    min_cap: s.minCap,
    max_cap: s.maxCap,
  };
}

function compareWithExpected(actual, data) {
  const count = actual.indices.length;
  let indexMismatch = 0;
  let valueMismatch = 0;
  let maxValueDiff = 0;
  let maxFixedDiff = 0;
  for (let i = 0; i < count; i++) {
    if (actual.indices[i] !== Number(data.expectedIndices[i])) indexMismatch++;
    const a = actual.values[i];
    const e = data.expectedValues[i];
    if (Number.isFinite(a) && Number.isFinite(e)) {
      const diff = Math.abs(a - e);
      maxValueDiff = Math.max(maxValueDiff, diff);
      if (diff > 1e-12) valueMismatch++;
    } else if (a !== e) {
      valueMismatch++;
    }
  }
  for (let i = 0; i < actual.fixed.length; i++) {
    maxFixedDiff = Math.max(maxFixedDiff, Math.abs(actual.fixed[i] - data.expectedFixed[i]));
  }
  return {
    target_count: actual.target_count,
    cap_count: actual.cap_count,
    compared_values: count,
    index_mismatch: indexMismatch,
    value_mismatch: valueMismatch,
    max_value_diff: maxValueDiff,
    max_fixed_diff: maxFixedDiff,
    passed: indexMismatch === 0 && valueMismatch === 0 && maxFixedDiff <= 1e-12,
    expected_first_index: Number(data.expectedIndices[0]),
    expected_first_value: data.expectedValues[0],
    actual_first_index: actual.indices[0],
    actual_first_value: actual.values[0],
  };
}

function compareSearches(pipeline, reference) {
  let indexMismatch = 0;
  let sumAbs = 0;
  let maxAbs = 0;
  let finite = 0;
  for (let i = 0; i < pipeline.indices.length; i++) {
    if (pipeline.indices[i] !== reference.indices[i]) indexMismatch++;
    const a = pipeline.values[i];
    const b = reference.values[i];
    if (Number.isFinite(a) && Number.isFinite(b)) {
      const diff = Math.abs(a - b);
      sumAbs += diff;
      maxAbs = Math.max(maxAbs, diff);
      finite++;
    }
  }
  return {
    index_mismatch: indexMismatch,
    compared_values: pipeline.indices.length,
    mean_abs_delta_e: finite ? sumAbs / finite : null,
    max_abs_delta_e: finite ? maxAbs : null,
  };
}

function nearestPaletteDistance(a, b) {
  const distance = (p, q) => {
    const dr = p[0] - q[0];
    const dg = p[1] - q[1];
    const db = p[2] - q[2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };
  const directed = (from, to) => {
    let max = 0;
    let sum = 0;
    for (const p of from) {
      let best = Infinity;
      for (const q of to) best = Math.min(best, distance(p, q));
      max = Math.max(max, best);
      sum += best;
    }
    return { max, mean: sum / from.length };
  };
  const forward = directed(a, b);
  const reverse = directed(b, a);
  let exact = 0;
  let maxIndexDiff = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i][0] - b[i][0]) + Math.abs(a[i][1] - b[i][1]) + Math.abs(a[i][2] - b[i][2]);
    if (d === 0) exact++;
    maxIndexDiff = Math.max(maxIndexDiff, d);
  }
  return {
    computed_to_reference_max: forward.max,
    computed_to_reference_mean: forward.mean,
    reference_to_computed_max: reverse.max,
    reference_to_computed_mean: reverse.mean,
    exact_index_matches: exact,
    max_index_sum_abs_diff: maxIndexDiff,
  };
}

function maxAbsLabDifference(a, b) {
  let max = 0;
  const n = Math.min(a.length, b.length / 3);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      max = Math.max(max, Math.abs(a[i][c] - b[i * 3 + c]));
    }
  }
  return max;
}

function resourceSummary() {
  const origin = self.location.origin;
  return performance.getEntriesByType("resource")
    .filter((entry) => entry.name.startsWith(origin))
    .map((entry) => ({
      path: new URL(entry.name).pathname,
      transfer_bytes: entry.transferSize,
      encoded_bytes: entry.encodedBodySize,
      duration_ms: Math.round(entry.duration * 100) / 100,
    }));
}

const PYTHON_PIPELINE = `
import cv2, numpy as np, json, time
from PIL import Image
from core.pipeline.processing_ops.raster_scale import HIGH_FIDELITY_PIXEL_SCALE_MM
from local_lut_bridge import get_lut_runtime, match_centers
from local_pipeline import (
    downsample_grid,
    load_high_fidelity_raster,
    run_browser_high_fidelity_raster,
)

cfg = json.loads(PIPELINE_CONFIG)
raw = open("/tmp/bridge_input.png", "rb").read()
quantize_colors = int(cfg["quantize_colors"])
preview_w = int(cfg["preview_max_width"])
preview_h = int(cfg["preview_max_height"])

lut_rgb = None
lut_stacks = None
lut_runtime = None
if cfg.get("catalog_source") == "lut":
    # Quantization and matching share the bridge's filtered runtime rows and
    # KDTree, the same tables LuminaImageProcessor loads for this LUT.
    lut_runtime = get_lut_runtime(cfg["lut_handle"])
    lut_rgb = lut_runtime.rgb
    lut_stacks = lut_runtime.stacks
    if lut_rgb.shape[0] != lut_stacks.shape[0]:
        raise ValueError("LUT RGB and recipe rows disagree")

catalog_lab = None
if cfg.get("dynamic_range_target_lab"):
    catalog_lab = np.fromfile(
        cfg["dynamic_range_target_lab"],
        dtype=np.float64,
    ).reshape(-1, 3)

palette_source = cfg["palette_source"]
use_lut_constrained = bool(cfg.get("use_lut_constrained"))
hue_weight = 0.0 if use_lut_constrained else float(cfg.get("hue_weight") or 0.0)
chroma_gate = float(cfg.get("chroma_gate") or 0.0)
lut_indices = None
lut_recipes = None
if palette_source == "reference":
    prepared = load_high_fidelity_raster(
        raw,
        target_width_mm=float(cfg["target_width_mm"]),
        auto_dynamic_range=bool(cfg["auto_dynamic_range"]),
        lut_rgb=lut_rgb,
        catalog_lab=catalog_lab,
    )
    rgb = prepared["rgb"]
    th, tw = rgb.shape[:2]
    centers_u8 = np.asarray(
        json.loads(PIPELINE_REFERENCE_SRGB),
        dtype=np.uint8,
    ).reshape(-1, 3)
    centers_lab = np.asarray(
        json.loads(PIPELINE_REFERENCE_LAB),
        dtype=np.float64,
    ).reshape(-1, 3)
    if centers_u8.shape[0] != quantize_colors:
        raise ValueError("reference palette size does not match quantize_colors")
    chunk = int(cfg["label_chunk"])
    pixels_rgb = rgb.reshape(-1, 3).astype(np.float32)
    centers_f32 = centers_u8.astype(np.float32)
    labels = np.empty(pixels_rgb.shape[0], dtype=np.int16)
    for start in range(0, pixels_rgb.shape[0], chunk):
        block = pixels_rgb[start:start + chunk]
        distance = np.sum(
            (block[:, None, :] - centers_f32[None, :, :]) ** 2,
            axis=2,
        )
        labels[start:start + chunk] = np.argmin(distance, axis=1).astype(np.int16)
    mesh_lab = cv2.cvtColor(
        rgb.astype(np.float32) / 255.0,
        cv2.COLOR_RGB2LAB,
    ).reshape(-1, 3).astype(np.float64)
    mesh_labels = np.empty(mesh_lab.shape[0], dtype=np.int16)
    for start in range(0, mesh_lab.shape[0], chunk):
        block = mesh_lab[start:start + chunk]
        distance = np.sum(
            (block[:, None, :] - centers_lab[None, :, :]) ** 2,
            axis=2,
        )
        mesh_labels[start:start + chunk] = np.argmin(distance, axis=1).astype(np.int16)
    labels = labels.reshape(th, tw)
    mesh_labels = mesh_labels.reshape(th, tw)
    mask_solid = prepared["mask_solid"]
    preview_labels = downsample_grid(labels, preview_w, preview_h)
    preview_mask_solid = downsample_grid(mask_solid, preview_w, preview_h)
    preview_rgb = downsample_grid(rgb, preview_w, preview_h)
    preview_counts = np.bincount(
        preview_labels.reshape(-1),
        minlength=centers_u8.shape[0],
    ).astype(np.int64)
    mesh_counts = np.bincount(
        mesh_labels.reshape(-1),
        minlength=centers_u8.shape[0],
    ).astype(np.int64)
    palette = centers_u8
    dynamic_range = prepared["dynamic_range"]
    timings = dict(prepared["timings"])
    source_size = prepared["source_size"]
else:
    analyzed = run_browser_high_fidelity_raster(
        raw,
        target_width_mm=float(cfg["target_width_mm"]),
        quantize_colors=quantize_colors,
        auto_dynamic_range=bool(cfg["auto_dynamic_range"]),
        lut_rgb=lut_rgb,
        lut_lab=None if lut_runtime is None else lut_runtime.lut_lab,
        lut_tree=None if lut_runtime is None else lut_runtime.kdtree,
        use_lut_constrained=use_lut_constrained,
        catalog_lab=catalog_lab,
        preview_max_width=preview_w,
        preview_max_height=preview_h,
        palette_scope="all" if cfg.get("catalog_source") == "lut" else "visible",
    )
    rgb = analyzed["rgb"]
    th, tw = rgb.shape[:2]
    palette = analyzed["palette"]
    if palette.shape[0] > quantize_colors:
        raise ValueError("The visible palette exceeds the requested quantize budget")
    preview_labels = analyzed["preview_labels"]
    mesh_labels = analyzed["labels"]
    preview_rgb = analyzed["preview_rgb"]
    mask_solid = analyzed["mask_solid"]
    preview_mask_solid = analyzed["preview_mask_solid"]
    preview_counts = np.bincount(
        preview_labels.reshape(-1),
        minlength=palette.shape[0],
    ).astype(np.int64)
    mesh_counts = np.bincount(
        mesh_labels.reshape(-1),
        minlength=palette.shape[0],
    ).astype(np.int64)
    centers_lab = cv2.cvtColor(
        (palette.astype(np.float32) / 255.0).reshape(-1, 1, 3),
        cv2.COLOR_RGB2LAB,
    ).reshape(-1, 3).astype(np.float64)
    dynamic_range = analyzed["dynamic_range"]
    timings = dict(analyzed["timings"])
    source_size = analyzed["source_size"]
    if cfg.get("catalog_source") == "lut":
        lut_indices = match_centers(
            cfg["lut_handle"],
            palette,
            hue_weight=hue_weight,
            chroma_gate=chroma_gate,
            use_lut_constrained=use_lut_constrained,
        )
        lut_recipes = lut_stacks[lut_indices].tolist()

if not np.any(mask_solid):
    raise ValueError("The image has no printable pixels after transparency masking")

with open("/tmp/bridge_preview.rgb", "wb") as handle:
    handle.write(np.ascontiguousarray(preview_rgb, dtype=np.uint8).tobytes())
with open("/tmp/bridge_mesh_preview.rgb", "wb") as handle:
    handle.write(np.ascontiguousarray(rgb, dtype=np.uint8).tobytes())
with open("/tmp/bridge_preview_labels.i16", "wb") as handle:
    handle.write(np.ascontiguousarray(preview_labels, dtype=np.int16).tobytes())
with open("/tmp/bridge_mesh_labels.i16", "wb") as handle:
    handle.write(np.ascontiguousarray(mesh_labels, dtype=np.int16).tobytes())
with open("/tmp/bridge_preview_air.u8", "wb") as handle:
    handle.write(np.ascontiguousarray(~preview_mask_solid, dtype=np.uint8).tobytes())
with open("/tmp/bridge_mesh_air.u8", "wb") as handle:
    handle.write(np.ascontiguousarray(~mask_solid, dtype=np.uint8).tobytes())

json.dumps({
    "preview_shape": [int(preview_labels.shape[0]), int(preview_labels.shape[1])],
    "mesh_shape": [int(th), int(tw)],
    "full_shape": [int(source_size[0]), int(source_size[1])],
    "target_size_mm": [
        round(float(tw) * HIGH_FIDELITY_PIXEL_SCALE_MM, 6),
        round(float(th) * HIGH_FIDELITY_PIXEL_SCALE_MM, 6),
    ],
    "pixel_scale_mm": HIGH_FIDELITY_PIXEL_SCALE_MM,
    "dynamic_range": dynamic_range,
    "timings": timings,
    "centers_srgb": palette.tolist(),
    "centers_lab": centers_lab.tolist(),
    "lut_indices": None if lut_indices is None else lut_indices.tolist(),
    "lut_recipes": lut_recipes,
    "preview_cluster_counts": preview_counts.tolist(),
    "mesh_cluster_counts": mesh_counts.tolist(),
    "palette_source": palette_source,
    "cv2_version": cv2.__version__,
    "numpy_version": np.__version__,
    "pillow_version": Image.__version__,
})
`;

const LOCAL_CLEANUP_PIPELINE = `
import json, numpy as np
from local_algorithms import cleanup_label_grid

cfg = json.loads(CLEANUP_CONFIG)
recipes = None
if cfg.get("recipes"):
    recipes = np.fromfile(cfg["recipes"], dtype=np.int32)

preview_labels, preview_replaced = cleanup_label_grid(
    np.fromfile(cfg["preview_labels"], dtype=np.int16),
    int(cfg["preview_width"]),
    int(cfg["preview_height"]),
    recipes,
    int(cfg["color_layers"]),
    int(cfg["target_count"]),
    air_mask=np.fromfile(cfg["preview_air"], dtype=np.uint8).astype(bool),
)
mesh_labels, mesh_replaced = cleanup_label_grid(
    np.fromfile(cfg["mesh_labels"], dtype=np.int16),
    int(cfg["mesh_width"]),
    int(cfg["mesh_height"]),
    recipes,
    int(cfg["color_layers"]),
    int(cfg["target_count"]),
    air_mask=np.fromfile(cfg["mesh_air"], dtype=np.uint8).astype(bool),
)
preview_labels.tofile(cfg["preview_output"])
mesh_labels.tofile(cfg["mesh_output"])
json.dumps({
    "preview_isolated": int(preview_replaced),
    "preview_replaced": int(preview_replaced),
    "isolated": int(mesh_replaced),
    "replaced": int(mesh_replaced),
})
`;

const FULLRES_PIPELINE = `
import cv2, numpy as np, json, time, hashlib

cfg = json.loads(FULLRES_CONFIG)
centers = np.asarray(json.loads(FULLRES_CENTERS), dtype=np.uint8).reshape(-1, 3)
centers_f32 = centers.astype(np.float32)
raw = open("/tmp/bridge_input.png", "rb").read()

t = time.perf_counter()
bgr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
if bgr is None:
    raise ValueError("cv2.imdecode returned None")
rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
decode_ms = (time.perf_counter() - t) * 1000.0
h, w = rgb.shape[:2]
pixels = np.ascontiguousarray(rgb.reshape(-1, 3), dtype=np.float32)

t = time.perf_counter()
chunk = int(cfg["label_chunk"])
centers_sq = np.sum(centers_f32 * centers_f32, axis=1)
labels = np.empty(pixels.shape[0], dtype=np.uint8)
for start in range(0, pixels.shape[0], chunk):
    block = pixels[start:start + chunk]
    d = (
        np.sum(block * block, axis=1)[:, None]
        - 2.0 * (block @ centers_f32.T)
        + centers_sq[None, :]
    )
    labels[start:start + chunk] = np.argmin(d, axis=1).astype(np.uint8)
label_ms = (time.perf_counter() - t) * 1000.0

t = time.perf_counter()
sha256 = hashlib.sha256(labels.tobytes()).hexdigest()
checksum_ms = (time.perf_counter() - t) * 1000.0

sample_count = min(int(cfg["sample_count"]), int(labels.shape[0]))
rng = np.random.default_rng(int(cfg["seed"]))
sample_idx = rng.choice(labels.shape[0], size=sample_count, replace=False)
sample_rgb = rgb.reshape(-1, 3)[sample_idx].tolist()
sample_labels = labels[sample_idx].tolist()

with open("/tmp/bridge_full_labels.u8", "wb") as f:
    f.write(labels.tobytes())

json.dumps({
    "shape": [int(h), int(w)],
    "pixel_count": int(labels.shape[0]),
    "center_count": int(centers.shape[0]),
    "decode_ms": round(decode_ms, 2),
    "label_ms": round(label_ms, 2),
    "checksum_ms": round(checksum_ms, 2),
    "sha256": sha256,
    "label_chunk": chunk,
    "sample_count": sample_count,
    "sample_rgb": sample_rgb,
    "sample_labels": sample_labels,
    "cv2_version": cv2.__version__,
    "numpy_version": np.__version__,
})
`;

const FATCAT_COMPOSE = `
import json, time
import fatcat_metadata as fatcat

project_request = json.loads(FATCAT_PROJECT_REQUEST)
model_request = json.loads(FATCAT_MODEL_REQUEST)
layer_ranges = json.loads(FATCAT_LAYER_RANGES)

started = time.perf_counter()
settings = fatcat.compose_project_settings(project_request)
composed = time.perf_counter()
project = settings["project_settings"]
defaults = settings["metadata_defaults"]

model_request["identify_id"] = defaults["identify_id"]
model_request["active_material_count"] = len(project["filament_settings_id"])
model_request["plate"]["bed_type"] = defaults["plate_value"]
plate_summary = model_request["component_inputs"].get("plate_summary")
if plate_summary is not None:
    plate_summary["filament_colors"] = project["filament_colour"]
    plate_summary["nozzle_diameter"] = project["nozzle_diameter"]
    plate_summary["layer_height"] = project["layer_height"]
    plate_summary["bed_type"] = defaults["plate_value"]

description = fatcat.compose_model_metadata(project, model_request)
described = time.perf_counter()
layer_xml = fatcat.serialize_layer_config_ranges(
    json.dumps(layer_ranges, ensure_ascii=False, separators=(",", ":")),
    float(project["layer_height"]),
)
serialized = time.perf_counter()

parts = []
for part in description.get("parts", []):
    if part.get("path") == "Metadata/layer_config_ranges.xml":
        continue
    parts.append({
        "path": part["path"],
        "media_type": part.get("media_type") or "text/xml",
        "content": part["content"],
    })
parts.append({
    "path": "Metadata/layer_config_ranges.xml",
    "media_type": "text/xml",
    "content": layer_xml,
})

result = {
    "fatcat_version": fatcat.__version__,
    "source_revision": fatcat.__source_revision__,
    "parts": parts,
    "root_model": description.get("root_model") or {},
    "layer_ranges_xml": layer_xml,
    "layer_ranges_generated_equal": True,
    "project_keys": len(project),
    "filament_colour": project["filament_colour"],
    "filament_settings_id": project["filament_settings_id"],
    "timings_ms": {
        "compose_project_settings": round((composed - started) * 1000.0, 1),
        "compose_model_metadata": round((described - composed) * 1000.0, 1),
        "serialize_layer_config_ranges": round((serialized - described) * 1000.0, 1),
        "total": round((serialized - started) * 1000.0, 1),
    },
}
json.dumps(result)
`;

const FATCAT_EXTRAS = `
import base64, io, json, sys
from pathlib import Path
sys.path.insert(0, "/tmp")
import make_thumbnails as mt
from PIL import Image

project = json.loads(FATCAT_PROJECT_REQUEST)
model = json.loads(FATCAT_MODEL_REQUEST)
layer = json.loads(FATCAT_LAYER_RANGES)
facts = json.loads(FATCAT_FACTS)
Path("/tmp/e2e-project-request.json").write_text(json.dumps(project, ensure_ascii=False))
Path("/tmp/e2e-model-request.json").write_text(json.dumps(model, ensure_ascii=False))
Path("/tmp/e2e-layer-ranges.json").write_text(json.dumps(layer, ensure_ascii=False))
facts_for_thumbs = {
    "bbox_min": facts["bbox_min"],
    "bbox_max": facts["bbox_max"],
    "objects": facts["objects"],
    "title": facts.get("title"),
}
preview = None
try:
    shape = facts.get("mesh_shape") or {}
    width = int(shape.get("width") or 0)
    height = int(shape.get("height") or 0)
    raw = Path("/tmp/bridge_mesh_preview.rgb").read_bytes()
    if width > 0 and height > 0 and len(raw) == width * height * 3:
        preview = Image.frombytes("RGB", (width, height), raw)
except Exception:
    preview = None
out = Path("/tmp/e2e-thumbs")
out.mkdir(parents=True, exist_ok=True)
colors = [item["colour"] for item in project["source_materials"]]
mt.draw_preview(out / "plate_1.png", facts_for_thumbs, colors, dark=False, grid=False, preview=preview)
mt.draw_preview(out / "plate_no_light_1.png", facts_for_thumbs, colors, dark=True, grid=False, preview=preview)
mt.draw_preview(out / "top_1.png", facts_for_thumbs, colors, dark=False, grid=True, preview=preview)
mt.draw_preview(out / "pick_1.png", facts_for_thumbs, colors, dark=True, grid=True, preview=preview)
plate = Image.open(out / "plate_1.png")
for name, size in (("thumbnail_3mf.png", 256), ("thumbnail_middle.png", 128), ("thumbnail_small.png", 64), ("plate_1_small.png", 128)):
    plate.resize((size, size), Image.Resampling.LANCZOS).save(out / name, format="PNG", optimize=True)
resources = {}
for role, name in {
    "plate_main": "plate_1.png",
    "plate_no_light": "plate_no_light_1.png",
    "top_preview": "top_1.png",
    "pick_preview": "pick_1.png",
    "thumbnail_package": "thumbnail_3mf.png",
    "thumbnail_middle": "thumbnail_middle.png",
    "thumbnail_small": "thumbnail_small.png",
    "plate_small": "plate_1_small.png",
}.items():
    resources[role] = base64.b64encode((out / name).read_bytes()).decode("ascii")
Path("/tmp/e2e-resources.json").write_text(json.dumps(resources))
source = open("/tmp/fatcat_compose.py", encoding="utf-8").read()
exec(compile(source, "/tmp/fatcat_compose.py", "exec"), {"__name__": "__main__"})
result = json.loads(Path("/tmp/e2e-fatcat-result.json").read_text(encoding="utf-8"))
json.dumps(result)
`;

async function ensureFatCatModules() {
  if (state.fatcatModules) return;
  const names = ["fatcat_compose.py", "tower_adapter.py", "wipe_tower_placement.py", "make_thumbnails.py"];
  const texts = await Promise.all(names.map(async (name) => {
    const response = await fetch(assetUrl(`vendor/fatcat/${name}`));
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    return response.text();
  }));
  for (let i = 0; i < names.length; i++) state.pyodide.FS.writeFile(`/tmp/${names[i]}`, texts[i]);
  state.fatcatModules = true;
}

async function ensureFatCat(run) {
  if (state.fatcatLoaded) return;
  const started = now();
  progress("FatCat: loading Pyodide wheel (Bambu A1 mini / PLA Basic)…");
  await state.pyodide.loadPackage(
    assetUrl("vendor/fatcat/fatcat_metadata-0.1.8-cp313-cp313-pyodide_2025_0_wasm32.whl"),
  );
  run.fatcat_load_ms = now() - started;
  state.fatcatLoaded = true;
}

async function computeFatCat(message) {
  const run = {};
  await ensureFatCat(run);
  await ensureFatCatModules();
  const pyodide = state.pyodide;
  pyodide.globals.set("FATCAT_PROJECT_REQUEST", JSON.stringify(message.request.project));
  pyodide.globals.set("FATCAT_MODEL_REQUEST", JSON.stringify(message.request.model));
  pyodide.globals.set("FATCAT_LAYER_RANGES", JSON.stringify(message.request.layer_ranges));
  pyodide.globals.set("FATCAT_FACTS", JSON.stringify(message.facts));
  const started = now();
  const raw = await pyodide.runPythonAsync(FATCAT_EXTRAS);
  const result = JSON.parse(raw);
  result.wall_ms = now() - started;
  result.load_ms = run.fatcat_load_ms ?? null;
  self.postMessage({
    type: "fatcat-result",
    runId: message.runId,
    requestKey: message.requestKey || null,
    projectRole: message.projectRole || null,
    result,
  });
}

async function computeFullRes(message) {
  const last = state.lastRun;
  if (!last || last.runKey !== message.runKey) {
    throw new Error("full-res palette is stale; run the pipeline again");
  }
  if (!state.pyodide) throw new Error("Pyodide is not initialised");
  const pyodide = state.pyodide;
  const started = now();
  pyodide.globals.set("FULLRES_CONFIG", JSON.stringify({
    label_chunk: 32768,
    sample_count: 2048,
    seed: 20261127,
  }));
  pyodide.globals.set("FULLRES_CENTERS", JSON.stringify(last.centersSrgb));
  const raw = await pyodide.runPythonAsync(FULLRES_PIPELINE);
  const result = JSON.parse(raw);
  const labels = pyodide.FS.readFile("/tmp/bridge_full_labels.u8").slice();
  if (labels.length !== result.pixel_count) throw new Error("full-res label length mismatch");

  const centers = last.centersSrgb;
  let sampleMismatch = 0;
  for (let s = 0; s < result.sample_rgb.length; s++) {
    const rgb = result.sample_rgb[s];
    let best = 0;
    let bestDistance = Infinity;
    for (let c = 0; c < centers.length; c++) {
      const dr = rgb[0] - centers[c][0];
      const dg = rgb[1] - centers[c][1];
      const db = rgb[2] - centers[c][2];
      const distance = dr * dr + dg * dg + db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = c;
      }
    }
    if (best !== result.sample_labels[s]) sampleMismatch++;
  }

  self.postMessage({
    type: "fullres-result",
    runId: message.runId,
    runKey: last.runKey,
    shape: { width: last.fullShape[1], height: last.fullShape[0] },
    labels,
    meta: {
      decode_ms: result.decode_ms,
      label_ms: result.label_ms,
      checksum_ms: result.checksum_ms,
      worker_total_ms: now() - started,
      sha256_python: result.sha256,
      sample_count: result.sample_count,
      sample_mismatch: sampleMismatch,
      label_chunk: result.label_chunk,
      center_count: result.center_count,
      pixel_count: result.pixel_count,
      cv2_version: result.cv2_version,
      numpy_version: result.numpy_version,
      wasm_memory_bytes: state.wasm ? state.wasm.exports.memory.buffer.byteLength : null,
    },
  }, [labels.buffer]);
}

async function runLocalCleanup(
  labels,
  previewShape,
  previewAir,
  meshLabels,
  meshShape,
  meshAir,
  recipes,
  config,
  targetCount,
) {
  const pyodide = state.pyodide;
  const started = now();
  pyodide.FS.writeFile(
    "/tmp/cleanup_preview_labels.i16",
    new Uint8Array(labels.buffer, labels.byteOffset, labels.byteLength),
  );
  pyodide.FS.writeFile(
    "/tmp/cleanup_mesh_labels.i16",
    new Uint8Array(meshLabels.buffer, meshLabels.byteOffset, meshLabels.byteLength),
  );
  pyodide.FS.writeFile("/tmp/cleanup_preview_air.u8", previewAir);
  pyodide.FS.writeFile("/tmp/cleanup_mesh_air.u8", meshAir);
  const hasRecipes =
    recipes != null &&
    Number.isFinite(Number(recipes.length)) &&
    recipes.length >= targetCount * config.colorLayers;
  if (hasRecipes) {
    pyodide.FS.writeFile(
      "/tmp/cleanup_recipes.i32",
      new Uint8Array(Int32Array.from(recipes).buffer),
    );
  }
  pyodide.globals.set("CLEANUP_CONFIG", JSON.stringify({
    preview_labels: "/tmp/cleanup_preview_labels.i16",
    mesh_labels: "/tmp/cleanup_mesh_labels.i16",
    preview_air: "/tmp/cleanup_preview_air.u8",
    mesh_air: "/tmp/cleanup_mesh_air.u8",
    // No usable recipe table means each label is its own one-layer stack,
    // matching the old stackIds=null fallback.
    recipes: hasRecipes ? "/tmp/cleanup_recipes.i32" : null,
    preview_width: previewShape.width,
    preview_height: previewShape.height,
    mesh_width: meshShape.width,
    mesh_height: meshShape.height,
    color_layers: config.colorLayers,
    target_count: targetCount,
    preview_output: "/tmp/cleanup_preview_labels_cleaned.i16",
    mesh_output: "/tmp/cleanup_mesh_labels_cleaned.i16",
  }));
  const raw = await pyodide.runPythonAsync(LOCAL_CLEANUP_PIPELINE);
  const stats = JSON.parse(raw);
  const previewLabels = readInt16File("/tmp/cleanup_preview_labels_cleaned.i16");
  const cleanedMeshLabels = readInt16File("/tmp/cleanup_mesh_labels_cleaned.i16");
  if (previewLabels.length !== previewShape.width * previewShape.height) {
    throw new Error("preview cleanup label length mismatch");
  }
  if (cleanedMeshLabels.length !== meshShape.width * meshShape.height) {
    throw new Error("mesh cleanup label length mismatch");
  }
  return {
    previewLabels,
    meshLabels: cleanedMeshLabels,
    stats: { ...stats, durationMs: now() - started },
  };
}

const LOCAL_LUT_PIPELINE = `
import json, time
import numpy as np

scipy_started = time.perf_counter()
import scipy.spatial
scipy_import_ms = (time.perf_counter() - scipy_started) * 1000.0

from local_lut_bridge import load_local_lut

result = load_local_lut(
    LUT_BRIDGE_PATH,
    require_runtime=LUT_BRIDGE_REQUIRE_RUNTIME,
)
result["scipy_import_ms"] = round(scipy_import_ms, 2)
if result.get("ok"):
    rgb = result.pop("_rgb", None)
    stacks = result.pop("_stacks", None)
    if rgb is not None:
        np.ascontiguousarray(rgb, dtype=np.uint8).tofile("/tmp/bridge_lut_rgb.u8")
    if stacks is not None:
        np.ascontiguousarray(stacks, dtype=np.int32).tofile("/tmp/bridge_lut_stacks.i32")
json.dumps(result)
`;

const LUT_OP_PIPELINE = `
import json
from pathlib import Path

from local_five_color import (
    LocalFiveColorError,
    local_five_color_base_colors,
    local_five_color_match,
    local_five_color_query,
    local_five_color_swatch,
)
from local_lut_bridge import (
    local_lut_compare,
    local_lut_details,
    local_lut_info,
    local_lut_merge,
    local_lut_smoke,
)

op = LUT_OP
files = json.loads(LUT_OP_FILES)
options = json.loads(LUT_OP_OPTIONS)

try:
    if op == "smoke":
        result = local_lut_smoke()
    elif op == "info":
        result = local_lut_info(files[0])
    elif op == "merge":
        result = local_lut_merge(
            files,
            int(options["primary_index"]),
            [int(index) for index in options["secondary_indices"]],
            float(options["dedup_threshold"]),
            options["output_dir"],
            [str(name) for name in options.get("source_names", [])] or None,
        )
        if result.get("ok"):
            result["file_path"] = str(
                Path(options["output_dir"]) / result["response"]["filename"]
            )
    elif op == "compare":
        result = local_lut_compare(
            files[0],
            files[1],
            int(options.get("top_n", 10)),
            options.get("name_a"),
            options.get("name_b"),
        )
    elif op == "details":
        result = local_lut_details(files[0], options.get("display_name"))
    elif op == "five-base":
        result = local_five_color_base_colors(
            files[0],
            str(options.get("display_name", "")),
            options.get("handle"),
        )
    elif op == "five-query":
        result = local_five_color_query(
            files[0],
            str(options.get("display_name", "")),
            [int(index) for index in options.get("selected_indices", [])],
            options.get("handle"),
        )
    elif op == "five-match":
        result = local_five_color_match(
            files[0],
            str(options.get("display_name", "")),
            str(options.get("target_hex", "")),
            int(options.get("neighborhood_radius", 2)),
            options.get("handle"),
        )
    elif op == "five-swatch":
        result = local_five_color_swatch(
            files[0],
            str(options.get("display_name", "")),
            list(options.get("recipes", [])),
            float(options.get("block_size_mm", 15.0)),
            float(options.get("gap_mm", 2.0)),
            int(options.get("cols", 0)),
            str(options.get("structure_mode", "Single-sided")),
            options["output_dir"],
            options.get("handle"),
        )
    else:
        result = {"ok": False, "code": "unknown-op", "message": f"Unknown LUT operation: {op}"}
except LocalFiveColorError as exc:
    result = {"ok": False, "code": exc.code, "message": str(exc)}

json.dumps(result)
`;

function safeLutFileName(fileName) {
  const base = String(fileName || "local-lut.npy").split(/[\\/]/).pop() || "local-lut.npy";
  return base.replace(/[\u0000-\u001f]/g, "_").slice(-180) || "local-lut.npy";
}

async function loadLutThroughBridge(message) {
  await ensurePyodide({});
  await ensurePythonModules();
  const pyodide = state.pyodide;
  const bytes = new Uint8Array(message.bytes);
  const fileName = safeLutFileName(message.fileName);
  pyodide.FS.mkdirTree("/tmp/lut");
  const path = `/tmp/lut/${fileName}`;
  pyodide.FS.writeFile(path, bytes);
  pyodide.globals.set("LUT_BRIDGE_PATH", path);
  pyodide.globals.set("LUT_BRIDGE_REQUIRE_RUNTIME", Boolean(message.requireRuntime));
  const raw = await pyodide.runPythonAsync(LOCAL_LUT_PIPELINE);
  const result = JSON.parse(raw);
  if (typeof result.scipy_import_ms === "number") {
    if (state.scipyImportColdMs == null) {
      state.scipyImportColdMs = result.scipy_import_ms;
    } else {
      state.scipyImportWarmMs = result.scipy_import_ms;
    }
  }
  let rgb = null;
  let stacks = null;
  if (result.ok) {
    if (result.has_rgb) {
      rgb = pyodide.FS.readFile("/tmp/bridge_lut_rgb.u8").slice();
    }
    if (result.has_stacks) {
      const rawStacks = pyodide.FS.readFile("/tmp/bridge_lut_stacks.i32").slice();
      stacks = new Int32Array(
        rawStacks.buffer,
        rawStacks.byteOffset,
        rawStacks.byteLength / Int32Array.BYTES_PER_ELEMENT,
      );
    }
  }
  delete result.has_rgb;
  delete result.has_stacks;
  const transfer = [];
  if (rgb) transfer.push(rgb.buffer);
  if (stacks) transfer.push(stacks.buffer);
  return { result: { ...result, rgb, stacks }, transfer };
}

async function loadLutOperationThroughBridge(message) {
  await ensurePyodide({});
  await ensurePythonModules();
  await ensureLutPackages();
  const pyodide = state.pyodide;
  const outputDirectory = "/tmp/lut-op/out";
  pyodide.FS.mkdirTree("/tmp/lut-op");
  pyodide.FS.mkdirTree(outputDirectory);
  const paths = [];
  for (const file of message.files || []) {
    const path = `/tmp/lut-op/${paths.length}-${safeLutFileName(file.fileName)}`;
    pyodide.FS.writeFile(path, new Uint8Array(file.bytes));
    paths.push(path);
  }
  pyodide.globals.set("LUT_OP", String(message.op || ""));
  pyodide.globals.set("LUT_OP_FILES", JSON.stringify(paths));
  pyodide.globals.set(
    "LUT_OP_OPTIONS",
    JSON.stringify({ ...(message.options || {}), output_dir: outputDirectory }),
  );
  const raw = await pyodide.runPythonAsync(LUT_OP_PIPELINE);
  const result = JSON.parse(raw);
  let fileBytes = null;
  if (typeof result.file_path === "string") {
    fileBytes = pyodide.FS.readFile(result.file_path).slice();
    delete result.file_path;
  }
  return { result, fileBytes };
}

async function runPipeline(runId, mode, rawConfig) {
  const run = {
    pyodide_init_ms: null,
    package_load_ms: null,
    wasm_load_ms: null,
    data_load_ms: null,
    image_fetch_ms: null,
    search_verify_ms: null,
  };
  const config = normalizeConfig(rawConfig);
  const isLut = config.catalogSource === "lut";
  if (isLut) {
    const lutColorMode = config.lutColorMode || "";
    const expectedSlots = /^4-Color/.test(lutColorMode)
      ? 4
      : /^5-Color/.test(lutColorMode)
        ? 5
        : /^6-Color/.test(lutColorMode)
          ? 6
          : /^8-Color/.test(lutColorMode)
            ? 8
            : 0;
    if (!expectedSlots) {
      throw new Error("local LUT generation supports 4-, 5-, 6- and 8-color lookup tables only");
    }
    if (
      !config.lutHandle ||
      !config.lutRgb ||
      !config.lutStacks ||
      config.lutSlotNames.length !== expectedSlots ||
      config.lutSlotColors.length !== expectedSlots ||
      config.lutLayerCount !== config.colorLayers ||
      config.lutRowCount <= 0 ||
      config.lutRgb.length !== config.lutRowCount * 3 ||
      config.lutStacks.length !== config.lutRowCount * config.lutLayerCount
    ) {
      throw new Error("legacy LUT input is incomplete or inconsistent");
    }
    if (!(config.lutBackingIndex >= 0 && config.lutBackingIndex < expectedSlots)) {
      throw new Error("legacy LUT backing index is outside the palette");
    }
  }
  if (config.paletteSource === "reference" && !config.referenceAllowed) {
    throw new Error("reference palette is not available for this project");
  }
  const canVerify = canCompareWithExpected(config);
  if (config.paletteSource === "reference" && !canVerify) {
    throw new Error("reference palette requires 48 colours and 5–10 layers");
  }

  const runStart = now();
  progress("initialising runtime…");
  await Promise.all([
    ensurePyodide(run),
    isLut ? Promise.resolve() : ensureAssets(run),
    ensureImage(config, run),
  ]);
  await ensurePythonModules();
  if (!isLut) await ensureMaterials(config, run);

  progress(
    isLut
      ? "catalog: loading legacy LUT recipes…"
      : "catalog: resolving project material descriptors…",
  );
  const catalog = isLut ? null : await selectCatalog(config, run);

  const pyodide = state.pyodide;
  const pyStart = now();
  pyodide.FS.writeFile("/tmp/bridge_input.png", state.imageBytes);
  // Auto dynamic range targets the L* range the catalog can actually print:
  // the same role the backend material-archive branch gives the solver
  // cache's achieved Lab centers. Local jobs build a catalog for exactly the
  // selected palette and layer count, so these rows are the reachable set for
  // this job rather than a persisted legacy cache. The LUT path lets Python
  // compute its target from the same float-RGB conversion as load_lut().
  let dynamicRangeTargetLab = null;
  if (config.autoDynamicRange && catalog && catalog.arrays && catalog.arrays.lab) {
    const lab = catalog.arrays.lab;
    pyodide.FS.writeFile(
      "/tmp/dynamic_range_target_lab.f64",
      new Uint8Array(lab.buffer, lab.byteOffset, lab.byteLength),
    );
    dynamicRangeTargetLab = "/tmp/dynamic_range_target_lab.f64";
  }
  pyodide.globals.set("PIPELINE_CONFIG", JSON.stringify({
    preview_max_width: config.previewMaxWidth,
    preview_max_height: config.previewMaxHeight,
    target_width_mm: config.targetWidthMm,
    quantize_colors: config.quantizeColors,
    palette_source: config.paletteSource,
    catalog_source: config.catalogSource,
    label_chunk: config.labelChunk,
    auto_dynamic_range: config.autoDynamicRange,
    use_lut_constrained: isLut && config.useLutConstrained,
    hue_weight: isLut ? config.hueWeight : 0,
    chroma_gate: isLut ? config.chromaGate : 0,
    dynamic_range_target_lab: dynamicRangeTargetLab,
    lut_handle: config.lutHandle,
    lut_layer_count: config.lutLayerCount,
  }));
  if (!isLut) {
    pyodide.globals.set("PIPELINE_REFERENCE_SRGB", JSON.stringify(Array.from(state.reference.targetSrgb)));
    pyodide.globals.set("PIPELINE_REFERENCE_LAB", JSON.stringify(Array.from(state.reference.targetLab)));
  }
  progress(`Pyodide: decode → ${config.autoDynamicRange ? "auto dynamic range → " : ""}10 px/mm target grid → ${config.paletteSource === "reference" ? "reference palette" : "shared high-fidelity palette"} → target-resolution mesh labels`);
  const rawResult = await pyodide.runPythonAsync(PYTHON_PIPELINE);
  const pythonMs = now() - pyStart;
  const result = JSON.parse(rawResult);

  const sourceRgb = pyodide.FS.readFile("/tmp/bridge_preview.rgb").slice();
  let labels = readInt16File("/tmp/bridge_preview_labels.i16");
  let meshLabels = readInt16File("/tmp/bridge_mesh_labels.i16");
  const previewAir = pyodide.FS.readFile("/tmp/bridge_preview_air.u8").slice();
  const meshAir = pyodide.FS.readFile("/tmp/bridge_mesh_air.u8").slice();
  const meshPreviewRgb = pyodide.FS.readFile("/tmp/bridge_mesh_preview.rgb").slice();
  const pixelCount = result.preview_shape[0] * result.preview_shape[1];
  const meshPixelCount = result.mesh_shape[0] * result.mesh_shape[1];
  if (sourceRgb.length !== pixelCount * 3) throw new Error("preview RGB length mismatch");
  if (labels.length !== pixelCount) throw new Error("preview label length mismatch");
  if (meshLabels.length !== meshPixelCount) throw new Error("mesh label length mismatch");
  if (previewAir.length !== pixelCount) throw new Error("preview air mask length mismatch");
  if (meshAir.length !== meshPixelCount) throw new Error("mesh air mask length mismatch");
  if (meshPreviewRgb.length !== meshPixelCount * 3) throw new Error("mesh preview RGB length mismatch");
  const targetCount = result.centers_srgb.length;
  if (targetCount < 1 || targetCount > config.quantizeColors) {
    throw new Error(`palette has ${targetCount} colours; expected 1..${config.quantizeColors}`);
  }

  let meshRecipes = null;
  let meshRecipeError = null;
  let backingMaterial = null;
  let pipeline = null;
  let negativeIndices = 0;
  let outOfRange = 0;
  let nonFinite = 0;

  if (isLut) {
    if (
      !Array.isArray(result.lut_recipes) ||
      result.lut_recipes.length !== targetCount ||
      !Array.isArray(result.lut_indices) ||
      result.lut_indices.length !== targetCount
    ) {
      throw new Error("LUT matching did not produce one recipe per quantized colour");
    }
    const recipes = result.lut_recipes.flat();
    if (recipes.length !== targetCount * config.colorLayers) {
      throw new Error("LUT recipes do not match the requested colour layers");
    }
    for (const material of recipes) {
      if (!(Number.isInteger(material) && material >= -1 && material < config.lutSlotNames.length)) {
        throw new Error(`LUT recipe material ${material} is outside the palette or the Air sentinel`);
      }
    }
    meshRecipes = recipes;
    backingMaterial = config.lutBackingIndex;
    progress(`LUT: matched ${targetCount} colours to ${config.lutRowCount.toLocaleString()} rows`);
  } else {
    const targetLab = config.paletteSource === "reference"
      ? state.reference.targetLab
      : Float64Array.from(result.centers_lab.flat());

    progress(`WASM: exact CIEDE2000 search over ${catalog.rows.toLocaleString()} candidates…`);
    pipeline = searchWithWasm(targetLab, config, catalog, targetCount);
    negativeIndices = pipeline.indices.filter((index) => index < 0).length;
    outOfRange = pipeline.indices.filter((index) => index >= catalog.rows).length;
    nonFinite = pipeline.values.filter((value) => !Number.isFinite(value)).length;

    try {
      meshRecipes = buildMeshRecipes(catalog, pipeline.indices, config, targetCount);
    } catch (error) {
      meshRecipeError = String(error.message || error);
      progress(`mesh recipes unavailable: ${meshRecipeError}`);
    }
    // Never invent a backing slot: the app fails closed when the project
    // catalog does not report one.
    backingMaterial = catalog.backing_index_user ?? null;
  }

  // Cleanup runs after target mapping and recipe resolution, before the
  // preview/mesh consume the labels. Both grids use the same target->recipe
  // stacks, so core.isolated_pixel_cleanup preserves material-stack identity
  // even when distinct targets resolve to the same recipe.
  const cleanup = {
    enabled: config.enableCleanup,
    isolated: 0,
    replaced: 0,
    previewIsolated: 0,
    previewReplaced: 0,
    durationMs: 0,
  };
  if (config.enableCleanup) {
    const cleaned = await runLocalCleanup(
      labels,
      { width: result.preview_shape[1], height: result.preview_shape[0] },
      previewAir,
      meshLabels,
      { width: result.mesh_shape[1], height: result.mesh_shape[0] },
      meshAir,
      meshRecipes,
      config,
      targetCount,
    );
    labels = cleaned.previewLabels;
    meshLabels = cleaned.meshLabels;
    cleanup.previewIsolated = cleaned.stats.preview_isolated;
    cleanup.previewReplaced = cleaned.stats.preview_replaced;
    cleanup.isolated = cleaned.stats.isolated;
    cleanup.replaced = cleaned.stats.replaced;
    cleanup.durationMs = cleaned.stats.durationMs;
  }
  // Air is an explicit label sentinel, independent of cleanup: transparent
  // pixels stay transparent after generation and preview.
  for (let i = 0; i < labels.length; i++) {
    if (previewAir[i]) labels[i] = -1;
  }
  for (let i = 0; i < meshLabels.length; i++) {
    if (meshAir[i]) meshLabels[i] = -1;
  }

  let verification = { available: false, reason: "saved numba outputs cover only 48 colours / 5–10 layers" };
  let pipelineCheck = null;
  let searchCompare = null;
  let referenceSearch = null;

  if (isLut) {
    verification = {
      available: false,
      reason: "legacy LUT source; recipes matched by the shared DB matcher",
    };
  } else if (catalog.source === "project") {
    const savedExpected = canVerify ? compareWithExpected(pipeline, state.expected) : null;
    verification = {
      available: true,
      mode: "project-self-check",
      passed: negativeIndices === 0 && outOfRange === 0 && nonFinite === 0,
      palette_source: config.paletteSource,
      rows: catalog.rows,
      target_count: targetCount,
      search_count: pipeline.indices.length,
      negative_indices: negativeIndices,
      out_of_range: outOfRange,
      non_finite: nonFinite,
      first_index: pipeline.indices[0],
      first_value: pipeline.values[0],
      catalog_hash: catalog.catalog_hash || null,
      descriptor_hash: catalog.descriptor_hash || null,
      descriptor_match_saved: catalog.descriptor_match_saved,
      cache_hit: catalog.cache_hit,
      build_ms: catalog.cache_hit ? null : catalog.wall_ms,
      saved_expected_index_mismatch: savedExpected ? savedExpected.index_mismatch : null,
      saved_expected_value_mismatch: savedExpected ? savedExpected.value_mismatch : null,
      saved_expected_max_value_diff: savedExpected ? savedExpected.max_value_diff : null,
      saved_expected_compared: savedExpected ? savedExpected.compared_values : null,
      saved_expected_note: savedExpected
        ? "informational only; the saved 43,345-row catalog was built with an older white material"
        : null,
    };
    searchCompare = savedExpected ? {
      index_mismatch: savedExpected.index_mismatch,
      compared_values: savedExpected.compared_values,
      max_abs_delta_e: savedExpected.max_value_diff,
      note: "informational: saved expected belongs to the stale 43,345-row catalog",
    } : null;
  } else if (canVerify) {
    pipelineCheck = compareWithExpected(pipeline, state.expected);
    if (config.paletteSource === "reference") {
      verification = {
        ...pipelineCheck,
        available: true,
        mode: "direct",
        palette_source: "reference",
        search_ms: null,
        wasm_memory_bytes: pipeline.memory_bytes,
      };
      searchCompare = {
        index_mismatch: 0,
        compared_values: pipeline.indices.length,
        mean_abs_delta_e: 0,
        max_abs_delta_e: 0,
      };
    } else {
      const cacheKey = `${state.search.key}:${catalog.key}`;
      referenceSearch = state.referenceSearchCache.get(cacheKey);
      let referenceMs = null;
      if (!referenceSearch) {
        progress("WASM: verification pass against saved numba outputs…");
        referenceSearch = searchWithWasm(state.reference.targetLab, config, catalog);
        referenceMs = referenceSearch.elapsed_ms;
        state.referenceSearchCache.set(cacheKey, referenceSearch);
      }
      verification = {
        ...compareWithExpected(referenceSearch, state.expected),
        available: true,
        mode: "separate",
        palette_source: "reference",
        search_ms: referenceMs,
        wasm_memory_bytes: referenceSearch.memory_bytes,
      };
      searchCompare = compareSearches(pipeline, referenceSearch);
    }
  }

  const paletteCompare = isLut || config.paletteSource === "reference" || result.centers_srgb.length !== EXPECTED_TARGETS
    ? {
        computed_to_reference_max: 0,
        computed_to_reference_mean: 0,
        reference_to_computed_max: 0,
        reference_to_computed_mean: 0,
        exact_index_matches: result.centers_srgb.length,
        max_index_sum_abs_diff: 0,
      }
    : nearestPaletteDistance(result.centers_srgb, Array.from(
        { length: EXPECTED_TARGETS },
        (_, i) => Array.from(state.reference.targetSrgb.subarray(i * 3, i * 3 + 3)),
      ));

  const centerLabDiff = !isLut && result.centers_lab.length === EXPECTED_TARGETS
    ? maxAbsLabDifference(result.centers_lab, state.reference.targetLab)
    : null;

  const catalogSummary = isLut
    ? {
        source: "lut",
        key: `lut:${config.lutName || "local"}:${config.lutRowCount}`,
        rows: config.lutRowCount,
        rows_before_dedup: config.lutRowCount,
        saved_rows: null,
        descriptor_hash: null,
        descriptor_match_saved: null,
        saved_descriptor_hash: null,
        saved_catalog_stale: null,
        fallback_reason: null,
        build_ms: null,
        cache_hit: true,
        heap_before_bytes: null,
        heap_after_bytes: null,
        heap_growth_bytes: null,
        catalog_hash: null,
        array_sha256: null,
        build_seconds: null,
        layers: config.lutLayerCount,
        dedup_seconds: null,
        lab_seconds: null,
        dynamic_order: null,
        backing_index_canonical: config.lutBackingIndex,
        backing_index_user: config.lutBackingIndex,
        min_layers: config.lutLayerCount,
        max_layers: config.lutLayerCount,
        layer_height_mm: null,
        recipes_width: config.lutLayerCount,
        material_order_matched: null,
        materials: null,
        material_palette: config.lutSlotNames.map((name, index) => ({
          name,
          estimated_rgb: (() => {
            const hex = String(config.lutSlotColors[index] || "#ffffff").replace("#", "");
            return [
              parseInt(hex.slice(0, 2), 16) || 0,
              parseInt(hex.slice(2, 4), 16) || 0,
              parseInt(hex.slice(4, 6), 16) || 0,
            ];
          })(),
        })),
        lut_name: config.lutName,
        lut_color_mode: config.lutColorMode,
        mesh_recipe_error: meshRecipeError,
      }
    : {
        source: catalog.source,
        key: catalog.key,
        rows: catalog.rows,
        rows_before_dedup: catalog.rows_before_dedup ?? null,
        saved_rows: catalog.saved_rows ?? 43345,
        descriptor_hash: catalog.descriptor_hash || null,
        descriptor_match_saved: catalog.descriptor_match_saved ?? null,
        saved_descriptor_hash: catalog.saved_descriptor_hash || state.savedCatalogInfo?.descriptor_hash || null,
        saved_catalog_stale: catalog.descriptor_match_saved == null
          ? catalog.source !== "project"
          : catalog.descriptor_match_saved === false,
        fallback_reason: catalog.fallback_reason || null,
        build_ms: catalog.cache_hit ? null : catalog.wall_ms,
        cache_hit: catalog.cache_hit ?? null,
        heap_before_bytes: catalog.heap_before_bytes ?? null,
        heap_after_bytes: catalog.heap_after_bytes ?? null,
        heap_growth_bytes: catalog.heap_growth_bytes ?? null,
        catalog_hash: catalog.catalog_hash || null,
        array_sha256: catalog.array_sha256 || null,
        build_seconds: catalog.build_seconds ?? null,
        layers: catalog.layers || null,
        dedup_seconds: catalog.dedup_seconds ?? null,
        lab_seconds: catalog.lab_seconds ?? null,
        dynamic_order: catalog.dynamic_order || null,
        backing_index_canonical: catalog.backing_index_canonical ?? null,
        backing_index_user: catalog.backing_index_user ?? null,
        min_layers: catalog.min_layers ?? null,
        max_layers: catalog.max_layers ?? null,
        layer_height_mm: catalog.layer_height_mm ?? null,
        recipes_width: catalog.recipes_width ?? null,
        material_order_matched: catalog.material_order_matched ?? null,
        materials: catalog.materials || null,
        material_palette: catalog.material_palette || null,
        mesh_recipe_error: meshRecipeError,
      };

  state.runSerial += 1;
  const runKey = `${state.runSerial}:${state.imageKey}:${config.paletteSource}:${config.quantizeColors}:${config.minCap}-${config.maxCap}:${catalogSummary.key}:${config.autoDynamicRange ? "dr" : "plain"}`;
  state.lastRun = {
    runKey,
    imageKey: state.imageKey,
    centersSrgb: result.centers_srgb,
    fullShape: result.full_shape,
    paletteSource: config.paletteSource,
  };

  const payload = {
    type: "result",
    runId,
    runKey,
    mode,
    paletteSource: config.paletteSource,
    shape: { width: result.preview_shape[1], height: result.preview_shape[0] },
    fullShape: { width: result.full_shape[1], height: result.full_shape[0] },
    meshShape: { width: result.mesh_shape[1], height: result.mesh_shape[0] },
    targetCount,
    settings: {
      quantizeColors: config.quantizeColors,
      minCap: config.minCap,
      maxCap: config.maxCap,
      capCount: config.capCount,
      colorMode: config.project?.colorMode || null,
      enableCleanup: config.enableCleanup,
      autoDynamicRange: config.autoDynamicRange,
      useLutConstrained: isLut && config.useLutConstrained,
      hueWeight: isLut ? config.hueWeight : 0,
      chromaGate: isLut ? config.chromaGate : 0,
    },
    project: config.project,
    catalog: catalogSummary,
    sourceRgb,
    labels,
    meshLabels,
    meshPreviewRgb,
    candidateSrgb: isLut ? Uint8Array.from(config.lutRgb) : catalog.arrays.srgb,
    meshRecipes,
    backingMaterial,
    targetSrgb: result.centers_srgb,
    targetLab: result.centers_lab,
    clusterCounts: result.preview_cluster_counts,
    meshClusterCounts: result.mesh_cluster_counts,
    bestIndices: isLut ? [] : pipeline.indices,
    bestValues: isLut ? [] : pipeline.values,
    pipelineSearch: {
      negative_indices: negativeIndices,
      out_of_range: outOfRange,
      non_finite: nonFinite,
      first_index: isLut ? null : pipeline.indices[0],
      first_value: isLut ? null : pipeline.values[0],
      catalog_source: catalogSummary.source,
      catalog_rows: catalogSummary.rows,
    },
    verification,
    pipelineCheck,
    searchCompare,
    paletteCompare,
    centerLabDiff,
    cleanup,
    dynamicRange: result.dynamic_range,
    stage: {
      pyodide_init_ms: run.pyodide_init_ms,
      package_load_ms: run.package_load_ms,
      scipy_load_ms: run.scipy_load_ms ?? state.scipyLoadMs,
      scipy_import_cold_ms: state.scipyImportColdMs,
      scipy_import_warm_ms: state.scipyImportWarmMs,
      wasm_load_ms: run.wasm_load_ms,
      data_load_ms: run.data_load_ms,
      image_fetch_ms: run.image_fetch_ms,
      materials_fetch_ms: run.materials_fetch_ms ?? null,
      saved_catalog_load_ms: run.saved_catalog_load_ms ?? null,
      catalog_total_ms: run.catalog_total_ms ?? null,
      catalog_build_ms: run.catalog_build_ms ?? null,
      python_total_ms: pythonMs,
      resize_ms: result.timings.resize_ms ?? null,
      dynamic_range_ms: result.timings.dynamic_range_ms ?? null,
      quantize_ms: result.timings.quantize_ms ?? null,
      palette_ms: result.timings.palette_ms ?? null,
      preview_ms: result.timings.preview_ms ?? null,
      cleanup_ms: cleanup.durationMs,
      search_pipeline_ms: isLut ? null : pipeline.elapsed_ms,
      search_verify_ms: verification.search_ms ?? null,
      worker_total_ms: now() - runStart,
    },
    env: {
      target_count: targetCount,
      quantize_budget: config.quantizeColors,
      pixel_scale_mm: result.pixel_scale_mm,
      candidate_count: catalogSummary.rows,
      catalog_source: catalogSummary.source,
      catalog_key: catalogSummary.key,
      cap_count: config.capCount,
      min_cap: config.minCap,
      max_cap: config.maxCap,
      wasm_bytes: state.wasm ? state.wasm.bytes : null,
      wasm_memory_bytes: isLut ? null : pipeline.memory_bytes,
      cv2_version: result.cv2_version,
      numpy_version: result.numpy_version,
      pillow_version: result.pillow_version,
      pyodide_version: PYODIDE_VERSION,
      negative_indices: negativeIndices,
      image_bytes: state.imageBytes.length,
      image_key: state.imageKey,
      reference_allowed: config.referenceAllowed,
      can_verify: canVerify,
      resource_timing: resourceSummary(),
      worker_js_heap: performance.memory ? {
        used_mb: Math.round((performance.memory.usedJSHeapSize / 1048576) * 10) / 10,
        total_mb: Math.round((performance.memory.totalJSHeapSize / 1048576) * 10) / 10,
      } : null,
    },
  };

  self.postMessage(payload, [sourceRgb.buffer, labels.buffer, meshLabels.buffer, meshPreviewRgb.buffer]);
  return payload;
}

let chain = Promise.resolve();
self.onmessage = (event) => {
  const message = event.data;
  if (!message) return;
  if (message.type === "lut") {
    chain = chain.then(async () => {
      try {
        const loaded = await loadLutThroughBridge(message);
        self.postMessage(
          {
            type: "lut-result",
            requestId: message.requestId,
            result: loaded.result,
          },
          loaded.transfer,
        );
      } catch (error) {
        self.postMessage({
          type: "lut-error",
          requestId: message.requestId,
          error: String(error && error.message ? error.message : error),
          stack: error && error.stack ? String(error.stack) : null,
        });
      }
    });
    return;
  }
  if (message.type === "lut-op") {
    chain = chain.then(async () => {
      try {
        const loaded = await loadLutOperationThroughBridge(message);
        self.postMessage(
          {
            type: "lut-op-result",
            requestId: message.requestId,
            result: loaded.result,
            fileBytes: loaded.fileBytes,
          },
          loaded.fileBytes ? [loaded.fileBytes.buffer] : [],
        );
      } catch (error) {
        self.postMessage({
          type: "lut-op-error",
          requestId: message.requestId,
          error: String(error && error.message ? error.message : error),
          stack: error && error.stack ? String(error.stack) : null,
        });
      }
    });
    return;
  }
  if (message.type === "fullres") {
    chain = chain
      .then(() => computeFullRes(message))
      .catch((error) => {
        self.postMessage({
          type: "fullres-error",
          runId: message.runId,
          runKey: message.runKey,
          error: String(error && error.message ? error.message : error),
          stack: error && error.stack ? String(error.stack) : null,
        });
      });
    return;
  }
  if (message.type === "fatcat") {
    chain = chain
      .then(() => computeFatCat(message))
      .catch((error) => {
        self.postMessage({
          type: "fatcat-error",
          runId: message.runId,
          requestKey: message.requestKey || null,
          projectRole: message.projectRole || null,
          error: String(error && error.message ? error.message : error),
          stack: error && error.stack ? String(error.stack) : null,
        });
      });
    return;
  }
  if (message.type !== "run") return;
  chain = chain
    .then(() => runPipeline(message.runId, message.mode, message.config))
    .catch((error) => {
      self.postMessage({
        type: "error",
        runId: message.runId,
        error: String(error && error.message ? error.message : error),
        stack: error && error.stack ? String(error.stack) : null,
      });
    });
};
