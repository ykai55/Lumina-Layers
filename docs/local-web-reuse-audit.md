# Local Web Reuse Audit (A2–A6, A8–A9)

Date: 2026-11-30. Read-only audit against `c16c2b6`. A1 (3D viewer reuse) is
handled separately and is in progress.

The purpose of this audit is to replace parallel local implementations with
bridges to existing Lumina code, not to keep growing a second product.

## Rules applied

- Pure Python/NumPy runs in Pyodide with the original `core`/`utils` modules.
- Rust/C++ stays WASM/native.
- React components, stores and hooks are reused before adding local copies.
- Only browser-specific capabilities stay as new code: IndexedDB, Service
  Worker, ZIP/file download, browser-only viewer chrome.
- Every bridge is checked against a backend fixture/hash or sliced 3MF before
  the parallel implementation is removed.
- A parallel path is deleted once its bridge works; two active paths are not
  acceptable.
- Desktop/OS capabilities are outside local-Web migration. Installed-slicer
  detection and launch, Workshop process backends, native filesystem/dialog
  routes and desktop-only settings stay desktop/backend; the browser-local
  runtime rejects them with a stable `desktop_only` error and the local UI does
  not expose their actions. They are not counted as missing Web features.
- The target is one generic local backend bridge (existing routes/core plus a
  shared request/response/file/session transport), not one adapter per
  feature. A new feature extends the generic bridge; it must not add another
  `local_*.py` entry point or copy route logic. If a native dependency blocks
  the bridge, record the blocker and stop rather than reimplementing.

## A2 — isolated pixel cleanup

Status: Done on `ykai55/fix/local-pyodide-bridges`.

The pipeline worker now runs the shared Python cleanup through Pyodide:

- `frontend/src/wasmLocal/python-bridge/local_algorithms.py:cleanup_label_grid()`
  builds `material_matrix = recipes[labels]`, calls
  `cleanup_isolated_pixels_with_target_map()`, and returns cleaned labels plus
  the changed-label count. The target-label side channel keeps target identity
  when different targets share one recipe.
- `frontend/scripts/sync-wasm-local.mjs` copies
  `core/isolated_pixel_cleanup.py` and `api/structured_logging.py` into
  `frontend/public/wasm-local/python/` with a missing/empty-file check.
- The worker writes preview/mesh labels and the recipe table to MEMFS and reads
  the cleaned labels back; `runLocalCleanup()` is the only new browser glue.
- `cleanupIsolatedLabels()`, `stackIdsForRecipes()` and the old call sites are
  deleted. A missing or short recipe table still falls back to label-only
  stacks, matching the old `stackIds = null` semantics.
- `replaced` is derived by comparing cleaned labels with the input. Every
  strict isolated pixel is replaced, so it equals the isolated count without a
  second JS detector.

Verification: `localCleanup.test.ts` runs an 11×13, 5-layer, 4-recipe fixture
with an interior isolate, border isolates, tile-edge isolates
(`_CLEANUP_TILE_EDGE = 4`) and a shared-recipe target pair, and compares both
labels and the count with `core.isolated_pixel_cleanup.py`. Browser runs at 4,
6 and 8 materials produced `isolated == replaced` for cleanup-on and zero for
cleanup-off.

## A3 — auto dynamic range

Status: Done on `ykai55/fix/local-pyodide-bridges`.

The local JS Cineon table/curve block is deleted. The pipeline imports
`apply_dynamic_range()` and `dynamic_range_target()` from
`frontend/src/wasmLocal/python-bridge/local_algorithms.py`, which call the
original `compute_target_l_range()` and `apply_auto_dynamic_range()` from
`core/pipeline/processing_ops/dynamic_range_compressor.py`. The same sync
script copies that module into `frontend/public/wasm-local/python/`.

Targets:

- catalog/material path: the worker writes `catalog.arrays.lab` (true L*
  0–100) to MEMFS; Python reads it and calls `compute_target_l_range()`;
- LUT path: `dynamic_range_target(lut_rgb=...)` uses the shared
  `rgb_to_true_lab()` float-RGB conversion, the same value now exported by
  `load_lut()` as `lut_true_lab`.

Backend fix: `core/pipeline/processing_ops/lut_loader.py` now returns
`lut_true_lab`, computed by the shared `rgb_to_true_lab()` helper in
`dynamic_range_compressor.py`, and `core/image_processing.py` passes it to
`compute_target_l_range()` instead of the OpenCV 0–255 `lut_lab`. Previously
the LUT target range was taken from the OpenCV encoding, so its span was
2.55× the true L* span and could exceed the source span; in that case
`apply_auto_dynamic_range()` returned `target_not_narrower` and skipped
compression. The new behavior applies compression whenever the LUT's true L*
range is narrower than the source. Material-archive and catalog paths already
used true L* and are unchanged.

The `dynamicRange` payload keeps `applied`, `reason`, `src_l_range`,
`tgt_l_range` and the `enabled` flag; skipped compression returns the input
image unchanged.

Verification: `localDynamicRange.test.ts` runs the Python
`_remap_l_channel`/`apply_auto_dynamic_range`, keeps the three existing
256-entry SHA-256 table goldens, compares 16×256 gradient output hashes at
three target ranges, and loads a real two-color LUT through `load_lut()` to
prove the fixed true-L* target applies while the legacy 0–255 target is
`target_not_narrower`. Backend regression coverage is in
`tests/test_lut_loader_unit.py` and `tests/test_image_processing_unit.py`.

## A4 — LUT parsing/apply

Status: Done for 4/5/6/8-color parsing, recipes, resolution, quantization,
exact matching, Precise color matching and Hue protection. Parsing and recipe
reconstruction run through the shared Python manager in Pyodide; the raster
path uses the backend 10 px/mm grid and shared quantizer, and matching calls
`lut_color_matcher.match_db_colors` through SciPy. Precise matching passes the
same filtered `lut_rgb`/`lut_lab` and KDTree to LUT-constrained K-Means and
matching; Hue protection builds `HueAwareColorMatcher` from those rows and is
disabled when precise matching is on, exactly like `LuminaImageProcessor`.
5-Color Extended uses the backend's six-layer 2468 recipes, five `ColorSystem`
slots and Air (-1) members.

Shared backend refactor:

- `utils/lut_manager.py` now owns the 6-color Smart 1296 asset loader
  (`_legacy_smart_6color_stacks`), used by
  `_legacy_standard_stacks_for_count(1296)`. `lut_loader.load_lut` calls that
  helper instead of importing `core.calibration`, so the 6-color path no longer
  reaches `fatcat_metadata_neroued`.
- `utils/lut_manager.py` also owns `_legacy_smart_5color_stacks()`, which reads
  the committed `assets/smart_5color_stacks.npy` (2468×6 int32) and returns the
  rows in Top2Bottom order. The asset stores the 1024 air-padded base rows and
  the 1444 extended rows exactly as `select_extended_1444_colors()` produced
  them. `_legacy_standard_stacks_for_count(2468)` and the `lut_loader` 5-color
  branch use it directly, so the 2468 path no longer imports
  `core.calibration` or native modules. Asset file SHA-256:
  `ec9866d9570a74a6c41477e77290f5eb1563d225dca6d71d4acaa0d374aba605`;
  runtime array SHA-256:
  `17719a8da0b5d4b9b2e784b402ccec7a458f31844e28c9a2ba7ffc96e56e351f`.
- `LUTManager._legacy_4color_runtime_rows()` owns the 4-color channel remap,
  blue-like outlier filter and Top2Bottom rebuild. `lut_loader.load_lut` and the
  browser bridge both call it; the loader logic was moved, not duplicated.
- Backend tests in `tests/test_lut_loader_unit.py` assert the 1296 helper is
  byte-equal to `get_top_1296_colors()` (after the same order conversion), the
  2468 asset is byte-equal to `select_extended_1444_colors()` plus the padded
  base rows, the 5-color fixture keeps its `lut_rgb`/`ref_stacks` SHA-256 and
  six layers without importing `core.calibration`, the 4-color helper is
  byte-equal to `load_lut`'s `lut_rgb`/`ref_stacks`, and the five frozen
  fixtures keep their SHA-256 values.

Vendored `msgpack`:

- Wheel: `msgpack-1.1.1-cp313-cp313-pyodide_2025_0_wasm32.whl`.
- Source: `https://cdn.jsdelivr.net/pyodide/v0.28.0/full/` (the wheel named by
  the pinned `pyodide-lock.json` v0.28.0 entry `msgpack`, version `1.1.1`,
  `depends: []`, `imports: ["msgpack"]`).
- SHA-256: `e110bd4e9ab1ec13420a6d482aebaf6e77c238d94b47d345422d1a1499534c73`.
- Installed under the kernel vendor directory
  `integration-app/offline-runtime/vendor/pyodide/v0.28.0/`; it is copied by
  `sync-wasm-local.mjs` with the rest of the Pyodide runtime and is not
  committed here.
- The worker `loadPackage` list now includes `msgpack`. A real browser LUT
  import/generation through `utils/lut_manager.py` verified the import; a
  missing module would fail before any LUT metadata is returned.

Vendored `scipy` and `openblas`:

- SciPy wheel:
  `scipy-1.14.1-cp313-cp313-pyodide_2025_0_wasm32.whl`.
- Source:
  `https://cdn.jsdelivr.net/pyodide/v0.28.0/full/scipy-1.14.1-cp313-cp313-pyodide_2025_0_wasm32.whl`.
