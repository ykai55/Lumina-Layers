# Generic browser-local backend bridge

Date: 2026-12-01. Branch: `ykai55/feat/local-gradient-single-stage` from `e9f69af`.

Status: in use. The existing FastAPI app imports and serves real routes in
Pyodide through one generic ASGI transport. Puzzle layout preview, the converter
preview route, preview-cache editing, the LUT extractor, the material library,
the material recipe/gamut/cache workbench, the Calibration/ColorChecker
standard-image path and the gradient-card Stage A extract/save path run end to
end from the existing stores. The single-stage kit generator supplies the
Gradient Generator tab and stops at the native `neroued_3mf` writer. Full
feature migration is not complete. RAW camera input and generated files that
need native writers remain blocked.

## WASM coverage

Pyodide is CPython compiled to wasm32, so "running the Python app in Pyodide"
is itself a WASM strategy. The bridge uses four runtimes, in this order:

1. **CPython/WASM (Pyodide)**: pure-Python code such as FastAPI, Starlette,
   pydantic's Python layer, python-multipart, trimesh, networkx and colormath.
2. **wasm32 Python wheels**: NumPy, OpenCV, SciPy, Shapely/GEOS, lxml,
   cryptography, pydantic-core, msgpack and FatCat.
3. **Application WASM modules**: the Rust search kernel and the neroued 3MF
   writer already have WASM builds.
4. **Browser APIs, not WASM**: IndexedDB/OPFS, Service Worker, File API,
   WebGL/WebGPU, workers and DOM. These are the legitimate new browser glue.

Coverage by capability:

| Capability | Source | WASM status | Remaining work |
|---|---|---|---|
| Core conversion pipeline, raster/LUT/material logic | Python + NumPy/OpenCV/SciPy | Covered by Pyodide + wasm32 wheels | Route parity and state wiring |
| FastAPI/ASGI routes | Python | Covered | Route-by-route verification |
| Mesh generation | Python + trimesh/SciPy | Covered | None known |
| 3MF writing | Rust `neroued` | WASM writer exists; Python `neroued_3mf` binding missing | Build a Pyodide-compatible binding or JS bridge |
| Search kernel | Rust | WASM already used | None |
| SVG geometry | C++ `lumina-svg-core`, Rust `resvg` | No wasm32 build yet | Build for Pyodide or bridge to JS/WASM |
| Vector geometry | `mapbox_earcut`, `manifold3d` | Upstream JS/WASM builds exist | Python binding/bridge |
| RAW decode | libraw/`rawpy` | No wasm32 build yet | Compile libraw or bridge a WASM decoder |
| Vectorizer | `neroued_vectorizer` | No wasm32 build yet | Build for Pyodide |
| Parallelism | numba/OpenMP/pthreads | Single-thread runtime; numba has NumPy fallback | Single-thread builds, or WASM threads with COOP/COEP |
| Workshop process management | `subprocess`, `psutil`, `uv` | **Not covered by WASM** | Redesign for OPFS/Pyodide or keep desktop/backend |
| External slicers, cloud services, printers | OS/network services | **Not covered by WASM** | Keep external/backend; WASM can only call HTTP |

Limits that are not feature bugs:

- Pyodide cannot dynamically load arbitrary `.so` files; every native
  extension needs a wasm32 wheel or a JS/WASM bridge.
- Pyodide is single-threaded by default; thread/OpenMP libraries need
  single-thread builds or explicit WASM thread support.
- The virtual filesystem has no native paths; persistent data must use
  IndexedDB/OPFS.
- WASM memory is bounded; large 3MF/vector workloads need measurement.
- `subprocess`, signals, raw sockets and multi-process isolation are OS
  capabilities, not code that can be compiled away.

Practical implication: most conversion, image, geometry and API logic is
already covered by WASM. The remaining work is concentrated in a small set of
native modules and in OS-level product features; it is not a reason to rewrite
those features in JavaScript.

## Decision: ASGI, not a route dispatcher

The browser runtime imports the real `api.app:app` (219 registered routes) and
runs it through a small ASGI transport. A separate dispatcher that called route
handler functions directly was not needed: `fastapi`, `starlette` and
`python-multipart` are pure Python and run in Pyodide once the missing Pyodide
packages are vendored.

