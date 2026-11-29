/*
 * Lumina integration pipeline worker.
 *
 * Upstream kernel baseline: integration-app/pipeline-worker.js in
 * lumina-wasm-kernel, pinned by scripts/wasm-local.lock.json. This tracked
 * whole-file override carries:
 *   - the shared Python MEMFS bridge (msgpack plus core/utils modules and
 *     local_algorithms/local_lut_bridge) used by the A2/A3/A4 refactors
 *   - the "lut" catalog source: 4/6/8-color input validation, LUT recipe
 *     matching, LUT catalog summary and the LUT bridge worker message (the
 *     nearest-neighbor matcher stays local until scipy/openblas are vendored)
 *   - the isolated-pixel cleanup and auto dynamic-range stages
 *   - fail-closed project catalogs for non-4-material projects instead of a
 *     fallback to the saved 4-material fixture, and no invented backing slot
 *   - FatCat requestKey/projectRole routing plus the local result fields such
 *     as cleanup, dynamicRange and the LUT catalog summary
 *
 * Everything else is the kernel worker. Keep this list and the hunk table in
 * docs/local-web-reuse-audit.md A8 in sync when a change moves upstream.
 *
 * Classic worker: Pyodide + NumPy + OpenCV + Pillow, the project's dynamic
 * candidate catalog (built on demand with catalog_builder.py), the Rust WASM
 * CIEDE2000 search, and both label sets needed by the page:
 *   - 300x375 preview labels (interactive preview, RGB nearest centre)
 *   - 120x150 pixel-mode labels for the mesh (Pillow LANCZOS + Lab nearest
 *     reference target, matching mesh-prototype's real fixture).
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
  meshWidth: 120,
  meshHeight: 150,
  seed: 20261127,
  sampleSize: 200000,
  kmeansAttempts: 3,
  kmeansIter: 30,
  kmeansEps: 0.5,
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
  runSerial: 0,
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
    previewMaxWidth: Math.max(32, intOr(input.previewMaxWidth, DEFAULTS.previewMaxWidth)),
    previewMaxHeight: Math.max(32, intOr(input.previewMaxHeight, DEFAULTS.previewMaxHeight)),
    meshWidth: Math.max(1, intOr(input.meshWidth, DEFAULTS.meshWidth)),
    meshHeight: Math.max(1, intOr(input.meshHeight, DEFAULTS.meshHeight)),
    seed: intOr(input.seed, DEFAULTS.seed),
    sampleSize: Math.max(1, intOr(input.sampleSize, DEFAULTS.sampleSize)),
    kmeansAttempts: Math.max(1, intOr(input.kmeansAttempts, DEFAULTS.kmeansAttempts)),
    kmeansIter: Math.max(1, intOr(input.kmeansIter, DEFAULTS.kmeansIter)),
    kmeansEps: Number.isFinite(Number(input.kmeansEps)) ? Number(input.kmeansEps) : DEFAULTS.kmeansEps,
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
  run.package_load_ms = now() - packageStart;
  state.pyodide = pyodide;
}

const PYTHON_MODULES = [
  ["python/api/structured_logging.py", "/tmp/python/api/structured_logging.py"],
  ["python/config.py", "/tmp/python/config.py"],
  ["python/core/isolated_pixel_cleanup.py", "/tmp/python/core/isolated_pixel_cleanup.py"],
  ["python/core/native_reference.py", "/tmp/python/core/native_reference.py"],
  ["python/core/predictive_lut.py", "/tmp/python/core/predictive_lut.py"],
  ["python/core/recipe_order.py", "/tmp/python/core/recipe_order.py"],
  ["python/core/pipeline/__init__.py", "/tmp/python/core/pipeline/__init__.py"],
  ["python/core/pipeline/processing_ops/__init__.py", "/tmp/python/core/pipeline/processing_ops/__init__.py"],
  ["python/core/pipeline/processing_ops/dynamic_range_compressor.py", "/tmp/python/core/pipeline/processing_ops/dynamic_range_compressor.py"],
  ["python/utils/lut_manager.py", "/tmp/python/utils/lut_manager.py"],
  ["python/local_algorithms.py", "/tmp/python/local_algorithms.py"],
  ["python/local_lut_bridge.py", "/tmp/python/local_lut_bridge.py"],
];

const PYTHON_ASSETS = [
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

function buildMeshRecipes(catalog, bestIndices, config) {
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
  const output = new Int32Array(config.quantizeColors * colorLayers);
  for (let target = 0; target < config.quantizeColors; target++) {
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

function configureSearch(config) {
  const key = `${config.quantizeColors}:${config.minCap}:${config.maxCap}`;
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

  const targetCount = config.quantizeColors;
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

function searchWithWasm(targetLab, config, catalog) {
  const { exports } = state.wasm;
  const { memory, search } = exports;
  const buffers = configureCatalog(catalog);
  const s = configureSearch(config);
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
import cv2, numpy as np, json, time, io
from PIL import Image
from local_algorithms import apply_dynamic_range, dynamic_range_target

cfg = json.loads(PIPELINE_CONFIG)
raw = open("/tmp/bridge_input.png", "rb").read()

lut_rgb = None
lut_stacks = None
if cfg.get("catalog_source") == "lut":
    lut_rgb = np.fromfile("/tmp/bridge_lut_rgb.u8", dtype=np.uint8).reshape(-1, 3)
    lut_stacks = np.fromfile("/tmp/bridge_lut_stacks.i32", dtype=np.int32)
    lut_stacks = lut_stacks.reshape(-1, int(cfg["lut_layer_count"]))
    if lut_rgb.shape[0] != lut_stacks.shape[0]:
        raise ValueError("LUT RGB and recipe rows disagree")


def _legacy_lab(rgb_u8):
    return cv2.cvtColor(
        np.ascontiguousarray(rgb_u8, dtype=np.uint8).reshape(-1, 1, 3),
        cv2.COLOR_RGB2LAB,
    ).reshape(-1, 3).astype(np.float64)


def _lab_lch(lab):
    a = lab[:, 1] - 128.0
    b = lab[:, 2] - 128.0
    return np.stack(
        [lab[:, 0], np.sqrt(a * a + b * b), np.degrees(np.arctan2(b, a)) % 360.0],
        axis=1,
    )


def _match_legacy_lut(centers_u8, lut_rgb):
    query_lab = _legacy_lab(centers_u8)
    db_lab = _legacy_lab(lut_rgb)
    deltas = query_lab[:, None, :] - db_lab[None, :, :]
    d2 = np.sum(deltas * deltas, axis=2)
    indices = np.argmin(d2, axis=1).astype(np.int32)
    query_rgb = centers_u8.astype(np.int64)
    # Backend tie-break: among LUT rows at the same quantized Lab distance,
    # choose the smallest RGB distance, then the smallest row index.
    for row in range(query_lab.shape[0]):
        best = float(np.min(d2[row]))
        candidates = np.flatnonzero(np.abs(d2[row] - best) <= 1e-12)
        if candidates.size > 1:
            rgb_delta = lut_rgb[candidates].astype(np.int64) - query_rgb[row]
            rgb_d2 = np.sum(rgb_delta * rgb_delta, axis=1)
            candidates = candidates[rgb_d2 == int(np.min(rgb_d2))]
            indices[row] = int(np.min(candidates))
    # Backend neutral preference: prefer nearby achromatic LUT rows for
    # grayscale source colors.
    input_lch = _lab_lch(query_lab)
    neutral_rows = np.flatnonzero(input_lch[:, 1] <= 4.0)
    if neutral_rows.size > 0:
        distance = np.sqrt(d2)
        k = min(128, db_lab.shape[0])
        for row in neutral_rows:
            order = np.argsort(distance[row], kind="stable")[:k]
            candidate_lch = _lab_lch(db_lab[order])
            current = float(distance[row, int(indices[row])])
            allowed_lightness = max(72.0, current * 3.0)
            allowed_distance = current * 3.0 + 16.0
            acceptable = (
                (candidate_lch[:, 1] <= 8.0)
                & (np.abs(candidate_lch[:, 0] - input_lch[row, 0]) <= allowed_lightness)
                & (distance[row, order] <= allowed_distance)
            )
            if not np.any(acceptable):
                continue
            scores = np.where(
                acceptable,
                distance[row, order] + candidate_lch[:, 1] * 4.0,
                np.inf,
            )
            best_local = int(np.argmin(scores))
            if np.isfinite(scores[best_local]):
                indices[row] = int(order[best_local])
    return indices


t = time.perf_counter()
bgr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
if bgr is None:
    raise ValueError("cv2.imdecode returned None")
decode_ms = (time.perf_counter() - t) * 1000.0

# ---- Auto dynamic range: compress L* into the catalog's achievable range ----
# Runs before the preview resize, K-Means and the mesh resize so every later
# stage (palette, preview labels, mesh labels, recipe search) sees the same
# compressed source. The algorithm is the backend's
# dynamic_range_compressor.py; targets use true L* 0-100 from the catalog Lab
# rows or the LUT's float-RGB conversion (never OpenCV's 0-255 lut_lab).
t = time.perf_counter()
dynamic_range = {
    "enabled": bool(cfg["auto_dynamic_range"]),
    "applied": False,
    "reason": None,
    "src_l_range": None,
    "tgt_l_range": None,
}
if dynamic_range["enabled"]:
    catalog_lab = None
    if lut_rgb is None:
        target_lab_path = cfg.get("dynamic_range_target_lab")
        if target_lab_path:
            catalog_lab = np.fromfile(target_lab_path, dtype=np.float64)
    target = dynamic_range_target(lut_rgb=lut_rgb, catalog_lab=catalog_lab)
    rgb_source = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    rgb_compressed, info = apply_dynamic_range(rgb_source, target)
    dynamic_range.update(info)
    if info.get("applied"):
        bgr = cv2.cvtColor(rgb_compressed, cv2.COLOR_RGB2BGR)
    del rgb_source, rgb_compressed
dynamic_range_ms = (time.perf_counter() - t) * 1000.0

t = time.perf_counter()
h0, w0 = bgr.shape[:2]
scale = min(
    float(cfg["preview_max_width"]) / float(w0),
    float(cfg["preview_max_height"]) / float(h0),
)
tw = max(1, int(round(w0 * scale)))
th = max(1, int(round(h0 * scale)))
small = cv2.resize(bgr, (tw, th), interpolation=cv2.INTER_AREA)
rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB)
resize_ms = (time.perf_counter() - t) * 1000.0

n_colors = int(cfg["quantize_colors"])
sample_ms = 0.0
kmeans_ms = 0.0
compactness = None
sampled_pixels = 0
rng_seeded = False
palette_source = cfg["palette_source"]

t = time.perf_counter()
if palette_source == "reference":
    centers_u8 = np.asarray(json.loads(PIPELINE_REFERENCE_SRGB), dtype=np.uint8).reshape(-1, 3)
    centers_lab = np.asarray(json.loads(PIPELINE_REFERENCE_LAB), dtype=np.float64).reshape(-1, 3)
    if centers_u8.shape[0] != n_colors:
        raise ValueError("reference palette size does not match quantize_colors")
else:
    full_rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    pixels = np.ascontiguousarray(full_rgb.reshape(-1, 3))
    t_sample = time.perf_counter()
    rng = np.random.default_rng(int(cfg["seed"]))
    size = min(int(cfg["sample_size"]), len(pixels))
    sample = pixels[rng.choice(len(pixels), size=size, replace=False)]
    sample_ms = (time.perf_counter() - t_sample) * 1000.0
    sampled_pixels = int(len(sample))

    t_kmeans = time.perf_counter()
    cv2.setRNGSeed(int(cfg["seed"]))
    rng_seeded = True
    effective_k = max(1, min(n_colors, len(sample)))
    criteria = (
        cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER,
        int(cfg["kmeans_iter"]),
        float(cfg["kmeans_eps"]),
    )
    compactness, _labels, centers = cv2.kmeans(
        sample.astype(np.float32),
        effective_k,
        None,
        criteria,
        int(cfg["kmeans_attempts"]),
        cv2.KMEANS_PP_CENTERS,
    )
    kmeans_ms = (time.perf_counter() - t_kmeans) * 1000.0
    centers_u8 = np.clip(np.rint(centers), 0, 255).astype(np.uint8)
    luma = centers_u8.astype(np.float64) @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float64)
    centers_u8 = np.ascontiguousarray(centers_u8[np.argsort(luma)])

t_lab = time.perf_counter()
if palette_source != "reference":
    f32 = centers_u8.astype(np.float32) / 255.0
    centers_lab = cv2.cvtColor(f32.reshape(-1, 1, 3), cv2.COLOR_RGB2LAB).reshape(-1, 3).astype(np.float64)
lab_ms = (time.perf_counter() - t_lab) * 1000.0

lut_indices = None
lut_recipes = None
if cfg.get("catalog_source") == "lut":
    lut_indices = _match_legacy_lut(centers_u8, lut_rgb)
    lut_recipes = lut_stacks[lut_indices].tolist()

t = time.perf_counter()
# Upstream unconstrained quantize_colors maps pixels to centres in RGB,
# not Lab.  Match that here for the interactive 300x375 preview.
pixels_preview = rgb.reshape(-1, 3).astype(np.float32)
centers_f32 = centers_u8.astype(np.float32)
labels = np.empty(pixels_preview.shape[0], dtype=np.uint8)
chunk = int(cfg["label_chunk"])
for start in range(0, pixels_preview.shape[0], chunk):
    block = pixels_preview[start:start + chunk]
    d = np.sum((block[:, None, :] - centers_f32[None, :, :]) ** 2, axis=2)
    labels[start:start + chunk] = np.argmin(d, axis=1).astype(np.uint8)
labels_ms = (time.perf_counter() - t) * 1000.0
counts = np.bincount(labels, minlength=centers_u8.shape[0]).astype(np.int64)

# Pixel-mode mesh labels: 120x150, Pillow LANCZOS (the same resize as the
# mesh-prototype real fixture), then Lab nearest palette entry.
t = time.perf_counter()
mesh_w = int(cfg["mesh_width"])
mesh_h = int(cfg["mesh_height"])
# A compressed source must feed this resize too, otherwise the mesh labels
# would keep the original L* distribution while the preview and palette use
# the compressed one.
if dynamic_range["applied"]:
    pil_image = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
else:
    pil_image = Image.open(io.BytesIO(raw)).convert("RGB")
mesh_image = pil_image.resize((mesh_w, mesh_h), Image.Resampling.LANCZOS)
mesh_rgb = np.asarray(mesh_image, dtype=np.uint8)
mesh_resize_ms = (time.perf_counter() - t) * 1000.0

t = time.perf_counter()
mesh_lab = cv2.cvtColor(
    mesh_rgb.astype(np.float32) / 255.0,
    cv2.COLOR_RGB2LAB,
).reshape(-1, 3).astype(np.float64)
mesh_lab_ms = (time.perf_counter() - t) * 1000.0

t = time.perf_counter()
mesh_labels = np.empty(mesh_lab.shape[0], dtype=np.uint8)
for start in range(0, mesh_lab.shape[0], chunk):
    block = mesh_lab[start:start + chunk]
    d = np.sum((block[:, None, :] - centers_lab[None, :, :]) ** 2, axis=2)
    mesh_labels[start:start + chunk] = np.argmin(d, axis=1).astype(np.uint8)
mesh_labels_ms = (time.perf_counter() - t) * 1000.0
mesh_counts = np.bincount(mesh_labels, minlength=centers_u8.shape[0]).astype(np.int64)

with open("/tmp/bridge_resized.rgb", "wb") as f:
    f.write(np.ascontiguousarray(rgb).tobytes())
with open("/tmp/bridge_labels.u8", "wb") as f:
    f.write(labels.tobytes())
with open("/tmp/bridge_mesh_labels.u8", "wb") as f:
    f.write(mesh_labels.tobytes())
with open("/tmp/bridge_mesh_preview.rgb", "wb") as f:
    f.write(np.ascontiguousarray(mesh_rgb).tobytes())

json.dumps({
    "shape": [int(th), int(tw)],
    "full_shape": [int(h0), int(w0)],
    "mesh_shape": [mesh_h, mesh_w],
    "decode_ms": round(decode_ms, 2),
    "dynamic_range": dynamic_range,
    "dynamic_range_ms": round(dynamic_range_ms, 2),
    "resize_ms": round(resize_ms, 2),
    "sample_ms": round(sample_ms, 2),
    "kmeans_ms": round(kmeans_ms, 2),
    "lab_ms": round(lab_ms, 2),
    "labels_ms": round(labels_ms, 2),
    "mesh_resize_ms": round(mesh_resize_ms, 2),
    "mesh_lab_ms": round(mesh_lab_ms, 2),
    "mesh_labels_ms": round(mesh_labels_ms, 2),
    "compactness": None if compactness is None else float(compactness),
    "centers_srgb": centers_u8.tolist(),
    "centers_lab": centers_lab.tolist(),
    "lut_indices": None if lut_indices is None else lut_indices.tolist(),
    "lut_recipes": lut_recipes,
    "cluster_counts": counts.tolist(),
    "mesh_cluster_counts": mesh_counts.tolist(),
    "unique_centers": int(np.unique(centers_u8, axis=0).shape[0]),
    "sampled_pixels": sampled_pixels,
    "palette_source": palette_source,
    "cv2_version": cv2.__version__,
    "numpy_version": np.__version__,
    "pillow_version": Image.__version__,
    "rng_seeded": bool(rng_seeded),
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
    np.fromfile(cfg["preview_labels"], dtype=np.uint8),
    int(cfg["preview_width"]),
    int(cfg["preview_height"]),
    recipes,
    int(cfg["color_layers"]),
    int(cfg["target_count"]),
)
mesh_labels, mesh_replaced = cleanup_label_grid(
    np.fromfile(cfg["mesh_labels"], dtype=np.uint8),
    int(cfg["mesh_width"]),
    int(cfg["mesh_height"]),
    recipes,
    int(cfg["color_layers"]),
    int(cfg["target_count"]),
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

async function runLocalCleanup(labels, previewShape, meshLabels, meshShape, recipes, config) {
  const pyodide = state.pyodide;
  const started = now();
  pyodide.FS.writeFile("/tmp/cleanup_preview_labels.u8", labels);
  pyodide.FS.writeFile("/tmp/cleanup_mesh_labels.u8", meshLabels);
  const hasRecipes =
    recipes != null &&
    Number.isFinite(Number(recipes.length)) &&
    recipes.length >= config.quantizeColors * config.colorLayers;
  if (hasRecipes) {
    pyodide.FS.writeFile(
      "/tmp/cleanup_recipes.i32",
      new Uint8Array(Int32Array.from(recipes).buffer),
    );
  }
  pyodide.globals.set("CLEANUP_CONFIG", JSON.stringify({
    preview_labels: "/tmp/cleanup_preview_labels.u8",
    mesh_labels: "/tmp/cleanup_mesh_labels.u8",
    // No usable recipe table means each label is its own one-layer stack,
    // matching the old stackIds=null fallback.
    recipes: hasRecipes ? "/tmp/cleanup_recipes.i32" : null,
    preview_width: previewShape.width,
    preview_height: previewShape.height,
    mesh_width: meshShape.width,
    mesh_height: meshShape.height,
    color_layers: config.colorLayers,
    target_count: config.quantizeColors,
    preview_output: "/tmp/cleanup_preview_labels_cleaned.u8",
    mesh_output: "/tmp/cleanup_mesh_labels_cleaned.u8",
  }));
  const raw = await pyodide.runPythonAsync(LOCAL_CLEANUP_PIPELINE);
  const stats = JSON.parse(raw);
  const previewLabels = pyodide.FS.readFile("/tmp/cleanup_preview_labels_cleaned.u8").slice();
  const cleanedMeshLabels = pyodide.FS.readFile("/tmp/cleanup_mesh_labels_cleaned.u8").slice();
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
import json
import numpy as np
from local_lut_bridge import load_local_lut

result = load_local_lut(
    LUT_BRIDGE_PATH,
    require_runtime=LUT_BRIDGE_REQUIRE_RUNTIME,
)
if result.get("ok"):
    rgb = result.pop("_rgb", None)
    stacks = result.pop("_stacks", None)
    if rgb is not None:
        np.ascontiguousarray(rgb, dtype=np.uint8).tofile("/tmp/bridge_lut_rgb.u8")
    if stacks is not None:
        np.ascontiguousarray(stacks, dtype=np.int32).tofile("/tmp/bridge_lut_stacks.i32")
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
      : /^6-Color/.test(lutColorMode)
        ? 6
        : /^8-Color/.test(lutColorMode)
          ? 8
          : 0;
    if (!expectedSlots) {
      throw new Error("local LUT generation supports 4-, 6- and 8-color lookup tables only");
    }
    if (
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
    mesh_width: config.meshWidth,
    mesh_height: config.meshHeight,
    quantize_colors: config.quantizeColors,
    palette_source: config.paletteSource,
    catalog_source: config.catalogSource,
    seed: config.seed,
    sample_size: config.sampleSize,
    kmeans_attempts: config.kmeansAttempts,
    kmeans_iter: config.kmeansIter,
    kmeans_eps: config.kmeansEps,
    label_chunk: config.labelChunk,
    auto_dynamic_range: config.autoDynamicRange,
    dynamic_range_target_lab: dynamicRangeTargetLab,
    lut_layer_count: config.lutLayerCount,
  }));
  if (isLut) {
    const rgbBytes =
      config.lutRgb instanceof Uint8Array
        ? new Uint8Array(
            config.lutRgb.buffer,
            config.lutRgb.byteOffset,
            config.lutRgb.byteLength,
          )
        : Uint8Array.from(config.lutRgb);
    const stackBytes =
      config.lutStacks instanceof Int32Array
        ? new Uint8Array(
            config.lutStacks.buffer,
            config.lutStacks.byteOffset,
            config.lutStacks.byteLength,
          )
        : new Uint8Array(Int32Array.from(config.lutStacks).buffer);
    pyodide.FS.writeFile("/tmp/bridge_lut_rgb.u8", rgbBytes);
    pyodide.FS.writeFile("/tmp/bridge_lut_stacks.i32", stackBytes);
  } else {
    pyodide.globals.set("PIPELINE_REFERENCE_SRGB", JSON.stringify(Array.from(state.reference.targetSrgb)));
    pyodide.globals.set("PIPELINE_REFERENCE_LAB", JSON.stringify(Array.from(state.reference.targetLab)));
  }
  progress(`Pyodide: decode → ${config.autoDynamicRange ? "auto dynamic range → " : ""}300x375 preview → ${config.paletteSource === "reference" ? "reference palette" : "K-Means " + config.quantizeColors} → 120x150 mesh labels`);
  const rawResult = await pyodide.runPythonAsync(PYTHON_PIPELINE);
  const pythonMs = now() - pyStart;
  const result = JSON.parse(rawResult);

  const sourceRgb = pyodide.FS.readFile("/tmp/bridge_resized.rgb").slice();
  let labels = pyodide.FS.readFile("/tmp/bridge_labels.u8").slice();
  let meshLabels = pyodide.FS.readFile("/tmp/bridge_mesh_labels.u8").slice();
  const meshPreviewRgb = pyodide.FS.readFile("/tmp/bridge_mesh_preview.rgb").slice();
  const pixelCount = result.shape[0] * result.shape[1];
  const meshPixelCount = result.mesh_shape[0] * result.mesh_shape[1];
  if (sourceRgb.length !== pixelCount * 3) throw new Error("resized RGB length mismatch");
  if (labels.length !== pixelCount) throw new Error("label length mismatch");
  if (meshLabels.length !== meshPixelCount) throw new Error("mesh label length mismatch");
  if (meshPreviewRgb.length !== meshPixelCount * 3) throw new Error("mesh preview RGB length mismatch");
  if (result.centers_srgb.length !== config.quantizeColors) {
    throw new Error(`palette has ${result.centers_srgb.length} colours, expected ${config.quantizeColors}`);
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
      result.lut_recipes.length !== config.quantizeColors ||
      !Array.isArray(result.lut_indices) ||
      result.lut_indices.length !== config.quantizeColors
    ) {
      throw new Error("LUT matching did not produce one recipe per quantized colour");
    }
    const recipes = result.lut_recipes.flat();
    if (recipes.length !== config.quantizeColors * config.colorLayers) {
      throw new Error("LUT recipes do not match the requested colour layers");
    }
    for (const material of recipes) {
      if (!(Number.isInteger(material) && material >= 0 && material < config.lutSlotNames.length)) {
        throw new Error(`LUT recipe material ${material} is outside the palette`);
      }
    }
    meshRecipes = recipes;
    backingMaterial = config.lutBackingIndex;
    progress(`LUT: matched ${config.quantizeColors} colours to ${config.lutRowCount.toLocaleString()} rows`);
  } else {
    const targetLab = config.paletteSource === "reference"
      ? state.reference.targetLab
      : Float64Array.from(result.centers_lab.flat());

    progress(`WASM: exact CIEDE2000 search over ${catalog.rows.toLocaleString()} candidates…`);
    pipeline = searchWithWasm(targetLab, config, catalog);
    negativeIndices = pipeline.indices.filter((index) => index < 0).length;
    outOfRange = pipeline.indices.filter((index) => index >= catalog.rows).length;
    nonFinite = pipeline.values.filter((value) => !Number.isFinite(value)).length;

    try {
      meshRecipes = buildMeshRecipes(catalog, pipeline.indices, config);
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
      { width: result.shape[1], height: result.shape[0] },
      meshLabels,
      { width: result.mesh_shape[1], height: result.mesh_shape[0] },
      meshRecipes,
      config,
    );
    labels = cleaned.previewLabels;
    meshLabels = cleaned.meshLabels;
    cleanup.previewIsolated = cleaned.stats.preview_isolated;
    cleanup.previewReplaced = cleaned.stats.preview_replaced;
    cleanup.isolated = cleaned.stats.isolated;
    cleanup.replaced = cleaned.stats.replaced;
    cleanup.durationMs = cleaned.stats.durationMs;
  }

  let verification = { available: false, reason: "saved numba outputs cover only 48 colours / 5–10 layers" };
  let pipelineCheck = null;
  let searchCompare = null;
  let referenceSearch = null;

  if (isLut) {
    verification = {
      available: false,
      reason: "legacy LUT source; recipes matched locally",
    };
  } else if (catalog.source === "project") {
    const savedExpected = canVerify ? compareWithExpected(pipeline, state.expected) : null;
    verification = {
      available: true,
      mode: "project-self-check",
      passed: negativeIndices === 0 && outOfRange === 0 && nonFinite === 0,
      palette_source: config.paletteSource,
      rows: catalog.rows,
      target_count: config.quantizeColors,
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
    shape: { width: result.shape[1], height: result.shape[0] },
    fullShape: { width: result.full_shape[1], height: result.full_shape[0] },
    meshShape: { width: result.mesh_shape[1], height: result.mesh_shape[0] },
    settings: {
      quantizeColors: config.quantizeColors,
      minCap: config.minCap,
      maxCap: config.maxCap,
      capCount: config.capCount,
      colorMode: config.project?.colorMode || null,
      sampleSize: config.sampleSize,
      kmeansIter: config.kmeansIter,
      kmeansAttempts: config.kmeansAttempts,
      seed: config.seed,
      enableCleanup: config.enableCleanup,
      autoDynamicRange: config.autoDynamicRange,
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
    clusterCounts: result.cluster_counts,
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
      wasm_load_ms: run.wasm_load_ms,
      data_load_ms: run.data_load_ms,
      image_fetch_ms: run.image_fetch_ms,
      materials_fetch_ms: run.materials_fetch_ms ?? null,
      saved_catalog_load_ms: run.saved_catalog_load_ms ?? null,
      catalog_total_ms: run.catalog_total_ms ?? null,
      catalog_build_ms: run.catalog_build_ms ?? null,
      python_total_ms: pythonMs,
      decode_ms: result.decode_ms,
      dynamic_range_ms: result.dynamic_range_ms,
      resize_ms: result.resize_ms,
      sample_ms: result.sample_ms,
      kmeans_ms: result.kmeans_ms,
      lab_ms: result.lab_ms,
      labels_ms: result.labels_ms,
      mesh_resize_ms: result.mesh_resize_ms,
      mesh_lab_ms: result.mesh_lab_ms,
      mesh_labels_ms: result.mesh_labels_ms,
      cleanup_ms: cleanup.durationMs,
      search_pipeline_ms: isLut ? null : pipeline.elapsed_ms,
      search_verify_ms: verification.search_ms ?? null,
      worker_total_ms: now() - runStart,
    },
    env: {
      target_count: config.quantizeColors,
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
      rng_seeded: result.rng_seeded,
      compactness: result.compactness,
      unique_centers: result.unique_centers,
      sampled_pixels: result.sampled_pixels,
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