- SHA-256:
  `4e1b9bf1d135ab3f81e65653988cdfe6fb05a703938b35d1397ab7b327dc2251`.
- OpenBLAS archive: `openblas-0.3.26.zip`, the lock's dependency of SciPy.
- Source:
  `https://cdn.jsdelivr.net/pyodide/v0.28.0/full/openblas-0.3.26.zip`.
- SHA-256:
  `c0beb80dfe34e9c55f4da8a90bf7479278cc7833c20c4498dd0475a08457369e`.
- Both are installed under the kernel vendor directory
  `integration-app/offline-runtime/vendor/pyodide/v0.28.0/`, copied by
  `sync-wasm-local.mjs` and not committed here. The hashes match the pinned
  `pyodide-lock.json` v0.28.0 entries.
- The worker loads SciPy separately after the base packages and records
  `scipy_load_ms`; the local LUT pipeline records `scipy_import_ms`. On a
  Chromium 156 headless run (Chrome DevTools Protocol, static local build),
  cold `loadPackage(["scipy"])` took 1124 ms (13.26 MB wheel + 1.92 MB
  OpenBLAS; resource fetch 61.6 ms and 5.5 ms, installation dominates), cold
  `import scipy.spatial` in the worker took 812 ms, and the next import took
  0 ms. After the 10 px/mm alignment, the 4c/6c/8c LUT generations measured
  371.6/310.4/309.8 ms in the pipeline worker and 2.84/2.70/2.77 s total for
  the same 48×60 mm image; the 3MFs were 1,700,464/1,708,906/1,840,337 bytes.
  These are measurements, not a target.

Bridge:

- `frontend/src/wasmLocal/localLutBridge.ts` posts the original LUT bytes and
  filename to the pipeline worker, expects the camel-case metadata contract,
  and keeps the RGB/recipe tables as `Uint8Array`/`Int32Array`.
- Worker message `lut` writes `/tmp/lut/<basename>` in MEMFS, imports
  `local_lut_bridge.load_local_lut`, and calls
  `LUTManager.load_lut_with_metadata`. The Python glue only validates the
  4/5/6/8-color local subset, derives slots/palette/swatches from the shared
  `ColorSystem`, and reports typed errors; it does not parse or rebuild recipes
  itself. Returned recipes may contain `-1` Air members: they are real layers,
  so the bridge validates them against `[-1, slot_count)` instead of rejecting
  them. `5-Color Extended` requires six-layer recipes and five slots; the
  standard 4/6/8-color modes keep five layers.
- The bridge returns color mode, row/layer counts, slots, slot colors, backing
  index, base channel, palette, swatches and dropped/remap diagnostics, plus
  binary RGB and recipe tables.
- `local_lut_bridge.py` keeps a bounded four-entry cache of matcher-ready
  runtimes keyed by `SHA-256(raw bytes + "\0" + filename)`. Each entry holds
  the filtered `lut_rgb`, Top2Bottom `stacks`, the matcher's own
  `_rgb_to_lab` table, a SciPy `KDTree`, slots/palette and base channel.
  `load_local_lut(..., require_runtime=True)` returns a `handle`;
  `match_centers(handle, centers_u8, hue_weight=..., chroma_gate=...,
  use_lut_constrained=...)` calls `match_db_colors` and returns one row index
  per centre. With Hue protection on it builds the same
  `HueAwareColorMatcher` from the cached rows as `LuminaImageProcessor`;
  precise matching zeroes the hue weight first. The 4-color remap/filter and
  5/6/8-color Smart stacks are the same rows returned as recipes.

Five-color local path:

- The plan takes `color_layers` from the LUT runtime (6 for `5-Color Extended`,
  5 for the standard modes) instead of the material-layer UI value, and keeps
  the LUT's five slots as the palette. `.lum` import/export writes and
  re-establishes the six-layer LUT project.
- `core/layer_stack_meshing.py` is the shared recipe-expansion and per-material
  mesh entry point used by both the backend and the Pyodide mesh worker. It
  maps a `-1` recipe member to an empty layer while the layers above and below
  keep their geometry; the shared mesher then emits no surface for that
  cell/layer and every component stays watertight.
- Node tests cover the bridge RGB/recipe hashes against `load_lut`, the shared
  matcher for 200 centres, the five-color palette, air-recipe previews and an
  air member meshed with valid surrounding layers.
- Chromium 156 CDP on a fresh static port (no API proxy) imported the
  `Aliz/PETG/5色` fixture, previewed six layers and five slots, generated a
  2.95 MiB Production 3MF in 2.98 s (pipeline 0.15 s, mesh 2.82 s, write
  0.31 s), and made zero `/api`, `/health`, `/convert` or `/extractor`
  requests. The 3MF had five watertight, winding-consistent objects
  (White/Red/Yellow/Blue/Black), 5 filaments, `color_layers: 6`,
  `backing_layers: 15`, total volume 4701.40 mm³ and a 48 × 60 × 1.68 mm
  bounding box.
- The worker receives `lutHandle` with the LUT config and
  `PYTHON_PIPELINE` calls `match_centers`; `_legacy_lab`, `_lab_lch`,
  `_match_legacy_lut` and its local tie-break/neutral-preference loops are
  deleted. The raster analysis itself is delegated to
  `local_pipeline.run_browser_high_fidelity_raster`, which calls the shared
  scale and quantizer; recipes, cleanup and dynamic range keep their existing
  shared implementations.
- `lut_color_matcher.match_db_colors` is the public DB-only wrapper over
  `_match_colors_to_db`; existing callers are untouched.
- `sync-wasm-local.mjs` copies `config.py`, `core/native_reference.py`,
  `core/predictive_lut.py`, `core/recipe_order.py`,
  `core/five_color_combination.py`, `core/recipe_swatch.py`,
  `core/pipeline/preview_color_utils.py`,
  `core/pipeline/processing_ops/lut_color_matcher.py`,
  `core/pipeline/processing_ops/raster_scale.py`,
  `core/pipeline/processing_ops/raster_quantize.py`,
  `core/pipeline/processing_ops/color_histogram.py`,
  `core/pipeline/processing_ops/bilateral_filter.py`,
  `core/pipeline/processing_ops/median_filter.py`,
  `core/pipeline/processing_ops/kmeans_quantizer.py`, `utils/lut_manager.py`,
  the bridge modules and `assets/smart_6color_stacks.npy` /
  `assets/smart_8color_stacks.npy` into the generated runtime. Assets live under `python/assets/`, so
  `config.get_asset_path()` resolves them from `/tmp/python/assets/`.

Five-color through the generic bridge:

- `localFiveColor.ts` and `local_five_color.py` are removed. The existing
  Five-Color Query dropdown still resolves the browser-local library display
  name; `localBridgeLut.ts` reads the original IndexedDB bytes, uploads them
  through the existing `/api/lut/upload` route and caches the backend name.
- `fiveColorStore` calls the real `/api/five-color/base-colors`, `/query`,
  `/match-color` and `/generate-swatch` routes for every operation. Base
  colors, palette names, combinations, query results and card coordinates come
  from the same `core/five_color_loader.py` / `ColorQueryEngine` path as the
  backend router.
- Recipe swatches post the same request to `/api/five-color/generate-swatch`.
  The route builds the shared `core/recipe_swatch.py` layout and legend and
  writes the normal FatCat/`neroued_3mf` package server-side in Pyodide, so the
  UI keeps its standard download and preview fields and the file carries slicer
  project settings.
- The bridge tests cover LUT staging, base-color/query/match calls, the
  localized missing-LUT error and the writer route response.

Byte equality (SHA-256 of `lut_rgb` / `ref_stacks` against `load_lut`):

| Fixture | lut_rgb | ref_stacks |
|---|---|---|
| 4c CMYW | `7ad4a4fc…607ee9` | `865a4708…836906` |
| 4c RYBW | `d5a4e7d2…94273` | `865a4708…836906` |
| 6c CMYW | `e79b5eb0…31a88` | `e0b829dd…266c63` |
| 6c RYBW | `d65bdebb…159ee8` | `e0b829dd…266c63` |
| 8c | `a23e79f4…bf9d8e` | `688a08fd…aef7d2` |

The same values are asserted by `localLutBridge.test.ts` through the real
Python bridge and by `tests/test_lut_loader_unit.py` through `load_lut`.

Deleted after the bridge: `localLutParser.ts`, `localLutApply.ts`,
`localLutColorSystems.ts`, `localLegacyStacks.ts`,
`scripts/generate-local-legacy-stacks.mjs`, `localLutParser.test.ts` and
`localLutApply.test.ts`. Deleted after the matcher slice:
`_match_legacy_lut`, `_legacy_lab` and `_lab_lch` in the worker override.

Parity:

- The CPython bridge test loads the 8-color LUT and compares
  `match_centers` with `match_db_colors` for 200 deterministic centres
  (20 neutral greys plus 180 RGB centres from `default_rng(20261127)`).
  It reports 0/200 mismatches and also freezes that output, so a shared
  matcher change fails the test and needs review. The known
  `[200, 248, 20]` tie case maps to row 2244 (`RGB [233, 234, 60]`) on both
  sides. This replaces the earlier 3/200 local approximation.
- Browser generation completed for the 4c, 6c and 8c frozen LUTs with no
  `/api`, `/health`, `/convert` or `/extractor` request.

### A4.1 Resolution and quantization

The local raster path now follows the backend high-fidelity order exactly:

1. decode to RGBA;
2. `high_fidelity_target_size()` from
   `core/pipeline/processing_ops/raster_scale.py` resolves
   `target_w = int(target_width_mm * 10)` and the source-aspect height;
3. NEAREST resize to that grid;
4. the shared auto dynamic-range compressor;
5. `quantize_high_fidelity_raster()` from
   `core/pipeline/processing_ops/raster_quantize.py` runs bilateral sigma 10,
   median kernel 0 and the shared K-Means quantizer; with
   `use_lut_constrained=True` it receives the same filtered LUT rows and KDTree
   that matching uses, reproducing
   `_prepare_high_fidelity_images(..., use_lut_constrained=True)`;
6. `palette_scope="all"` (LUT) counts every quantized colour through
   `count_visible_rgb()` on the full grid, the same colour set as
   `_unique_rgb_rows_fast` (including colours that survive only in
   transparent regions); material-archive runs use
   `palette_scope="visible"` and `count_visible_rgb(quantized, mask_solid)`,
   the same palette rule as `_run_material_archive_branch`;
7. `match_centers()` resolves LUT indices and recipes through
   `match_db_colors`; when Hue protection is on it passes a
   `HueAwareColorMatcher` built with `hue_weight=0.5` and the stored
   `chroma_gate`, and precise matching forces `hue_weight=0` first;
8. shared isolated-pixel cleanup runs on palette labels, then
   `mask_solid` (`alpha >= MIN_PRINTABLE_ALPHA`) writes `-1` air labels,
   mirroring `_apply_cleanup` followed by `_finalize_process_result`.

The old worker `cv2.kmeans` block, its 200,000-pixel random sample, its
`kmeansAttempts`/`kmeansIter`/`kmeansEps` configuration, the luma palette sort
and the 120×150 mesh grid are deleted. Mesh labels are produced on the target
grid. The 300×375 preview is a display-only centre-sampled downsample of those
labels and never drives generation.

Parity: `localPipelineParity.test.ts` runs the fixed 64×48 fixture with the 8c
LUT. It compares the local palette, LUT indices, recipes, cleaned material
matrix and matched RGB with `LuminaImageProcessor.process_image()` on the same
target width. A second case enables precise matching with
`use_lut_constrained=True` (and a requested hue weight, which the processor
must ignore); it checks the filtered LUT rows, palette, indices, recipes,
matrix and matched RGB. A third case enables Hue protection with
`hue_weight=0.5` and `chroma_gate=25` and checks the same outputs plus that the
hue-aware match differs from plain DB matching on both sides. A 200×150
transparent fixture repeats the base comparison for `mask_solid`,
palette/indices/recipes, the cleaned `material_matrix` including `-1` air
cells, and matched RGB on non-air cells; it also asserts every air label is
`-1`. The same fixture with `palette_scope="visible"` is compared with
the shared `count_visible_rgb(quantized, mask_solid)` used by the
material-archive branch: transparent-only quantized colours are absent, and
opaque images keep identical all/visible palettes and labels. The backend test
`tests/test_raster_quantize_unit.py` pins the
extracted quantizer to the previous inline bilateral → median → K-Means
sequence and pins `_calc_dimensions` to the shared scale. A second browser test
patches the shared quantizer, asserts it is called once, and compares the
resized RGB with a direct NEAREST resize.

Air labels are `int16` at the worker boundary (`-1` cannot collide with a
palette index). The mesh worker keeps `-1` in every colour layer and in the
backing footprint, so the shared mesher skips those cells instead of emitting
side, top or bottom faces. The 2D material maps paint air with alpha 0 rather
than palette index 0, and the same grid feeds the mesh worker and 3MF writer.

Remaining differences (verified):

- Fully transparent input: the local worker fails before meshing with
  "no printable pixels", while the backend image processor can return an
  all-air material matrix.
- Crop/edit: replacement regions, recipe overrides, free colours and colour
  remaps stay backend-only; `inspectLocalWasm` rejects them.
- Project workspace: the existing center, save/open, recent catalog and revision
  history are shared UI over generic IndexedDB stores; converter restore uses
  the bridge preview and local LUT/template resources. RAW input and the
  vectorizer now use the real `rawpy` and `neroued_vectorizer` Pyodide wheels;
  projects that require a Workshop runtime keep the real unsupported-workspace
  error.
- SVG: vector and high-fidelity SVG input route through the generic bridge to
  the shared `resvg_py`, `lumina_svg_core`, `mapbox_earcut`, `manifold3d`,
  rasterio and Shapely 2.2 paths. Raster-only batch/local plan validation still
  rejects SVG, so batch mode remains raster-only.
- Predictive matching remains backend-only. The five-of-eight
  color-combination query, the 5-Color Extended 2468 LUT apply and Hue
  protection are local; the query stages its IndexedDB LUT through
  `/api/lut/upload`, then uses the real `/api/five-color/*` query, match and
  swatch routes and the vendored writer.
- Crop/rotate and separate material-archive sources remain outside the direct
  local pipeline. Outline, transparent coating, cloisonné, keychain loop,
  relief, fridge-magnet cavities, model surface, puzzle and large format are
  selected through the local bridge capability block and run the existing
  backend preview/generate routes; they are not reimplemented locally.
- Mesh output contract: the local path writes Production metadata through its
  own mesh worker/FatCat request shape; it is not the backend's native mesh
  writer.


## A5 — `.lum` parser

Done. `frontend/src/wasmLocal/lumProject.ts` reads the container through
`frontend/src/project/archive.ts::parseProject` and resolves the converter
document through `frontend/src/project/converterPayload.ts`. That module owns
`ConverterPayload`, schema 1/2 validation and resource-reference checks;
`converterAdapter.payloadOf()` calls the same reader. Legacy schema 1 payload
conversion lives in `frontend/src/project/converterLegacyPayload.ts`, so payload
validation is independent of the editor replay API.

`frontend/src/wasmLocal/localProjectImport.ts` keeps the local supported
subset (4/5/6/8-color LUT projects or 4/6/8 material colors, 0.08 mm layers,
1.2 mm backing, single-sided, no editor/batch/Workshop state), resolves the
strict Bambu device, applies local capability decisions and extracts nested
`materials.zip` with size/path checks. Bridge-backed geometry and vector
settings are restored through the shared `restoreConverterRecipe` mapper;
heightmap and model-surface assets use the normal project asset references,
and model restore re-uploads/selects through the existing model-surface routes.
Vector and geometry batch mode remains outside the direct batch plan and keeps
the real per-file validation error.

The regression test in `lumProjectImport.test.ts` builds a `.lum` with
`serializeProject` and compares the shared reader with `payloadOf()` on color
mode, target width, quantization, layer count/height, cleanup, auto dynamic
range and selected material directories. The kernel `integration-app/lum-project.js`
remains unused because it is less strict.

## A6 — batch UI/results

Done. `frontend/src/wasmLocal/localBatchResult.ts` maps the local manifest and
archive into the shared `BatchResponse`/`BatchItemResult` shape. It keeps the
real `success`/`failed`/`skipped`/`cancelled` statuses, attaches per-file 3MF
and ZIP blob URLs, and creates an explicit revoke function. The local store
revokes those URLs on reset, before a new run and on panel unmount.

`BatchResultSummary` now shows skipped and cancelled counts and lists them
separately from failures; backend batch responses keep their existing display.
Per-item download names come from the response headers on the backend page,
where `filename` is the uploaded source image, so the component uses item
filenames for `download` only when the caller opts in (browser-generated
results).
`LocalBatchPanel.tsx` renders `<BatchResultSummary result={presentation.response} />`
and keeps only the queue, progress, cancel and clear controls plus the ZIP
transport. Duplicate preview/result rows and the custom result card are gone.
Local manifest warnings are free-form strings without stable codes, so the
adapter leaves `warnings` empty instead of inventing backend warning codes.

## A8 — worker overrides

The overrides are still whole-file copies:

- `runtime-overrides/pipeline-worker.js`: 2169 lines (kernel 1675)
- `runtime-overrides/mesh-worker.js`: 927 lines (kernel 521)

They now have a recorded baseline and a reviewable hunk disposition. The
kernel checkout remains unversioned, so the lock is the version:

- `frontend/scripts/wasm-local.lock.json` records the SHA-256 of all 48 kernel
  runtime files copied by `sync-wasm-local.mjs` (the 13 single files plus the
  files in the five vendored directories), the two tracked overrides, the 63
  copied Python bridge files/assets and the 107 generated outputs.
- Kernel baseline for this revision:
  - `integration-app/pipeline-worker.js`: `6a05bd9c4a731d40016039ec849a853ac78805c9b22db3407867a1a0b1c0cf05`
  - `integration-app/mesh-worker.js`: `34616c26979d9d7ae4cbbc350bd07f54e3e646fc20aee37296611de794b1020b`
- `node scripts/sync-wasm-local.mjs` verifies the kernel hashes before
  touching `public/wasm-local` and verifies the generated outputs after
  copying. A changed kernel fails with the path, expected hash, actual hash and
  the review/update command. Overrides are this repository's source, so an
  override edit only prints a notice to refresh the lock; it never blocks a
  build.
- `node scripts/sync-wasm-local.mjs --check` verifies the baseline and copies
  into a temporary directory to compare generated hashes without touching
  `public/wasm-local`. `--update-lock` records a new baseline after the
  override review below.