Browser runtime versions are pinned to a pydantic-2.10.6-compatible pair:

| Package | Browser runtime | Backend venv |
|---|---|---|
| FastAPI | 0.115.12 | 0.165.0 |
| Starlette | 0.46.2 | 1.10.0 |
| python-multipart | 0.0.20 | 0.0.34 |
| Pydantic | 2.10.6 (Pyodide lock) | 2.14.4 |

The route code uses stable FastAPI/Starlette APIs and ran unchanged. This
version boundary must be revisited if a route needs a newer framework feature.

## Generic boundary

```
React store / page
  -> existing frontend apiClient (same URLs and response shapes)
  -> LOCAL_ONLY axios adapter (frontend/src/wasmLocal/localBackendAdapter.ts)
  -> local backend client + dedicated worker
  -> MEMFS request files
  -> api.local_runtime.handle_request_json()
  -> real FastAPI app
  -> MEMFS response body
  -> axios response / blob URL
```

Request contract over the worker boundary:

```text
{
  id, method, path, query, headers: [[name, value]],
  body?: ArrayBuffer,
  fields?: [[name, value]],
  files?: [{ field, filename, contentType, data: ArrayBuffer }],
  response_dir
}
```

The worker writes `body` and each file to MEMFS. `api/local_runtime.py` builds a
standard `multipart/form-data` body for `fields`/`files`, or reads `body_path`,
and passes a normal ASGI scope to the app. The response is returned as status,
headers and a MEMFS body path; the worker transfers the body back and deletes
the temporary files. No route-specific file handling exists.

Downloads stay on the same contract. When a JSON response contains
`/api/files/<id>` strings, the adapter fetches those paths through the same
bridge and replaces them with blob URLs. Stores and components continue to use
the response fields they already read (`preview_url`, `overlay_url`,
`download_url`, `lut_preview_url`, ...).

The transport supplies the loopback `Host`/client identity that browser
requests normally provide, so local-origin route guards see the same local app
instead of failing on a missing header. It also unpacks the optional
`python-data.zip` backend data archive (material library snapshot) next to
`python-app.zip`; a missing archive leaves the app usable with an empty
material library instead of blocking boot.

Sessions and files use the backend's existing `SessionStore` and
`FileRegistry` inside the worker. Their lifetime is the local worker lifetime.
Material-library writes are MEMFS/session-scoped: they survive until the worker
or page reload restores the packaged snapshot.

## Generic compatibility shims

These are runtime-wide, not feature shims:

- `asyncio.to_thread`, `anyio.to_thread.run_sync` and
  `starlette.concurrency.run_in_threadpool` execute inline because Pyodide
  cannot start threads.
- `ThreadPoolExecutor.submit` and `Thread.start` execute inline for the same
  reason. Background cache/GLB work therefore runs on the single Python thread;
  the measured request time includes it.
- `LocalWorkerPool` implements `submit`/`submit_timed` by running the same
  top-level worker function in the current interpreter. The route/worker
  contract is unchanged.
- Module-level shims exist only for native modules that cannot exist in
  Pyodide: `psutil`, `mapbox_earcut`, `manifold3d`, `resvg_py` and
  `lumina_svg_core`. Importing the app works; actually using one raises a clear
  `NotImplementedError`. They are not reimplementations.
- FatCat metadata comes from the existing Pyodide wheel
  (`fatcat_metadata_neroued`). It is loaded before `api.app`.
- `neroued_3mf` is intentionally not shimmed. Routes that write native 3MF
  fail at the writer boundary instead of producing a different file format.

## Vendored runtime

The app tree is generated as `python-app.zip` (deterministic ZIP timestamps,
all files under `api/`, `core/` and `utils/`, plus `config.py` and the required
assets/registry data). It is copied by `sync-wasm-local.mjs` and hashed in
`frontend/scripts/wasm-local.lock.json`.

The optional `python-data.zip` is generated by `sync-offline-materials.mjs`
from the machine-local material library and contains only
`materials/<directory>/material.json` and
`materials/<directory>/stage_A_parameters.json`. It is data, not runtime code:
it is not hashed in the wasm-local lock, and a missing archive leaves the
material library empty without blocking boot.

