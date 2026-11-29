# Local Web Reuse Audit (A2–A6, A8)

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

Current local code:

- `localLutParser.ts` (JSON/NPY/NPZ metadata and RGB table)
- `localLutApply.ts` (4-color remap/filter, 6/8 smart stacks)
- `localLutColorSystems.ts`, `localLegacyStacks.ts`,
  `scripts/generate-local-legacy-stacks.mjs`
- `_match_legacy_lut()` in the pipeline worker

Reuse:

- `utils/lut_manager.py`:
  - `load_lut_with_metadata`
  - `_ensure_legacy_runtime_stacks`
  - `_legacy_standard_stacks_for_count`
- `core/pipeline/processing_ops/lut_loader.py`:
  - `load_lut`
  - 4-color remap/blue-like filter
  - 6/8-color branches
- `core/pipeline/processing_ops/lut_color_matcher.py`:
  - `_match_colors_to_db`, tie-break and neutral-color preference
- `assets/smart_6color_stacks.npy`, `assets/smart_8color_stacks.npy`

Already exact: 4-color/6-color/8-color LUT RGB and recipe stacks have been
compared byte-for-byte with the backend fixtures (CMYW, RYBW, 6c, 8c).
`localLegacyStacks.ts` is the same bytes as the smart stack assets.

Not exact: nearest-neighbor matching. A 200-color random comparison on the
8-color LUT found 3 mismatches, caused by the backend KDTree radius/tie
behavior rather than a worse local match. The bridge must use the backend
matcher, or fix the shared matcher first and regenerate the expected values.

Blockers:

1. `msgpack` is imported at module top level by `utils/lut_manager.py`,
   `core/native_reference.py` and `core/predictive_lut.py`. It is not in the
   vendored Pyodide directory. Vendor the `msgpack` wheel and add it to
   `loadPackage`.
2. `scipy.spatial.KDTree` is imported by `lut_loader.py`. Pyodide has a scipy
   wheel but it needs `openblas`; both must be vendored if the backend matcher
   is reused. Until then, keep the local matcher but do not claim exact
   parity.
3. The 6-color `lut_loader` branch imports `core.calibration`, which reaches
   `fatcat_metadata_neroued` (native) and is not Pyodide-safe. Move the
   `smart_6color_stacks.npy` recipe rebuild into a shared helper in
   `utils/lut_manager.py`, and make both the backend and bridge call it. Add a
   byte-equality test against `get_top_1296_colors()`.
4. `load_lut` uses paths; write imported LUT bytes to `/tmp/lut.<ext>` in
   MEMFS and copy `smart_*_stacks.npy` under an accessible asset directory.

Recommended sequence:

1. shared recipe refactor for 6-color (remove `core.calibration` from the
   import chain) and move 4-color remap/filter into the shared helper;
2. bridge the 8-color LUT first (least dependency surface);
3. bridge 4-color and 6-color;
4. vendor `scipy` + `openblas` and replace the local nearest-neighbor with
   `_match_colors_to_db`;
5. leave 5-color/2468 paused because `core.calibration` remains native-heavy.

After the bridge, delete `localLutParser.ts`, `localLutApply.ts`,
`localLutColorSystems.ts`, `localLegacyStacks.ts`, the stack generator script
and their tests. Keep IndexedDB storage and the LUT library UI; move shared
type constants into the storage/UI layer.

## A5 — `.lum` parser

Correction to the original suspicion: `frontend/src/wasmLocal/lumProject.ts`
already uses `frontend/src/project/archive.ts::parseProject`. It is not a
duplicate container reader. The kernel `integration-app/lum-project.js` is
less safe (no size/path/checksum validation) and must not replace it.

What is duplicated is the converter payload → settings mapping:

- `converterAdapter.payloadOf()` already validates converter schema 1/2 and
  returns a typed payload.
- `converterAdapter.prepareRestore()` already maps that payload to hybrid
  converter state.
- `lumProject.ts` / `localProjectImport.ts` parse `recipe.base/source/device/
  geometry`, `settings` and `files` again.

Bridge:

1. Extract a backend-independent `readConverterPayload(snapshot)` under
   `frontend/src/project/` using the existing `converterAdapter` types and
   validation.
2. Make `converterAdapter.payloadOf()` call it.
3. Make `lumProject.ts` call `parseProject` + `readConverterPayload`.
4. Keep local-only subset validation and nested `materials.zip` extraction in
   `localProjectImport.ts`.
5. Keep `serializeProject` + `exportConverterRecipe` in local export; they
   are already reused.

No Pyodide blocker. Update the inventory wording from "reuse kernel reader" to
"reuse canonical project parser and converter payload adapter".