- `frontend/scripts/__tests__/wasm-local-lock.test.mjs` runs the real script
  against temp kernel fixtures: a matching lock passes; changed kernel,
  tampered generated hash, and an unrecorded file in a locked directory fail.

The offline runtime also vendors the Python packages used by the shared LUT
merger and details parser. `colormath==3.0.0` is sdist-only on PyPI:
`python -m pip wheel colormath==3.0.0 --no-deps --no-binary :all:` produces a
pure-Python wheel with SHA-256
`2eae5aee7d0736b43c6bcd9bb3248dca34f0b1d02c5b1a22aabf8335cf8bbbc9`.
`networkx-3.4.2-py3-none-any.whl` has SHA-256
`df5d4365b724cf81b8c6a7312509d0c22386097011ad1abe274afd5e9d3bbc5f`.
`trimesh-5.2.2-py3-none-any.whl` (the backend version) has SHA-256
`579ab2cf8e4eef32d15b2915843f16dac87c8142530c833309c28c3e54dee7c9`.
All three live in the kernel's
`integration-app/offline-runtime/vendor/python-packages/` directory and are
hashed by the wasm-local lock. The worker loads networkx through
`pyodide.loadPackage([local wheel URL])` and unpacks colormath and trimesh into
MEMFS at `/tmp/python-packages`, then adds it to `sys.path`; no runtime network
or micropip call is used.

Both override headers now list the local changes. `mesh-worker.js` reports
real `mesh_ms`/`write3mf_ms` timings (summed across print roles);
`build_ms`/`validate_ms` stay zero because the shared Python mesher builds and
validates in one call. `localExport` consumes `worker_total_ms` and
`write3mf_ms`; the others are diagnostic fields in the stage message.

### Hunk disposition

`U` = shared feature, move to the versioned kernel and delete from the
override. `G` = browser glue, stays local (MEMFS, Pyodide packages, worker
messages, fetch/FS wiring). `P` = local page contract, stays local (result
shape, catalog report, progress copy, support gates). `R` = refactor that
disappears when the related upstream change lands. Line numbers are the kernel
hunk starts from `diff -u <kernel> <override>`.

| Hunk | Change in `runtime-overrides/pipeline-worker.js` | Disposition |
|---|---|---|
| L1 | Override header and local-change list | Keep |
| L70 | `state.pythonModules` cache | G |
| L101 | `enableCleanup` / `autoDynamicRange` config | U (A2/A3) |
| L116 | `catalogSource: "lut"` and LUT config fields | U (A4) |
| L149 | msgpack package and `PYTHON_MODULES` / `ensurePythonModules` | G |
| L554 | Fail closed for non-4-material project catalogs | U |
| L855 | LUT load/matcher and auto dynamic-range blocks in the Python pipeline | U (A3/A4); matching calls the shared Python matcher |
| L929 | LUT indices and recipes in the Python result | U (A4) |
| L948 | Compressed source feeds the mesh resize | U (A3) |
| L983 | `dynamic_range` fields in the Python result | U (A3) |
| L994 | `lut_indices` / `lut_recipes` in the Python result | U (A4) |
| L1006 | `LOCAL_CLEANUP_PIPELINE` wrapper | U (A2) |
| L1230 | FatCat `requestKey` / `projectRole` result fields | U |
| L1295 | `runLocalCleanup`, `LOCAL_LUT_PIPELINE`, LUT filename and bridge helpers | G |
| L1305 | 4/5/6/8-color LUT input validation | P support gate; input checks U with A4 |
| L1315 | LUT bootstrap, Python-module load, dynamic-range target file | G |
| L1331 | `PIPELINE_CONFIG` fields, LUT/reference branch, progress copy | P and G; fields U with A3/A4 |
| L1359 | LUT recipes/backing, cleanup stage, no invented backing slot | U (A2/A4, backing) plus P result handling |
| L1457 | LUT bypasses `paletteCompare` | P |
| L1471 | LUT branch of `catalogSummary` | P |
| L1541 | `enableCleanup` / `autoDynamicRange` in result settings | P |
| L1548 | LUT candidate/best-index and backing result fields | P |
| L1583 | `stage.dynamic_range_ms` | P |
| L1591 | Cleanup/search stage fields and null-safe LUT env | P |
| L1634 | `lut` worker message handler | G |
| L1655 | `fatcat-error` `requestKey` / `projectRole` | U |
| L304 | Offline colormath/networkx wheel loader for the shared merger | G |
| L1644 | `lut-op` bridge for info/merge/compare/details and the merged-file save | G |
| L2324 | `lut-op` worker message handler | G |

| Hunk | Change in `runtime-overrides/mesh-worker.js` | Disposition |
|---|---|---|
| L1 | Override header and local-change list | Keep |
| L57 | `requestProductionParts` `requestKey` / `projectRole` | U |
| L139 | `buildModel` renamed to `validateMeshMessage` | R |
| L150 | Recipe/role expansion moved to the shared `core/layer_stack_meshing.py`; -1 Air recipe members | U plus local Air contract |
| L193 | Palette return removed; `shiftRoleMeshZ` added | U (separate backing) and R |
| L257 | `meshRole` returns role-tagged parts and validations | U plus P viewer contract |
| L304 | `packProject`; compact `part_id`; full palette in facts | U (ids/materials) plus P `viewerMeshes` |
| L345 | `rootPatchMs` removed | R |
| L355 | Production writer uses the packed project | R |
| L394 | neroued fallback writer uses the packed project | R |
| L419 | Custom writer uses per-role parts and title | U (separate backing) |
| L433 | `handle` role split, ZIP packaging, per-role stats, timings | U (separate backing/ZIP) plus P stats |
| L485 | Real `build_ms` / `validate_ms` | P diagnostics |
| L496 | Production response lookup by `requestKey` | U |

Summary by disposition:

- Upstream: the A2 cleanup block, A3 dynamic-range block, A4 LUT block
  (including the shared matcher call), fail-closed project catalog/backing,
  Production compact ids and full material palette, FatCat
  `requestKey`/`projectRole`, and separate-backing roles/ZIP.
- Browser glue: Python MEMFS/module loading, the Pyodide package list
  (msgpack, SciPy/OpenBLAS, the vendored networkx/colormath wheels), LUT
  bridge and management-operation messages, filename handling, the runtime
  handle/cache lifetime, the `lut` and `lut-op` worker messages, and the
  merged-file save back to IndexedDB.
- Local page contract: `LocalWasmInput` → worker config mapping, 4/5/6/8 LUT
  support gates, result fields (`cleanup`, `dynamicRange`, LUT catalog
  summary, `package`/`projects`, `viewerMeshes` roles), catalog report and
  stage/env diagnostics, progress copy, IndexedDB/ZIP/batch/project subset
  validation, and the mesh stage timings.

### Remaining A8 work

1. Version the kernel (commit or release) and upstream, in order:
   Production ids/materials, worker `requestKey`/`projectRole` protocol,
   fail-closed catalog/backing, separate-backing roles and ZIP, then the A2/A3
   cleanup and dynamic-range blocks, then the LUT block with its shared
   matcher call.
2. After each upstream change, delete the corresponding `U` block from the
   override, update the header and this table, and run `--update-lock`.
3. When no `U` blocks remain, delete both whole-file overrides and the
   `OVERRIDES` branch in `sync-wasm-local.mjs`.
4. Keep the local page contract and browser glue; they have no kernel
   equivalent.
5. Upstream the LUT matcher and the raster-scale/quantizer calls with the rest
   of the A4 block; no local matcher or K-Means fork remains.
6. Consider running `node scripts/sync-wasm-local.mjs --check` in the build or
   CI gate once a kernel checkout is available there.

No patch-application system was added: the lock makes the whole-file override
reproducible, and the hunk table makes it reviewable.

## A9 — dynamic candidate catalog

Status: Done on `ykai55/fix/local-candidate-catalog`.

The browser no longer owns a candidate-catalog implementation. The pipeline
worker extracts `materials.zip`, calls `local_catalog.build_catalog()`, and
that bridge calls the shared pure module
`core/material_candidate_universe.py`. The kernel
`integration-app/catalog_builder.py` is no longer copied by
`sync-wasm-local.mjs`; the generated runtime has no `catalog_builder.py`
entry, and the worker has no `ensureCatalogBuilder` fetch or
`catalogBuilderText` state.

Backend path (identical for desktop conversion and the browser bridge):

1. `core.material_dynamic_solver.load_or_build_persistent_dynamic_catalog`
   builds the cache key and calls
   `_build_dynamic_candidate_catalog_from_runtimes`.
2. Each layer is loaded by
   `core.material_lut_provider.load_dynamic_candidate_runtime` with
   `MaterialCandidateCacheConfig.persisted_for_budget(per_layer_budget)`.
   Fixed-layer local generation uses a one-layer span, so
   `per_layer_budget = PREVIEW_SAFE_CANDIDATE_BUDGET = 1_048_576`; wide
   dynamic ranges share the same base budget through
   `dynamic_per_layer_candidate_budget`.
3. `build_material_candidate_runtime` sorts the palette with
   `canonical_palette_order` (six-decimal optical fingerprint) and
   `select_candidate_recipes` produces the rows:
   - `M ** N <= budget`: the complete little-endian recipe space in
     `_recipe_space_chunk` order;
   - otherwise: pinned uniform rows plus pair-ramp anchors, then
     deterministic SciPy Sobol chunks. Seed is `0` by default; each chunk uses
     `seed + chunk_index`, `batch_recipe_count = 524_288`, and the preview
     budget's evaluated-candidate multiplier is `8`. A 64³ Lab-cell selector
     replaces duplicate-cell rows while keeping pinned anchors; layer counts
     at or above `layer_dp_min_layer_count = 11` use the shared layer DP.