Pure Python wheels pinned by `frontend/scripts/local-backend-wheels.json`:

| Wheel | SHA-256 |
|---|---|
| `fastapi-0.115.12-py3-none-any.whl` | `e94613d6c05e27be7ffebdd6ea5f388112e5e430c8f7d6494a9d1d88d43e814d` |
| `starlette-0.46.2-py3-none-any.whl` | `595633ce89f8ffa71a015caed34a5b2dc1c0cdb3f0f1fbd1e69339cf2abeec35` |
| `python_multipart-0.0.20-py3-none-any.whl` | `8a62d3a8335e06589fe01f2a3e178cdcc632f3fbe0d492ad9ee0ec35aab1f104` |
| `svgelements-1.9.6-py2.py3-none-any.whl` | `8a5cf2cc066d98e713d5b875b1d6e5eeb9b92e855e835ebd7caab2713ae1dcad` |

Pyodide-side dependencies are taken from the pinned `pyodide-lock.json`
(v0.28.0) and vendored under
`integration-app/offline-runtime/vendor/pyodide/v0.28.0/`: pydantic,
pydantic-core, annotated-types, typing-extensions, anyio, sniffio, idna, httpx,
httpcore, h11, certifi, ssl, sqlite3, shapely, lxml, cryptography, cffi,
pycparser, six, packaging, msgpack, NumPy, OpenCV, Pillow, SciPy, OpenBLAS and
GEOS. Existing `networkx`, `trimesh` and `colormath` wheels stay in
`python-packages`; the FatCat wheel stays in `vendor/fatcat`.

`sync-wasm-local.mjs` verifies every local-backend wheel hash before copying.
The wasm-local lock records the added Pyodide files and `python-app.zip`.

## What ran unchanged

`api/app.py`, all route modules, `api/routers/converter/preview.py`,
`api/routers/converter/puzzle.py`, `api/routers/calibration.py` (up to the
native writer boundary), `api/routers/extractor.py` ColorChecker routes,
`api/routers/single_stage.py` gradient-card extract/save routes,
`core/puzzle.py`, `core/colorchecker/*`, `core/single_stage/*`, `FileRegistry`,
`SessionStore`, request validation, middleware and response serialization ran
without a feature adapter.

Puzzle layout preview through the real ASGI app:

1. existing converter store `submitPreview()` sends the fixture image and a
   packed project LUT through the adapter;
2. the real `/api/convert/preview` route runs the shared preview pipeline and
   returns a session and preview URL;
3. the existing `PuzzleSettings` checkbox enables the existing
   `usePuzzleLayoutPreview` hook;
4. the hook calls `submitPuzzleLayoutPreview()`, which reaches
   `/api/convert/puzzle-layout-preview`;
5. `core/puzzle.py` builds the layout, `FileRegistry` stores the overlay PNG,
   and the adapter resolves `/api/files/...` to a blob URL.

Puzzle layout preview remains the earlier proof: the real
`/api/convert/preview` and `/api/convert/puzzle-layout-preview` routes returned
a 480 x 360 blob preview and the existing puzzle overlay, with zero backend
network requests.

LUT extractor and material library through the real ASGI app:

1. the existing Extractor tab is reachable in `LOCAL_ONLY`; its image upload
   calls `/api/extractor/rotate` or `/api/extractor/preview-wb`, and the
   adapter resolves the returned preview file to a blob URL;
2. `submitExtract()` sends the same multipart request as the server page to
   `/api/extractor/extract`; `core/extractor.py` samples the board, writes the
   session LUT and registers the warp view, LUT preview and download;
3. clicking the LUT preview calls `/api/extractor/resolve-cell`; the manual-fix
   popover calls `/api/extractor/manual-fix`; palette confirmation and
   `/api/extractor/{session_id}/install-lut` use their existing routes;
4. the Material Library tab calls the real
   `/api/extractor/gradient-card-materials` list route against the packaged
   `python-data.zip` material tree. Import/export/edit/delete use their real
   routes too, with MEMFS/session-scoped writes.

Measured Chromium 156 CDP run on a fresh static port (`18983`, no API proxy):

- the page booted the shared backend worker through the existing local runtime;
- a synthetic 640 x 480 calibration board completed rotate, white-balance
  preview, extraction, manual fix, palette confirmation and install LUT;