## A6 — batch UI/results

Current local code has a custom preview row, run row, result card, download
button and batch result copy in `LocalBatchPanel.tsx`.

Reuse:

- `frontend/src/components/ui/BatchResultSummary.tsx`
- `BatchResponse` / `BatchItemResult` / `WarningEntry` types
- existing `StatusBanner`, `Button`, panel classes and i18n keys

Bridge:

- Add a small `localBatchResult` adapter that maps the local manifest to
  `BatchResponse`:
  - `success`/`failed` map directly;
  - map `skipped`/`cancelled` explicitly (extend `BatchResultSummary` rather
    than silently calling them failures);
  - map warnings/issues to stable codes where available; do not invent
    backend codes;
  - create blob URLs for the ZIP and any individual 3MF downloads.
- Replace the custom result card with `<BatchResultSummary result={...} />`.
- Keep the local queue/progress/cancel UI; that is browser-specific.
- Revoke all object URLs in reset/unmount.
- Remove the duplicate result/list/preview rows that the existing uploader or
  batch UI already provides.

Blockers: extend `BatchResultSummary` for skipped/cancelled and update its
tests. No Pyodide.

## A8 — worker overrides

Current overrides are whole-file copies:

- `runtime-overrides/pipeline-worker.js`: about 2266 lines (kernel about 1675)
- `runtime-overrides/mesh-worker.js`: about 735 lines (kernel about 521)
- `sync-wasm-local.mjs` copies the kernel file and then replaces the entire
  file; no kernel baseline hash or patch identity.

That makes the patch unreviewable and loses local changes on kernel updates.

Split the overrides:

- Move to the kernel/shared layer:
  - `part_id = compact index + 1`
  - `assembly_id = used object count + 1`
  - full selected `materials` in Production facts
  - `requestKey` / `projectRole` worker protocol
  - separate-backing role split and ZIP output
  - non-4-material catalog failure should not fall back to the saved 4-color
    catalog
- Remove after A2/A3/A4 bridges:
  - local cleanup block (done)
  - local dynamic-range block (done)
  - local LUT matching and parsing blocks
- Restore diagnostics: mesh `handle()` currently reports `build_ms: 0` and
  `validate_ms: 0`; do not keep zeroed timings.
- Keep local-only:
  - `LocalWasmInput` → worker config mapping
  - preview/mesh result contract and progress copy
  - IndexedDB / ZIP / batch / project subset validation

Governance:

1. Stop whole-file overrides.
2. Store small patches or shared modules under
   `frontend/scripts/wasm-local-overrides/`.
3. Record the kernel file SHA-256/commit in a lock file; `sync-wasm-local`
   must fail when the base changed without reapplying the patch.
4. Add a `--check` mode that verifies the generated runtime.
5. Upstream small fixes first: Production ids/materials, then worker protocol,
   then separate-backing roles, then delete A2/A3/A4 blocks.

## Recommended order

1. ~~A2 isolated cleanup~~ and ~~A3 auto dynamic range~~ — done; LUT Lab scale
   fixed in shared code.
2. A5 converter payload reuse and A6 BatchResultSummary (frontend-only).
3. A4 shared LUT recipe refactor; vendor `msgpack`; bridge 8c, then 4c/6c;
   vendor `scipy`/`openblas` last for exact matching.
4. A8 shrink overrides and record the kernel baseline.
5. Resume P1-9 five-color/merge/compare only after A2–A5 are stable.

## Files that can be deleted after the corresponding bridge

After A4: `localLutParser.ts`, `localLutApply.ts`,
`localLutColorSystems.ts`, `localLegacyStacks.ts`,
`generate-local-legacy-stacks.mjs`, `localLutParser.test.ts`,
`localLutApply.test.ts`.

After A2/A3: the cleanup and dynamic-range blocks in the worker override and
their source-slice tests are deleted (done on
`ykai55/fix/local-pyodide-bridges`).

After A8 upstreaming: `runtime-overrides/pipeline-worker.js`,
`runtime-overrides/mesh-worker.js`, and the whole-file `OVERRIDES` logic in
`sync-wasm-local.mjs`.

## Risk notes

- Do not delete `localLutParser` before the LUT library has another source for
  `MAX_LOCAL_LUT_BYTES`/`LocalLutErrorCode`.
- Do not pass `load_lut()["lut_lab"]` directly to `compute_target_l_range()`;
  it is OpenCV 0–255, not true L* 0–100.
- `/home/kai/src/lumina-wasm-kernel` is not a Git worktree. The sync script
  needs a recorded baseline hash before it can safely apply patches.
- Keep five-color/2468 paused; `core.calibration` has native dependencies that
  are not yet Pyodide-safe.