4. The dynamic catalog uses `dynamic_material_canonical_order`
   (case-folded directory/name plus optical fingerprint). Runtime recipes are
   mapped from optical enumeration order through
   `canonical_palette_order`, padded at the bottom with the backing index to
   `max_layer_count`, simulated with `forward_batch_model`, converted with
   `linear_to_srgb_uint8`, and deduplicated by packed 24-bit RGB in ascending
   layer order. `max_layer_reachable`, `minimum_actual_layer_counts`,
   `source_indices`, and OpenCV float32 `rgb_to_lab` values follow the existing
   builder. `load_or_build_persistent_dynamic_catalog` remaps recipes to user
   order for callers.

Pyodide-safe versus backend-only:

- Shared and imported by the browser: palette descriptors/orders, exact recipe
  chunks, ramp anchors, low-discrepancy sampling, affine forward prediction,
  Lab-cell selection, packed-RGB deduplication, catalog rows, and the layer DP.
  They use NumPy, SciPy QMC and OpenCV only.
- Backend-only and not imported by the bridge: the persistent catalog cache
  (`material_dynamic_catalog_cache`), candidate-runtime disk load/save,
  thread-pool worker selection, worker diagnostics/logging, inverse
  refinement, and the KDTree lookup runtime. The bridge passes
  `worker_count=1` so Pyodide never starts a thread pool; chunk order and all
  output arrays are independent of that count.

Deleted local code:

- `integration-app/catalog_builder.py` (743 lines) is no longer part of the
  runtime.
- The worker's embedded Python catalog pipeline, `ensureCatalogBuilder`,
  hardcoded `candidate_budget: 1048576`, and its own enumeration, Beer-Lambert
  prediction, packed-RGB deduplication and dynamic-order helpers.
- The per-material `LOCAL_MAX_COLOR_LAYERS` map (4→10, 6→7, 8→6) and its UI
  copy. The local ceiling is now the backend dynamic-catalog limit (30), and
  6×8/8×7 use the shared sampled universe instead of being rejected.

Parity evidence:

- `tests/test_material_candidate_universe_unit.py` freezes the pre-refactor
  SHA-256 of runtime recipes, predicted sRGB/Lab, pin masks, catalog recipes,
  Lab, counts, reachability and source indices for 4×10 (exact) and 6×8/8×7
  (sampled at the full 1,048,576 budget).
- `frontend/src/wasmLocal/__tests__/localCatalog.test.ts` runs the real
  `local_catalog.build_catalog` bridge in CPython and compares rows, colors,
  Lab, recipes, counts, reachability, dynamic order and `enum_to_dynamic` with
  the backend dynamic catalog for the four-material fixture, the four-material
  4×11 layer-DP case, and synthetic 6×8/8×7 palettes. The 4×11 case also
  asserts `candidate_builds[0].layer_dp.algorithm == "layer_dp"`.
- Chromium 156 CDP also generated the four-material 4×11 and 4×12 cases after
  enabling the 30-layer unlock. The worker received `colorLayers: 11/12`
  (`minLayerCount`/`maxLayerCount` equal to the same value), and the result
  carried `candidate_builds[0].layer_dp.algorithm == "layer_dp"` with
  43,284/49,668 DP states. Both 3MFs had four material components and
  bounding boxes of 48 × 60 × 2.08/2.16 mm; the 12-layer case rendered the
  12-layer 3D strip in the dark theme. Measured totals were 10.09 s (pipeline
  7.78 s) and 10.24 s (pipeline 7.89 s); no backend request was observed.
- SciPy 1.14.1 (the pinned Pyodide wheel) and SciPy 1.18.1 (the backend venv)
  produce identical sampled recipe streams for every 6×8/8×7 chunk seed used
  by the 1,048,576 budget, so the sampled rows do not depend on the host SciPy
  version.
- Chromium 156 CDP on a fresh static port (`18991`, no API proxy): 4×5, 6×5,
  8×5, 4×10, 6×8 and 8×7 material generation completed in the dark theme; both
  2D and 3D views rendered; every downloaded Production 3MF had the expected
  material component count and bounding box. No `/api`, `/health`, `/convert`
  or `/extractor` request was observed. Measured total times were 6.94/6.93/
  6.95 s for 4/6/8×5, 7.77 s for 4×10, and 14.82/14.37 s for 6×8/8×7 (6×8
  pipeline 12.57 s, 8×7 pipeline 12.22 s). These are measurements, not
  limits.

Remaining A9 boundary: the browser bridge still owns archive extraction,
MEMFS paths, array hashing and the worker metadata contract; those are
browser-only infrastructure, not candidate logic.

## A11 — shared FatCat target/project/model composition

Status: Done for target, request, model composition and user project templates
on `ykai55/feat/local-3mf-templates`. OrcaSlicer is enabled for the Bambu Lab
machines present in both the BambuStudio table and the OrcaSlicer registry
records; other OrcaSlicer machine families remain open.

The Pyodide wheel `fatcat_metadata-0.1.8` exposes the same public entry points
as the native package: `metadata_target`, `native_project_source`,
`native_project_source_catalog`, `compose_project_settings`,
`compose_model_metadata`, `patch_wipe_tower`, `read_project_layout`,
`serialize_layer_config_ranges`, `metadata_resource_specs`,
`template_import_parts`, `import_template_metadata`, `detect_template_source`,
`resolve_template_build_plate`, `assemble_project_template` and
`validate_template_hardware`. A real Pyodide run of
`utils/fatcat_metadata.py` with `_load_fatcat()` pointing at that module
resolved BambuStudio `02.09.01.70` and OrcaSlicer `2.4.2`, composed one
project and one model for each, and returned the native template import part
paths. No adapter function used by the local path is missing.

Bridge and deleted duplication:

- `frontend/src/wasmLocal/python-bridge/local_fatcat.py` is browser glue. It
  passes the selected registry device to `select_metadata_target`, builds the
  project request with `build_builtin_project_settings_request`, composes it
  with `compose_builtin_project_settings`, builds the model request with
  `build_model_metadata_request`, composes it with `compose_model_metadata`
  and serializes layer ranges through `serialize_layer_config_ranges`. Tower
  placement uses the shared `utils/slicer_3mf_support.py` builders and
  `core/wipe_tower_placement.py`. The only local logic left is the product
  policy (first-layer/backing density, prime-tower off, per-role ranges), the
  wrapper-owned `mesh_stat`/`assemble`/`plate_1.json` fields that FatCat 0.1.8
  omits for generated projects, and deterministic thumbnail PNGs.
- `localExport.ts` no longer builds a project or model request or hardcodes
  `BambuStudio`/`02.09.01.70`; it sends the product facts and layer ranges to
  the worker.
- `fatcat_compose.py`, `tower_adapter.py`, `make_thumbnails.py` and the
  duplicated `wipe_tower_placement.py` are excluded from the generated
  runtime by `sync-wasm-local.mjs`. The shared Python files now copied into
  Pyodide are `utils/fatcat_metadata.py`, `utils/slicer_3mf_support.py`,
  `core/custom_3mf_templates.py`, `core/errors.py`,
  `core/template_material_mapping.py`, `core/machine_registry.py`,
  `core/wipe_tower_placement.py`, `core/machine_process_overlay.py` and
  `machine_registry/registry.json`.
- `mesh-worker.js` applies every FatCat root metadata entry after the neroued
  write, so OrcaSlicer keeps its `OrcaSlicer=2.4.2` root metadata while the
  existing BambuStudio application/version/namespace fields remain unchanged.

Orca evidence:

- `localFatcat.test.ts` runs the real bridge in CPython for both targets. The
  Bambu result keeps `BambuStudio-02.09.01.70`; the Orca result uses
  `application_version` `2.4.2`, `Application` `BambuStudio-02.06.00.51` and
  the `OrcaSlicer=2.4.2` root metadata. Both use the registry-selected
  `bambu-lab:a1-mini` / `nozzle:0.4mm` / `plate:textured-pei` identity.
- Chromium 156 CDP on a fresh static port (`18992`, no API proxy) generated
  the four-material 48 × 60 mm image twice in the dark theme. BambuStudio:
  421.5 KiB, 470 project keys, 16 metadata parts, tower 108/58.25, 6.77 s
  total. OrcaSlicer: 420.1 KiB, 378 project keys, 14 metadata parts, tower
  125/67.25, 6.80 s total. Both files pass
  `validate_production_3mf.py`; both report `watertight`, four material
  components and `production: true`. The Orca file contains
  `OrcaSlicer=2.4.2`, `Application=BambuStudio-02.06.00.51`, four filament
  settings, `layer_height=0.08`, the Orca `Textured PEI Plate` label and no
  Bambu-only `filament_sequence.json`/`cut_information.xml` parts. Both runs
  made zero `/api`, `/health`, `/convert` or `/extractor` requests.

Custom template support:

- `localTemplateStorage.ts` keeps the shared parser's metadata and extracted
  settings in the `lumina-local-3mf-templates-v1` IndexedDB database. The
  original project 3MF geometry is not stored and no `/api/system/3mf-templates`
  request is made.
- `Custom3mfTemplateSettings.tsx` keeps its existing presentation and reuses
  the same list/select/delete UI in LOCAL_ONLY; the local converter action bar
  mounts it beside the device and LUT panels.