- the warp view, LUT preview and manual-fix preview loaded from blob URLs; the
  downloaded LUT JSON had 1024 entries, `4-Color (RYBW)` and five layers;
- the Material Library listed 82 packaged profiles in the dark theme;
- a RAW upload showed the real `/api/system/image-preview` 422 message in the
  extractor panel instead of silently failing;
- the ColorChecker dialog opened and loaded its reference list through the
  bridge; a full standard-image calibration run is not part of this slice;
- zero `/api`, `/health`, `/convert` or `/extractor` network requests were
  observed in both the page-level fetch/XHR probe and CDP
  `Network.requestWillBeSent`.

These are measurements, not limits.

Preview-cache editing through the real ASGI app:

1. the existing converter preview action creates a real session through
   `/api/convert/preview`; the local action bar opens the existing
   `Color2DOverlay` editor, whose preview call uses the same route and upload
   transport as the server page;
2. `BasicSettings` keeps the existing crop dialog and auto-detect button; the
   crop response and the auto-detect result are the standard route responses,
   and the cropped file is downloaded through the generic `/api/files` blob
   rewrite;
3. `ColorPreview2D`, `PalettePanel`, `MaterialColorPicker` and
   `GradientGroupsPanel` call `replaceColor`, `regionReplace`,
   `replacementHistory`, `fetchGradientGroups`, `fetchLayerImages` and the
   editor-project actions without a local branch. The adapter rewrites every
   `/api/files` URL in the JSON response, so image, layer and preview URLs stay
   blob URLs;
4. editor-project export/restore uses the route's gzip response and a normal
   multipart upload; the adapter does not treat binary responses as text.

Measured Chromium 156 CDP run on fresh static port `18989` (no API proxy): a
material-archive preview session opened the existing 2D editor, cropped through
the real route, auto-detected colors, replaced a selected color and confirmed a
region selection through `/selection/mutate` plus `/region-replace`, loaded
five layer images and six gradient groups, and finished with zero `/api`,
`/health`, `/convert` or `/extractor` network requests.

Material workbench through the real ASGI app:

1. the existing Recipe Query tab lists the packaged material library through
   `/api/extractor/gradient-card-materials`, then sends the selected layer order
   to `/api/extractor/material-recipe-preview`; the panel renders the real
   predicted hex, RGB, layer count and per-layer colors;
2. the existing Gamut Coverage tab shares the same material-combination store
   and sends the form to `/api/extractor/material-gamut/coverage` and
   `/api/extractor/material-gamut/contributions`; the real coverage values,
   accuracy groups, Lab/RGB chart points and per-material contribution table
   are displayed without a local solver;
3. the existing Solver Cache tab reads
   `/api/extractor/material-cache/overview` plus
   `/api/extractor/material-solver-cache/status`,
   `/api/extractor/material-solver-runtime/status` and the dynamic-cache
   prepare/delete routes. Fixed and dynamic cache metadata come from the
   backend's shared cache helpers on the MEMFS material tree;
4. Generate swatch still calls the real
   `/api/extractor/generate-material-swatch` route. The route reaches the
   native `neroued_3mf` writer boundary and fails; the local runtime reports the
   real `ModuleNotFoundError` instead of producing a substitute file. No
   download or preview URL is shown.

Measured Chromium 156 CDP run on fresh static port `18993` (no API proxy):
Recipe Query loaded 82 packaged profiles, computed a four-layer recipe
(`#A48372`), and Generate swatch showed `ModuleNotFoundError: No module named
'neroued_3mf'` with no download. Gamut Coverage reported 4.3% sRGB coverage
for four materials and four contribution rows. Solver Cache showed "not built"
for both the fixed cache and the hybrid runtime cache. The dark theme stayed
active and the run made zero `/api`, `/health`, `/convert` or `/extractor`
network requests.

Calibration and ColorChecker through the real ASGI app:

1. the existing Calibration Board tab is part of the local navigation. Its
   color mode, block/gap/backing controls and `SlicerSelector` are unchanged;
   Generate calls the real `/api/calibration/generate` route. The route reaches
   `utils.bambu_3mf_writer`, fails on the missing native writer and the panel
   shows the real `ModuleNotFoundError: No module named 'neroued_3mf'` with no
   download link or preview.
