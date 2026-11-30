# Generic browser-local backend bridge (spike)

Date: 2026-12-01. Branch: `ykai55/spike/local-backend-bridge` from `dc5110d`.

Status: spike. The existing FastAPI app imports and serves real routes in
Pyodide through one generic ASGI transport. Puzzle layout preview and the
converter preview route are exercised end to end from the existing stores.
Full feature migration is not complete.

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
`download_url`, ...).

Sessions and files use the backend's existing `SessionStore` and
`FileRegistry` inside the worker. Their lifetime is the local worker lifetime.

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
`api/routers/converter/puzzle.py`, `core/puzzle.py`, `FileRegistry`,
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

Measured Chromium 156 CDP run on a fresh static port (`18981`, no API proxy):

- backend worker ready after 11,958 ms (Pyodide + packages + app import);
- first preview request to response: 35,105 ms including the 11,958 ms boot;
  preview image 480 x 360 loaded from a blob URL;
- puzzle overlay appeared after clicking the real checkbox; the overlay blob
  loaded and reported the shared warning about 4 straight internal edges;
- zero `/api`, `/health`, `/convert` or `/extractor` network requests in both
  the page-level fetch/XHR probe and CDP `Network.requestWillBeSent`.

These are measurements, not limits.

## Route inventory

The app imports every route. Runtime viability depends on the route's actual
dependencies, not on a feature-specific allowlist.

Proven end to end through the bridge:

- `/api/health`, `/api/session/*`, `/api/client-log`, `/api/files/*`.
- `/api/convert/preview` for a raster project LUT input, including the
  existing converter store state and the preview-cache publication path.
- `/api/convert/puzzle-layout-preview`, including the existing puzzle settings
  and `usePuzzleLayoutPreview` hook.

Expected to run unchanged because they use the same shared Python/NumPy/
OpenCV/SciPy/Pillow/Shapely/trimesh code and only need the generic session/
file/worker shims, but they still need route-by-route parity checks:

- Preview-cache operations: crop, auto-detect colors, replace colors, cleanup,
  gradient groups, layer images.
- `/api/convert/export-materials` and other JSON-only material selection
  checks; the material catalog code is NumPy/SciPy-based.
- `/api/lut/*` list/info/colors/upload/merge/compare/details operations that
  use `LUTManager` and the shared merger (no native extension).
- `/api/five-color/*` query/match/details paths; swatch download writes 3MF
  and is blocked by the native writer.
- `/api/extractor/*` non-RAW paths using Pillow; RAW needs `rawpy`.
- `/api/calibration/*` colorchecker and artifact paths that only use
  NumPy/Pillow/session files.
- `/api/projects/*` paths that only validate/read/write project documents and
  session files; generated-file embedding depends on the writer.
- `/api/system/*` metadata/read-only paths; platform/process diagnostics may
  return unavailable values through the generic shims.

This is an inventory, not a parity claim. The browser harness proved the
transport and the puzzle/preview paths only.

Need generic shims (already provided by the bridge, no feature adapter):

- Sync route/dependency handlers and worker submissions: thread shims and
  `LocalWorkerPool`.
- Uploads/downloads: MEMFS body/files contract and `/api/files` blob rewrite.
- Long-running background cache/GLB work: inline `ThreadPoolExecutor` and
  `Thread.start` (single-thread semantics).
- Missing optional process/native modules at import time: the module shims
  listed above.
- FatCat project/model composition: existing Pyodide FatCat wheel.

Blocked by native dependencies (the app imports, but the route cannot complete):

- Any route that writes a Bambu/Orca 3MF through `utils/bambu_3mf_writer.py`,
  `utils/merged_bambu_3mf_writer.py` or `utils/threemf_io.py`: `neroued_3mf`
  is a native CPython extension. This includes `/api/convert/generate`,
  `/api/convert/generate-puzzle`, color-card export, recipe-swatch export,
  large-format multi-plate export, single-stage kit export, model-surface
  export and project delivery that needs a generated 3MF.
- Native SVG analysis/rasterization through `lumina_svg_core` / `resvg_py`
  (`/api/convert/preview` for vector SVG, vector preview, large-format SVG).
- Vector geometry via `mapbox_earcut` / `manifold3d` (vector branches, model
  surface, segmented GLB).
- Vectorizer routes: `neroued_vectorizer` native extension.
- RAW camera input: `rawpy`; HEIC can be enabled by loading the Pyodide
  `pillow-heif` package if product support is needed.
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
  multipart fields/files and the real puzzle layout route plus
  `/api/files/{id}`.
- `python scripts/run_vitest.py run src/wasmLocal/__tests__`: existing local
  tests stay green (30 files / 286 tests) and the new adapter contract test
  covers JSON, FormData fields/files, error responses and file-URL rewriting.
- `pnpm exec tsc -b`, `pnpm build:local`, and
  `node frontend/scripts/sync-wasm-local.mjs --check`.
- Chromium 156 CDP static harness on port `18981`: existing store preview +
  existing puzzle settings/store end to end, zero backend requests.