- Upload parsing runs in the pipeline worker through `local_template.py`,
  which calls the shared `core.custom_3mf_templates.parse_template`. That
  function is the same archive/metadata path used by the backend
  `import_template`; invalid, geometry-only and unsupported-slicer inputs keep
  the backend's user-facing errors.
- `local_fatcat.py` branches to the backend template policy:
  `select_user_template_metadata_target`, `prepare_template_for_export`,
  `require_template_slot_capacity`, `compose_project_settings` with
  `preserve_source_material_settings`, the shared geometry process fields and
  the shared `DEFAULT_EXPORT_SETTINGS`. Material-archive exports use the
  backend's compact slot policy; LUT exports keep automatic native capacity.
  The local mesh worker emits no tower geometry, so the local template path
  still turns the prime tower off.
- A template failure never falls back to a core 3MF. Slot-capacity failures
  reject the local run with the shared `TemplateSlotCapacityError` message
  before the mesh worker writes a file.
- `.lum` export writes a `converter.template` resource containing the
  self-describing `lumina-local-3mf-template-v1` envelope (metadata plus
  settings) and clears the stored template id. Local import restores that
  envelope, or a backend settings document with `_lumina_template_slicer`, into
  the browser library and selects it. Gap: the local envelope is not accepted
  by the hybrid `/projects/templates` endpoint, so a browser-local `.lum` file
  cannot restore its template in the hybrid web workspace. Other OrcaSlicer
  machine families beyond the Bambu Lab subset also remain open.

Template evidence:

- `localTemplateStorage.test.ts` imports the real eight-slot and two-slot
  project 3MF fixtures through CPython, lists/selects/deletes them and checks
  the `.lum` envelope round-trip. `localTemplateExport.test.ts` compares the
  local template project/model metadata with `BambuStudio3MFWriter` for the
  same fixture and material palette: all 582 project keys, the template's
  print/filament tuning and slot count, the model part/extruder mapping and the
  plate bed type match; the two-slot fixture rejects a four-material palette
  with the shared capacity message. The same fixture imported with an
  OrcaSlicer hint keeps `OrcaSlicer=2.4.2` and the Orca root metadata.
- Chromium 156 CDP on a fresh static port (`18995`, no API proxy) imported the
  eight-slot A1 mini template in the dark theme, selected it, generated a
  four-material 48 × 60 mm project and downloaded 432,692 bytes (422.6 KiB).
  The file has 582 project keys, 16 metadata parts, the template's
  `Bambu_Lumina(...)` print profile and `220 °C`/`0.98` filament tuning,
  four slots, `Textured PEI Plate`, and `custom_3mf_template_id` in
  `Metadata/lumina_local_generation.json`. The run made zero `/api`,
  `/health`, `/convert` or `/extractor` requests.

## A12 — LUT bridge metadata helpers

Status: Done on `ykai55/fix/local-lut-loader-reuse`.

The LUT bridge now uses the same mode/slot decisions as the backend instead of
carrying a second table:

- `utils/lut_manager.py` owns `channel_count_for_color_mode()`,
  `canonicalize_color_mode()` and `reconcile_npy_color_mode()`. The row-count
  reconciliation stays in the manager, so the browser bridge and
  `build_lut_info_from_path()` resolve a directory-only `6c/` NPY to
  `6-Color (CMYWGK 1296)` or `6-Color (RYBWGK 1296)` from the same code.
- `LUTManager.resolve_slot_definition()` returns the ordered slot names,
  lowercase `#rrggbb` colors and backing index. It calls the existing
  `build_palette_preview_colors()` backend resolver and the shared
  `infer_material_archive_base_channel_idx()` for the backing channel; an empty
  palette keeps the `ColorSystem` canonical slots.
- `build_lut_info_from_path()` now prefers the reconciled NPY mode and rebuilds
  a legacy NPY palette when the name-inferred palette belongs to a smaller
  color system. Other LUT formats keep the stored metadata palette.
- `local_lut_bridge.py` keeps only browser response shaping: the UI palette
  dictionaries and the bounded library swatch strip. The backend has no
  equivalent swatch list (LUT info exposes the full palette; apply uses
  per-slot colors), so sampling/de-duplicating measured rows is presentation,
  not a decision table. Deleted from the bridge:
  `_channel_count_for_mode`, `_reconcile_npy_color_mode`,
  `_canonical_slot_definition`, `_canonical_slot_index` and
  `_slot_definition`.

Parity: `tests/test_lut_slot_metadata_unit.py` covers the 4/5/6/8-color and
keyed-JSON fixtures (mode, channel count, slots, colors, backing, base channel
and LUT info palette). `localLutBridge.test.ts` pins the same fields plus the
exact swatch lists through the real Python bridge and compares them with
`LUTManager.resolve_slot_definition()` and
`build_palette_preview_colors()`.

## A13 — five-color runtime loading

Status: Done on `ykai55/fix/local-lut-loader-reuse`.

`core/five_color_loader.py` is the single LUT-to-`ColorQueryEngine` path for
the API router and the browser bridge. It owns NPZ/keyed-JSON/NPY/MSGPACK
loading, palette/color-count application, source extraction and the bundled
stack-asset lookup. `StackFileManager.find_stack_file()` now falls back to
`config.get_asset_path()`, so the same helper finds `assets/smart_*_stacks.npy`
in the backend and `/tmp/python/assets/` in Pyodide.

`api/routers/five_color.py` keeps its URL, cache key, logging and response
shapes; it maps the shared `FiveColorLutError` codes to the same 400/500
messages as before. The Five-Color tab now stages the IndexedDB LUT through
`/api/lut/upload` and calls these routes through the generic bridge;
`local_five_color.py`, its worker ops and `localFiveColor.ts` are removed.

Parity: the bridge store tests cover LUT staging, base colors, query/match and
the swatch writer response. The earlier local runtime parity fixtures remain
referenced by the shared route/core tests. On Chromium 156 CDP (fresh static
port, no API proxy) the dark-theme run imported and generated 4/5/6/8 color
LUTs, loaded five-color base palettes and match results for all four, and
downloaded a five-color recipe swatch through the bridge with zero `/api`,
`/health`, `/convert` or `/extractor` network requests.

## Remaining runtime reimplementations (A10, A14)

The A1–A8 audit covered the app-side `wasmLocal` modules and the two tracked
worker overrides. It did not cover the kernel runtime that `sync-wasm-local`
copies into `public/wasm-local`: that runtime was treated as an external
source and predates the app. The items below are the remaining parallel
implementations found there.

| ID | Local implementation | Reuse target | Blocker / note | Priority |
|---|---|---|---|---|
| A10 mesher | `core/layer_stack_meshing.py` expands palette labels/recipes and roles; the Pyodide mesh worker calls it and hands the per-material arrays to neroued | `core/layered_meshing.py` (2,229 lines), `core/mesh_export_parts.py`, `core/layered_z.py` | Done: the shared mesher runs in Pyodide with the vendored trimesh 5.2.2 wheel plus the existing NumPy/SciPy Pyodide packages; `mesher.mjs` and `mesh-roles.mjs` are no longer synced. | Done |
| A11 FatCat/3MF project composition | `frontend/src/wasmLocal/localExport.ts` builds only the product facts/process/layer ranges; `python-bridge/local_fatcat.py` calls the shared adapter for target, project, model and layer-range composition, including user project templates. The kernel `fatcat_compose.py`, `tower_adapter.py`, `make_thumbnails.py` and `wipe_tower_placement.py` are excluded from the local runtime. | `utils/fatcat_metadata.py`, `utils/slicer_3mf_support.py`, `core/custom_3mf_templates.py`, `core/template_material_mapping.py`, `core/wipe_tower_placement.py`, `core/machine_registry.py` | Target/request/composition and user templates shared. OrcaSlicer works for the Orca Bambu Lab registry subset; other Orca machine families remain open. | Done for Orca targets and custom templates |
| A14 core 3MF fallback | `integration-app/threemf.mjs` (163 lines) writes a core 3MF when the neroued WASM writer is unavailable | `utils/bambu_3mf_writer.py` (project writer) | Fallback only; decide whether browser fallback is a product requirement or should be removed. The Production path already uses neroued + FatCat. | P3 |

## A15 — generic local backend bridge

Status: in use on `ykai55/feat/local-3mf-routes-ui` from `94a832f`.
See [local-backend-bridge.md](local-backend-bridge.md) for the contract,
vendored wheels, measurements and blocker inventory.

The browser runtime imports the real `api.app:app` (219 routes) and runs it
through one generic ASGI transport instead of adding a `local_*.py` entry point
per feature. FastAPI 0.115.12, Starlette 0.46.2 and python-multipart 0.0.20 are
vendored as pure-Python wheels; pydantic/anyio/httpx/shapely/lxml/cryptography
and the other Pyodide dependencies come from the pinned `pyodide-lock.json`.
Generic shims cover the runtime-wide gaps only: single-threaded execution
(inline threadpool/thread/worker-pool execution), loopback request identity for
local-origin guards, an optional packaged backend data archive, and native
modules that cannot exist in Pyodide (`psutil`). `mapbox_earcut`, `manifold3d`,
`resvg_py`, Shapely 2.2 and `lumina_svg_core` are real Pyodide wheels loaded
before the app, not shims.