2. the existing ColorChecker dialog in the Extractor tab lists
   `/api/extractor/colorchecker-references`; source upload uses the real
   `/api/system/preview-resources` route; auto-detect, warp preview,
   calibration, confirm, touch and release use the real
   `/api/extractor/colorchecker-*` routes. The adapter turns the source, warp,
   calibrated and overlay files into blob URLs. The dialog renders the real
   DeltaE00/patch/luminance summary, and accepting the result keeps the
   confirmed private file id in the existing extractor store.
3. the 4x6 standard-image fixture auto-detected the chart at 99% confidence,
   then ran source upload, warp preview, calibration and confirmation. The
   calibration returned DeltaE00 mean/median/P95/max `0.33/0.13/1.67/2.87` for
   24 patches. RAW input still uses the same routes and stops at the native
   `rawpy` decoder.

Measured Chromium 156 CDP run on fresh static port `18999` (no API proxy): the
Calibration Board tab showed the real `neroued_3mf` error and no fake file; the
Extractor ColorChecker dialog loaded the reference list, auto-detected the 24
patches at 99% confidence, displayed the calibrated image and metrics, and
accepted the result (`已校色 ✓`). The dark theme stayed active and the run made
zero `/api`, `/health`, `/convert` or `/extractor` network requests.

Gradient-card generation and extraction through the real ASGI app:

1. The local navigation includes the existing Gradient Generator and Gradient
   Extractor tabs. They mount `GradientCardGeneratePanel` and
   `GradientCardExtractPanel` with `useCalibrationStore` and
   `useSingleStageStore`; no local panel or algorithm is added;
2. Generate posts the existing single-stage palette/substrate/layer-height form
   to `/api/calibration/generate-single-stage-kit`. In Pyodide the route builds
   the shared kit geometry and stops at `neroued_3mf`; the panel shows the real
   `ModuleNotFoundError` and registers no download, manifest or preview URL;
3. Extract uploads the generated dataset ZIP plus the white and black card
   captures as multipart files to
   `/api/extractor/extract-gradient-card-stage-a`. `core/single_stage`
   performs the shared OpenCV warp, orientation search, Beer-Lambert fit and
   Stage A sampling. The adapter resolves the Stage A JSON and both warp PNGs
   to blob URLs, and the panel renders the shared RGB/hex, DeltaE00, RMSE,
   orientation and sample-box data;
4. Save posts the existing session/material form to
   `/api/extractor/save-gradient-card-material`. The route writes the archive
   into the MEMFS material tree and invalidates the material-library cache. The
   existing Material Library tab lists the saved profile through the same
   `/api/extractor/gradient-card-materials` route next to the packaged
   profiles. Writes remain session-scoped and reset on reload.

Measured Chromium 156 CDP run on fresh static port `19007` (no API proxy): the
Gradient Generator showed `ModuleNotFoundError: No module named 'neroued_3mf'`
with no download. The Gradient Extractor ran a synthetic 3x2 gradient-card
dataset through the real Stage A route and displayed RGB `129, 117, 108`, hex
`#81756C`, mean/max DeltaE00 `0.029/0.354`, linear RMSE `0.0013`, 6 sample
boxes per substrate and `identity` orientation. The Stage A JSON blob contained
the real `parameters.channels[0].E` values; saving `Bridge Synthetic PLA`
reported success and the Material Library listed 83 profiles including that
archive. The dark theme stayed active and the run made zero `/api`, `/health`,
`/convert` or `/extractor` network requests.

## Route inventory

The app imports every route. Runtime viability depends on the route's actual
dependencies, not on a feature-specific allowlist.

Proven end to end through the bridge:

- `/api/health`, `/api/session/*`, `/api/client-log`, `/api/files/*`.
- `/api/convert/preview` for a raster project LUT input and for a
  material-archive selection, including the existing converter store state and
  the preview-cache publication path.
- Preview-cache editing on that session: `/api/convert/crop`,
  `/api/convert/auto-detect-colors`, `/api/convert/replace-color`,
  `/api/convert/region-detect`, `/api/convert/region-replace`,
  `/api/convert/region-replace-batch`, `/api/convert/selection/{session_id}`,
  `/api/convert/selection/mutate`, `/api/convert/replacement-history`,
  `/api/convert/free-colors`, `/api/convert/reset-replacements`,
  `/api/convert/gradient-groups/{session_id}` and
  `/api/convert/layer-images/{session_id}`.
- `/api/convert/editor-project/{session_id}` gzip export and
  `/api/convert/editor-project/{session_id}/restore` from the existing editor
  checkpoint flow.
- `/api/convert/puzzle-layout-preview`, including the existing puzzle settings
  and `usePuzzleLayoutPreview` hook.
- `/api/extractor/rotate`, `/api/extractor/preview-wb`,
  `/api/extractor/extract`, `/api/extractor/resolve-cell`,
  `/api/extractor/manual-fix`, `/api/extractor/confirm-palette` and
  `/api/extractor/{session_id}/install-lut` for standard raster images,
  including LUT JSON and image downloads through `/api/files/*`.
- `/api/extractor/gradient-card-materials` list with
  `include_file_urls=true`, including the registered `material.json` and
  `stage_A_parameters.json` downloads.
- `/api/extractor/extract-gradient-card-stage-a` from the existing Gradient
  Extractor tab for standard raster captures, including the Stage A JSON
  download and both warp PNG downloads through `/api/files/*`.
- `/api/extractor/save-gradient-card-material` from the same tab; the saved
  archive appears through the existing material-library list and download
  routes. All writes stay in the MEMFS/session material tree.
- `/api/extractor/material-recipe-preview` from the existing Recipe Query tab.
- `/api/extractor/material-gamut/coverage` and
  `/api/extractor/material-gamut/contributions` from the existing Gamut
  Coverage tab, including their chart/accuracy payloads.
- `/api/extractor/material-cache/overview`,
  `/api/extractor/material-solver-cache/status` and
  `/api/extractor/material-solver-runtime/status` from the existing Solver
  Cache tab.
- `/api/system/preview-resources` for the ColorChecker source upload, plus
  `/api/extractor/colorchecker-references`,
  `/api/extractor/colorchecker-detect-chart`,
  `/api/extractor/colorchecker-warp-preview`,
  `/api/extractor/colorchecker-calibrate`,
  `/api/extractor/colorchecker-confirm`,
  `/api/extractor/colorchecker-touch` and
  `/api/extractor/colorchecker-release` for standard raster images, including
  source, warp, calibrated and overlay image downloads through `/api/files/*`.
- `/api/calibration/generate` is reachable from the local Calibration Board
  tab. It fails at the native `neroued_3mf` writer boundary; the local runtime
  returns the real exception and no download/preview file is registered.
- `/api/calibration/generate-single-stage-kit` is reachable from the existing
  Gradient Generator tab. It builds the shared kit and stops at the same native
  `neroued_3mf` writer boundary; the panel shows the real exception and no kit,
  manifest or preview URL is registered.

Recipe swatch generation reaches `/api/extractor/generate-material-swatch` and
then fails at the native `neroued_3mf` writer boundary; the local runtime
returns the real exception without registering a fake download.

The Calibration Board, Extractor, Material Library, Gradient Generator,
Gradient Extractor, Recipe Query, Gamut Coverage and Solver Cache tabs are part
of the local navigation. The existing calibration store/panel, extractor
store, canvas, panel, material-library panel, gradient-card panels and material
workbench panels run unchanged; the only LOCAL_ONLY changes are the
navigation/list/tab gate removals. The calibration panel's Generate and the
gradient generator keep failing at the native writer; the ColorChecker and
gradient-card Stage A standard-image paths complete.

The converter's existing 2D color editor is reachable from the local action bar.
It opens the same `Color2DOverlay` used by the server page and calls the same
preview store actions; no editor state or replacement logic is local. Crop and
auto-detect stay in `BasicSettings`. Material-archive previews work end to end.
A LUT source that exists only in the browser's IndexedDB LUT library does not
have a project LUT resource to upload to `/api/convert/preview` yet; imported
projects with a bound `projectLutFile` do. The bridge reports the real route
error instead of substituting a local edit path.

Expected to run unchanged because they use the same shared Python/NumPy/
OpenCV/SciPy/Pillow/Shapely/trimesh code and only need the generic session/
file/worker shims, but they still need route-by-route parity checks:

- `/api/convert/cleanup-session-files` (verified for the preview-editing
  session cache in the bridge test; the `/api/files` preview PNG itself is
  ephemeral).
- `/api/convert/export-materials` and other JSON-only material selection
  checks; the material catalog code is NumPy/SciPy-based.
- `/api/extractor/material-solver-cache/build`, `/delete`, `/details`,
  `/api/extractor/material-solver-runtime/build`, `/delete`, `/details` and
  `/api/extractor/material-dynamic-cache/prepare`, `/delete`; they share the
  same inline worker pool and MEMFS cache tree as the proven status routes,
  but their longer build/delete parity has not been measured in the browser.
- `/api/lut/*` list/info/colors/upload/merge/compare/details operations that
  use `LUTManager` and the shared merger (no native extension).
- `/api/five-color/*` query/match/details paths; swatch download writes 3MF
  and is blocked by the native writer.
- `/api/extractor/colorchecker-reference-normalize` for a browser-parsed custom
  xlsx reference; it uses the same NumPy color conversions as the proven
  standard-image routes and only needs a route-parity check.
- `/api/projects/*` paths that only validate/read/write project documents and
  session files; generated-file embedding depends on the writer.
- `/api/system/*` metadata/read-only paths; platform/process diagnostics may
  return unavailable values through the generic shims.

This is an inventory, not a parity claim. The browser harness proved the
transport, the puzzle/preview paths, the extractor/material library, the
preview-editing routes, the material workbench and the calibration/ColorChecker
paths listed above.

Need generic shims (already provided by the bridge, no feature adapter):

- Sync route/dependency handlers and worker submissions: thread shims and
  `LocalWorkerPool`.
- Uploads/downloads: MEMFS body/files contract and `/api/files` blob rewrite.
- Local-origin route guards: loopback `Host` and client identity on the ASGI
  scope.
- Long-running background cache/GLB work: inline `ThreadPoolExecutor` and
  `Thread.start` (single-thread semantics).
- Missing optional process/native modules at import time: the module shims
  listed above.
- Packaged backend data: the optional `python-data.zip` material tree is
  unpacked into MEMFS at boot; the routes read it normally.
- FatCat project/model composition: existing Pyodide FatCat wheel.
- Unhandled route errors: the local app returns the real exception type/message
  instead of a generic 500, so missing native modules are visible to the user;
  the server keeps its generic response.

Blocked by native dependencies (the app imports, but the route cannot complete):

- Any route that writes a Bambu/Orca 3MF through `utils/bambu_3mf_writer.py`,
  `utils/merged_bambu_3mf_writer.py` or `utils/threemf_io.py`: `neroued_3mf`
  is a native CPython extension. This includes `/api/convert/generate`,
  `/api/convert/generate-puzzle`, `/api/calibration/generate`,
  `/api/calibration/generate-single-stage-kit`, color-card export,
  recipe-swatch export, large-format multi-plate export, single-stage kit
  export, model-surface export and project delivery that needs a generated
  3MF.
- Native SVG analysis/rasterization through `lumina_svg_core` / `resvg_py`
  (`/api/convert/preview` for vector SVG, vector preview, large-format SVG).
- Vector geometry via `mapbox_earcut` / `manifold3d` (vector branches, model
  surface, segmented GLB).
- Vectorizer routes: `neroued_vectorizer` native extension.
- RAW camera input: `rawpy`; HEIC can be enabled by loading the Pyodide
  `pillow-heif` package if product support is needed. This includes ColorChecker
  source registration and calibration for RAW/DNG files; the standard-image
  ColorChecker path is proven.
- Workshop routes: `psutil` process control plus external `uv`/subprocess
  backends; cloud/feedback routes that require external HTTP services.

Puzzle-specific blocker list for full generate:

- `/api/convert/generate-puzzle` reuses the preview session and shared puzzle
  layout, then calls `worker_generate_model` per piece. The bridge already
  provides the inline worker pool and session/file transport. The remaining
  blocker is the per-piece 3MF writer (`neroued_3mf`) and the final
  `assemble_puzzle_3mf` package. `fatcat_metadata_neroued` itself is available
  from the existing Pyodide wheel.