The existing converter store preview action reached the real
`/api/convert/preview` route with a packed project LUT, then the existing
puzzle settings/hook reached `/api/convert/puzzle-layout-preview` and displayed
the overlay from `/api/files/{id}`. The Extractor tab now reaches the real
rotate, white-balance preview, extract, resolve-cell, manual-fix,
confirm-palette and install-LUT routes; the Material Library tab reaches the
real list route against a packaged material snapshot. The adapter turns file
URLs into blob URLs generically. Fresh static Chromium 156 runs made zero
`/api`, `/health`, `/convert` or `/extractor` network requests. The vendored
`neroued_3mf` side module now writes the calibration board, puzzle pieces,
material and five-color swatches and single-stage kits through the same
routes; other blocked groups and the adapter-reduction order are in the design
document.

Preview-cache editing is now on the same bridge. The local action bar opens the
existing `Color2DOverlay`; the real `/api/convert/preview` session is edited
through the real crop, auto-detect, replace-color, region-detect/region-replace,
replacement-history, free-colors, reset-replacements, gradient-groups and
layer-images routes. `BasicSettings` keeps its crop dialog and auto-detect
button without a LOCAL_ONLY disable. The editor-project gzip export/restore uses
the same route and multipart upload, and the adapter avoids decoding binary
responses as text. No editor state, replacement logic or crop/auto-detect code
was copied into the local runtime. A LUT stored only in the browser's IndexedDB
library is read back as the normal `project_lut` upload by the local bridge
resource helper before `/api/convert/preview` binds it; material-archive
previews and imported projects with a bound `projectLutFile` also work.

The material workbench is on the same bridge: Recipe Query, Gamut Coverage and
Solver Cache keep their existing panels and stores and call the real recipe
preview, gamut coverage/contributions, cache overview and cache-status routes.
Recipe swatch generation uses the real `/api/extractor/generate-material-swatch`
route and the vendored writer, returning the normal swatch download and legend.
The local runtime still returns the real exception message for unhandled route
errors; the server keeps its generic 500 response.

Calibration and ColorChecker are on the same bridge. The local navigation now
includes the existing Calibration Board tab; its store and panel call the real
`/api/calibration/generate` route, which writes a watertight 3MF through the
vendored writer and shows the normal preview, layer images and download. The
existing ColorChecker dialog in the Extractor tab uses the real
`/api/system/preview-resources` upload and the real
`/api/extractor/colorchecker-*` reference/detect/warp/calibrate/confirm/touch/
release routes. The adapter resolves the source, warp, calibrated and overlay
files to blob URLs; the dialog renders the shared DeltaE00, patch and luminance
summary. No calibration-specific adapter, store branch or copied route logic
was added.

Gradient-card generation/extraction and the single-stage kit use the same
bridge. The local navigation exposes the existing Gradient Generator and
Gradient Extractor tabs. Generation posts the existing palette form to
`/api/calibration/generate-single-stage-kit`, which builds the shared kit and
writes the kit 3MF through the vendored writer; the panel downloads the normal
kit ZIP, manifest and preview. Extraction uploads the kit ZIP plus white/black
captures to `/api/extractor/extract-gradient-card-stage-a`; the shared
`core/single_stage` code performs the warp, orientation search and Stage A fit,
and the adapter resolves the Stage A JSON and warp PNGs to blob URLs. Saving
uses `/api/extractor/save-gradient-card-material` and writes the archive into
the MEMFS material tree; the existing Material Library lists it through the
same bridge. No gradient-card-specific adapter, store branch or copied route
logic was added.

The Five-Color tab stages its IndexedDB LUT through `/api/lut/upload`, then uses
the real `/api/five-color/base-colors`, `/query`, `/match-color` and
`/generate-swatch` routes. The swatch comes from the same vendored writer and
validator as the other writer routes; the old `local_five_color.py` worker op
is removed.

The extractor/material-library, preview-editing, material-workbench,
calibration/ColorChecker, gradient-card/single-stage and five-color slices
added no feature-specific `local_*.py`, store branch or copied route logic.
Their only new browser-side work is the generic backend data archive unpack,
the generic binary response handling, local error detail, generic LUT/project
resource staging and the existing navigation/tab/editor entry enablement. RAW
camera input now uses the vendored `rawpy`/LibRaw wheel through the same
`/api/system/image-preview` and ColorChecker routes as the desktop backend; the
vectorizer tab uses the real `neroued_vectorizer` wheel through
`/api/vectorize`.

What is **not** a reimplementation:

- `local_pipeline.py`, `local_algorithms.py` call the shared raster/cleanup modules.
- `local_lut_bridge.py` parsing and matching call `LUTManager`, `match_db_colors` and `HueAwareColorMatcher`.
- IndexedDB, Service Worker, browser ZIP, canvas/GLB and worker transport are browser-only infrastructure.

A9 is done: 6×8 and 8×7 now use the shared sampled catalog, and the local
layer ceiling is the backend's 30-layer dynamic limit. A11 is done for
BambuStudio and OrcaSlicer target/request/model composition and for user
custom templates; P1-10 remains open for other OrcaSlicer machine families.
A10 is done. The browser worker no longer contains a layer-stack mesher. It
writes the label grid and palette recipes to MEMFS and calls the shared
`core.layer_stack_meshing.build_palette_role_meshes`; that function expands
Air cells, the backing footprint and combined/model/backing roles, then calls
`core.layered_meshing.build_labeled_surface_mesh` for every material. The
worker reads the resulting vertices/faces back into typed arrays for the
existing neroued writer. The only new browser file is the thin
`python-bridge/local_mesh.py` array/metadata adapter. `mesher.mjs` and
`mesh-roles.mjs` are removed from the synced runtime, `sync-wasm-local.mjs`
and the lock; the separate `lumina-wasm-kernel` benchmark app keeps its own
old mesher and is not part of the product runtime.

A10 feasibility and parity:

- The Pyodide worker unpacks the pure-Python `trimesh-5.2.2` wheel into
  `/tmp/python-packages` and imports `core.layered_meshing` offline. A
  minimal build returned 8 vertices / 12 faces, bounds
  `[[0,0,0],[1,2,1]]`, volume 2, watertight and winding-consistent.
- `tests/test_layer_stack_meshing_unit.py` covers 4/6/8 materials, 5-color
  six-layer Air, transparent labels, 11-layer Z boundaries and separate
  backing. `frontend/src/wasmLocal/__tests__/localMeshShared.test.ts` runs the
  same `local_mesh` bridge through CPython and checks the raw array sizes.
- Chromium 156 CDP on a fresh static port (`18997`, no API proxy) ran the real
  mesh worker for 41×29 fixtures. Browser and CPython results were exactly
  equal for every fixture: four 47,656 V / 72,748 T / 19.0240 mm³, six
  47,664 / 72,760, eight 47,568 / 71,352, 5-color 54,848 / 83,536 /
  19.7432 mm³, transparent 44,156 / 67,416 / 17.6160 mm³, 11-layer
  104,640 / 156,960 / 24.7312 mm³. All were watertight and
  winding-consistent.
- The UI on the same port generated 4/6/8-material Production 3MF files, the
  5-color six-layer LUT, a transparent image, and a separate-backing ZIP;
  every archive passed a structural/trimesh validator with the expected
  object count, material names, bounds, volume and watertight leaves. The
  5-color file had five objects, 48 × 60 × 1.68 mm bounds and 4701.40 mm³.
  The separate-backing ZIP had `plate_1_model.3mf` (4 objects) and
  `plate_2_backing.3mf` (1 object). The runs made zero `/api`, `/health`,
  `/convert` or `/extractor` requests, and the dark theme stayed active.
- The fixed-layer UI still caps at 10 layers; the 11-layer case is exercised
  through the shared worker contract and the direct CDP fixture. No
  role/backing case is missing from the shared API; the UI cap is a product
  control, not a mesher gap.

## A16 — final adapter inventory

Date: 2026-12-02. Branch `ykai55/feat/local-final-audit` from `bdc0f75`.

Verdict: no feature adapter is redundant with the generic bridge at this
follow-up commit. The remaining adapters are the direct browser-local
generation path, browser-only infrastructure, or the generic bridge transport
itself. Pre-generation preview is no longer a separate adapter: the bridge
`/api/convert/preview`, `/api/convert/glb-status/{id}` and
`/api/convert/layer-images/{id}` routes provide the 2D map, preview GLB and
layer strip.