- The local page currently previews through the local pipeline worker, so the
  puzzle hook has no backend session unless the bridge-backed preview path is
  used. A follow-up should let the local preview action create the generic
  session (or make local pipeline output available to the bridge) instead of
  adding a puzzle-specific session endpoint.

## Reducing the existing per-feature adapters

The bridge makes the shared backend route the primary implementation. After
parity is confirmed for each feature:

1. `local_pipeline.py` / `local_lut_bridge.py`: replace the local preview and
   LUT loading/apply entry points with `/api/convert/preview` and the shared
   LUT routes. The current adapter already calls shared code; the bridge mostly
   removes the worker message/shape glue.
2. `local_catalog.py`: remove after preview/generate build the catalog through
   the backend route. The shared `core.material_candidate_universe` remains the
   implementation either way.
3. `local_five_color.py`: replace query/match/details with the existing
   `/api/five-color/*` routes; keep only the browser library/store until
   swatch 3MF writing is available.
4. `local_template.py` / `local_fatcat.py`: replace template import and FatCat
   composition with the existing project/template routes once the writer
   boundary is solved; the shared `core.custom_3mf_templates` and
   `utils.fatcat_metadata` stay.
5. `local_mesh.py` and the mesh/FatCat worker overrides: keep until a generic
   browser writer can serve `utils.bambu_3mf_writer`/`utils.threemf_io`. This
   is the largest remaining blocker and must not be replaced with a second
   writer.

The browser worker/client/adapter and the Pyodide compatibility layer remain;
they are generic transport/runtime code, not per-feature adapters.

## Verification

- `python -m pytest tests/test_local_runtime_unit.py -q`: ASGI transport with
  multipart fields/files, the real puzzle layout route plus `/api/files/{id}`,
  the real extractor rotate/WB/extract/resolve/manual-fix/confirm/install flow
  with LUT and image downloads, the material-library list plus registered
  material/stage-file downloads, a material-archive preview session driven
  through crop, auto-detect, color/region replace, history, free colors, reset,
  gradient groups, layer images, editor-project export/restore and session-file
  cleanup, the recipe/gamut/cache route shapes, the native recipe-swatch
  writer failure, the ColorChecker reference/upload/detect/warp/calibrate/
  confirm/release flow with JPEG/PNG downloads, the calibration board
  route's real `neroued_3mf` error without a download, the gradient-card
  Stage A upload/extract/Stage A JSON/warp PNG/save/material-library flow, and
  the single-stage kit route's real `neroued_3mf` error without a download.
- `python -m pytest tests/test_colorchecker_resource_lifecycle_unit.py
  tests/test_colorchecker_adapter_unit.py
  tests/test_colorchecker_image_io_unit.py -q` covers the shared route and
  ColorChecker core behavior unchanged.
- `python -m pytest tests/test_single_stage_unit.py
  tests/test_single_stage_canary_integration_unit.py
  tests/test_single_stage_pt2_canary_integration_unit.py
  tests/test_stage_a_* tests/test_calibration_integration_unit.py -q` keeps
  the single-stage/gradient-card route and core suites green.
- `python -m pytest` for the preview/replace/editor and material route suites
  stays green.
- `python scripts/run_vitest.py run src/wasmLocal/__tests__ src/__tests__/*gradient* src/__tests__/*single*`:
  the local bridge adapter test covers gradient-card Stage A multipart uploads,
  Stage A JSON/warp blob downloads, material-save fields, the saved archive
  download and the single-stage kit's real 500 detail.
- `pnpm exec tsc -b`, `pnpm build:local`, and
  `node frontend/scripts/sync-wasm-local.mjs --check`. This slice changes only
  the local navigation/tab gates and tests, so the wasm-local lock is unchanged.
- Chromium 156 CDP static harness on a fresh static port (`19007`, no API
  proxy): the Gradient Generator tab showed the real `neroued_3mf` error with
  no download; the Gradient Extractor tab ran a synthetic 3x2 dataset through
  Stage A, displayed the RGB/hex/DeltaE00/RMSE/sample-box result, read the
  Stage A JSON blob, saved the archive, and listed the saved profile in the
  Material Library (83 profiles). The dark theme stayed active and the run made
  zero backend network requests.