| Entry points | Classification | Evidence / bridge coverage |
|---|---|---|
| `localBackendAdapter.ts`, `localBackendClient.ts`, `localBackendWorker.ts`, `localBridgeCapabilities.ts`, `localBridgeLut.ts`, `localBridgeResources.ts` | Generic bridge transport and route/resource staging | These are the bridge itself. The resource helpers stage IndexedDB LUT bytes and the selected material archive through the existing `/api/convert/preview` request; they contain no feature logic. |
| `localExport.ts`, `prepareLocalExport.ts`, `useLocalWasmPlan.ts`, `uiStore.ts`, `LocalWasmPreviewCanvas.tsx`, `LocalScene3DPreview.tsx`, `localModelGlb.ts`, `localCapabilities.ts`, `localScale.ts`, `localMaterials.ts`, `localState.ts` | Direct browser-local generation and worker-level preview support | Direct generation builds the per-color meshes and 3MF; the worker-level preview op remains available for an explicit fallback. The user-facing pre-generation preview uses the bridge routes above. The Python path calls the shared raster, cleanup, catalog, mesher and FatCat code; parity coverage is in `localPipelineParity.test.ts`, `localCleanup.test.ts`, `localDynamicRange.test.ts`, `localMeshShared.test.ts`, `localCatalog.test.ts` and `localFatcat.test.ts`. |
| `LocalPreviewPanel.tsx` | Browser preview chrome over bridge and direct results | It renders the bridge 2D preview, async GLB through `LocalScene3DPreview`, bridge layer-image strip, and the direct generated result; it contains no viewer or preview parser. |
| `localBatch.ts`, `localBatchStore.ts`, `localBatchResult.ts`, `LocalBatchPanel.tsx` | Direct browser-local batch | `/api/convert/batch` merges every item into one 3MF. The local contract is one 3MF plus a manifest entry per successful file, with a nested separate-backing ZIP. There is no bridge route with that output contract. |
| `localLutBridge.ts`, `localLutTypes.ts`, `localLutCatalog.ts`, `localLutLibraryStore.ts`, `localLutStorage.ts`, `localLutOperations.ts`, `LocalLutLibrary.tsx`, `LocalLutNav.tsx` | Browser LUT library and shared Python LUT manager | IndexedDB is the local storage. The `/api/lut/*` routes operate on uploaded server paths and are already used by the five-color path after staging; they do not cover browser library storage. The loader and matcher call `utils/lut_manager.py`, `match_db_colors` and `HueAwareColorMatcher`. |
| `localTemplateStorage.ts` | Browser template library | `/api/system/3mf-templates` is a desktop-only route and returns the stable 501 `desktop_only` response in the local runtime. Import still uses the shared `core.custom_3mf_templates.parse_template` parser through `local_template.py`. |
| `lumProject.ts`, `localProjectImport.ts`, `localProjectExport.ts` | Browser `.lum` subset and project workspace glue | These use the shared `parseProject`, converter payload reader/serializer and project recipes; the backend project routes require backend sessions and do not provide IndexedDB saves or the local subset checks. |
| `localDevices.ts`, `bambuDevices.ts`, `localDeviceSettings.ts`, `LocalDevicePicker.tsx` | Offline device table and persisted selection | The local page must render the Bambu/Orca subset without a backend and must not expose installed-slicer launch. `/api/system/printers` and `/api/system/slicers` do not replace the offline subset or the local action gates. |
| `localServiceWorker.ts`, `localMode.ts` | Browser/build infrastructure | Service worker registration, runtime versioning and the build switch have no backend equivalent. |
| `python-bridge/local_algorithms.py`, `local_catalog.py`, `local_fatcat.py`, `local_lut_bridge.py`, `local_mesh.py`, `local_pipeline.py`, `local_template.py` | Required browser-local generation backend | Each module calls the shared `core/`/`utils/` entry point; the worker loads them from `sync-wasm-local.mjs`. None is a second algorithm implementation. |
| `runtime-overrides/pipeline-worker.js`, `runtime-overrides/mesh-worker.js` | Required local worker overrides | The kernel baseline still lacks the local LUT, cleanup, dynamic-range, shared-mesher, separate-backing and FatCat `requestKey`/`projectRole` hunks. Deleting them would drop those behaviors. A8 records the upstreaming order; the overrides are pinned by the wasm-local lock. |

Deletion record:

- `runLocalLutSmoke()`/`LocalLutSmokeResult` in `localLutOperations.ts`,
  `local_lut_smoke()` in `local_lut_bridge.py`, and the `smoke` branch/import in
  `runtime-overrides/pipeline-worker.js` were removed. The path had zero
  production or test callers (`rg` found only its own definition/transport) and
  was a manual diagnostic, not a user-visible feature. It has no bridge route
  to preserve; the shared merge path used by `mergeLocalLuts()` remains covered
  by `localLutOperations.test.ts`.

Candidates checked and rejected:

| Candidate | Bridge contract checked | Why it stays |
|---|---|---|
| Direct local preview (`localPreview.ts`, `LocalPreviewPanel.tsx`) | `/api/convert/preview`, `/api/convert/glb-status`, `/api/convert/layer-images` | Resolved: the bridge now supplies the 2D map, preview GLB and per-layer images. The preview action no longer starts the direct preview pipeline; `localPreview.ts` remains only as an explicit fallback entry point and is not the primary path. |
| Local batch | `/api/convert/batch` | One merged 3MF versus per-file 3MF + manifest + nested ZIP. |
| Local LUT manager operations | `/api/lut/info`, `/merge`, `/compare`, `/details` | The routes need staged server paths; the browser library holds IndexedDB bytes and does not boot the bridge worker for these panels. The shared implementation is already used. |
| Local template import | `/api/system/3mf-templates` | Desktop-only 501 in the local runtime. |
| Local GLB builder | `/api/convert/glb-status/{id}` | Only available after a bridge preview session; direct local results have no session. |
| Direct local generate, FatCat and mesh worker | `/api/convert/generate` | The route covers a bridge session, but the direct path is used for plain raster preview/generate and batch; its per-layer preview and per-file batch contract are not reproduced by the route. |
| `.lum` local writer/importer | `/api/projects/*` | The routes provide backend session workflows and private revisions, not IndexedDB project storage or local subset validation. |

## Recommended order

1. ~~A2 isolated cleanup~~ and ~~A3 auto dynamic range~~ — done; LUT Lab scale
   fixed in shared code.
2. ~~A5 converter payload reuse and A6 BatchResultSummary~~ — done.
3. ~~A4 shared LUT recipe refactor; vendor `msgpack`; bridge 4c/6c/8c
   parsing and recipes~~ — done. ~~Vendor `scipy`/`openblas` and replace
   `_match_legacy_lut()` with the shared matcher~~ — done. Next: align the
   worker K-Means with the shared pipeline.
4. A8 lock/check and hunk audit done; shrink the overrides as the upstream
   blocks land.
5. ~~A9 dynamic candidate catalog~~ — done. 6×8/8×7 use the shared sampled
   universe and the local layer ceiling is 30.
6. ~~A12 LUT metadata helpers and A13 five-color runtime loading~~ — done.
   Mode/slot/backing decisions live in `LUTManager` and `ColorSystem`; the LUT
   loader is shared by the router and the bridge.
7. A14 is the remaining runtime fallback: `integration-app/threemf.mjs` still
   writes a core 3MF when the neroued writer is unavailable. Decide whether
   that fallback is a product requirement before replacing or removing it.
8. A15 is in use: the generic ASGI bridge imports and runs the real backend
   app in Pyodide, and the converter preview, puzzle generation, LUT extractor,
   material library, material workbench, calibration/ColorChecker,
   gradient-card/single-stage, material/five-color swatch and puzzle routes run
   through it. A16 closes the adapter audit: the remaining direct preview/
   export and batch path is required for outputs the bridge does not provide,
   so it is not deleted. The A8 override upstreaming remains the next runtime
   cleanup.

## Files that can be deleted after the corresponding bridge

After A4 (done): `localLutParser.ts`, `localLutApply.ts`,
`localLutColorSystems.ts`, `localLegacyStacks.ts`,
`generate-local-legacy-stacks.mjs`, `localLutParser.test.ts`,
`localLutApply.test.ts`. The shared LUT types now live in
`frontend/src/wasmLocal/localLutTypes.ts`.

After A2/A3: the cleanup and dynamic-range blocks in the worker override and
their source-slice tests are deleted (done on
`ykai55/fix/local-pyodide-bridges`).

After A9 (done): `integration-app/catalog_builder.py` is deleted from the
kernel runtime source and the generated public tree; the worker's embedded
catalog pipeline is gone. There is no local replacement module. The only new
files are the shared `core/material_palette_order.py`,
`core/material_candidate_universe.py`, `core/material_archive_params.py` and
the thin browser bridge `python-bridge/local_catalog.py`.

After A8 upstreaming: `runtime-overrides/pipeline-worker.js`,
`runtime-overrides/mesh-worker.js`, and the whole-file `OVERRIDES` logic in
`sync-wasm-local.mjs`.

## Risk notes

- `MAX_LOCAL_LUT_BYTES`/`LocalLutErrorCode` live in `localLutTypes.ts`; the
  library UI and storage must import them from there.
- Do not pass `load_lut()["lut_lab"]` directly to `compute_target_l_range()`;
  it is OpenCV 0–255, not true L* 0–100.
- `/home/kai/src/lumina-wasm-kernel` is not a Git worktree. The sync script
  verifies its locked baseline before copying; update the lock only after the
  override review described above.
- The five-of-eight color-combination query reads the same IndexedDB LUT bytes
  as local apply, stages them through `/api/lut/upload`, and then uses the
  real `/api/five-color/*` routes; its swatch download is the normal
  FatCat/`neroued_3mf` package and the local 5-Color Extended apply path does
  not use `core.calibration`.
- LUT matching, Precise color matching and Hue protection all read the bridge
  cache's filtered RGB rows, Lab table and KDTree; keep those tables aligned
  when the LUT loading path changes.
- The browser path runs the shared K-Means quantizer through Pyodide, including
  the LUT-constrained branch; there is no local K-Means fork.
- The candidate bridge must keep the backend seed (`0`), `batch_recipe_count`
  (`524_288`), pool multiplier and dynamic order. `execution_rows` and the
  worker count may change without changing bytes; changing the chunk size
  changes the seeded Sobol stream.
- `core/material_palette_order.py` is the single source for material
  descriptors, optical order and dynamic order. Do not reintroduce local
  hashing or recipe-column ordering in the worker or bridge.
