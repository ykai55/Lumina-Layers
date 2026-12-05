# Generic browser-local backend bridge

Date: 2026-12-02. Branch: `ykai55/feat/local-raw-vectorizer` from `61107c0`.

Status: in use. The existing FastAPI app imports and serves real routes in
Pyodide through one generic ASGI transport. Puzzle layout preview, the converter
preview route, preview-cache editing, the LUT extractor, the material library,
the material recipe/gamut/cache workbench, the Calibration/ColorChecker
standard-image path, the gradient-card Stage A extract/save path, the native
`neroued_3mf` writer, the native `lumina_svg_core` vector geometry engine, the
five-color query/swatch routes and the project workspace/revision data routes
run end to end from the existing stores. Calibration boards, single-stage kits,
puzzle pieces, material recipe swatches and five-color swatches now write real
3MF files through the same backend writer code. SVG input in vector modeling
mode now uses the real native geometry engine, `mapbox_earcut`, `manifold3d`,
`resvg_py` and Shapely 2.2 for preview, high-fidelity rasterization, 3D/GLB
preview and generation. Outline, transparent coating, keychain loop, relief,
fridge-magnet cavities, model-surface overlay and large-format tiling now use
the existing preview/generate routes through the same bridge. RAW camera input
now decodes through the real `rawpy`/LibRaw Pyodide wheel, and image
vectorization runs through the real `neroued_vectorizer` Pyodide wheel. Full
feature migration is not complete; the remaining native/OS blockers are listed
below.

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
| 3MF writing | C++ `neroued_3mf` + nanobind | Covered by a vendored Pyodide wheel built from upstream v0.4.2 | None known |
| Search kernel | Rust | WASM already used | None |
| SVG vector geometry | C++ `lumina-svg-core` + pybind11 | Covered by a vendored Pyodide wheel built from `native/lumina-svg-core` 0.3.0 | Vector preview, generation and hole compensation work |
| SVG rasterization | Rust `resvg` via `resvg_py` | Covered by a vendored Pyodide wheel built from `resvg-py` 0.5.0 | High-fidelity SVG preview/generation works |
| Vector geometry | `mapbox_earcut`, `manifold3d` | Covered by vendored Pyodide wheels built from 2.1.0 and 3.5.5 | Vector triangulation, analytic GLB and rasterio+manifold GLB work |
| Geospatial rasterization | `rasterio` + GDAL | Covered by the pinned Pyodide 0.28 rasterio/GDAL packages | Vector GLB V2 footprint rasterization works |
| RAW decode | libraw/`rawpy` | Covered by a vendored Pyodide wheel built from rawpy 0.28.0 + LibRaw 0.22.2 | Compressed-lossy DNG codec remains disabled; standard and lossless DNG/RAW paths work |
| Vectorizer | `neroued_vectorizer` | Covered by a vendored Pyodide wheel built from upstream 0.2.0 | Vectorizer output with stroke/paint-order currently falls back to the legacy SVG parser; the stroke-free output uses the native SVG engine |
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

## Desktop-only boundary

Browser-local mode only serves capabilities that can run in the browser. A
data-driven policy in `api/local_runtime.py` rejects requests that need the
installed desktop app before they reach the ASGI application:

- `/api/slicer` — installed slicer detection, custom executable paths and
  launching a local slicer process;
- `/api/workshop/v1` — Creative Workshop module install, runtime and backend
  process control;
- `/api/system/machine-registry/bed-model` — an STL read from the user's
  installed slicer;
- `/api/system/3mf-templates` — the desktop template store on the host
  filesystem.

The response is HTTP 501 with the stable body
`{"detail": "...", "code": "desktop_only"}`. Browser-safe system routes such as
health, bed sizes, registry/device data, and the project/workflow routes that
run through the bridge are not blocked. The browser-local UI does not expose
the corresponding desktop actions: Workshop and Settings are not local tabs,
the calibration tab uses a browser download instead of `SlicerSelector`, and
interface scale, generated-file directory and native bed model controls are
gated off.

These capabilities are not local-Web migration gaps. They depend on OS
processes, installed applications or host paths and stay desktop/backend only.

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
- Module-level shims exist only for the process-control module `psutil`, which
  backs desktop-only routes. Importing the app works; actually using process
  memory control raises a clear error. `mapbox_earcut`, `manifold3d`,
  `resvg_py` and Shapely 2.2 are real Pyodide wheels loaded before `api.app`.
- `lumina_svg_core` is the project's own C++/pybind11 extension built as a
  Pyodide side-module wheel. The wheel is loaded before `api.app`, so
  `core.native_svg_adapter`, `core.svg_coordinate_domain` and
  `core.svg_hole_compensation` import the same module and functions as the
  backend. There is no module shim and no second SVG geometry implementation.
- FatCat metadata comes from the existing Pyodide wheel
  (`fatcat_metadata_neroued`). It is loaded before `api.app`.
- `neroued_3mf` is the upstream C++ writer built with nanobind as a Pyodide
  wheel. The wheel is loaded before `api.app`, so `utils.bambu_3mf_writer`,
  `utils.merged_bambu_3mf_writer` and `utils.threemf_io` import the same
  `Document`/`WriteOptions`/`write_to_file` API as the backend. There is no
  Python reimplementation and no second 3MF writer.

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
httpcore, h11, certifi, ssl, sqlite3, lxml, cryptography, cffi, pycparser,
six, packaging, msgpack, NumPy, OpenCV, Pillow, SciPy, OpenBLAS, GEOS,
Shapely 2.2.0, rasterio 1.4.3, GDAL 3.8.3, affine, attrs, click and cligj.
Shapely 2.2.0 replaces the 2.0.7 package from the upstream lock; its entry is
kept in the vendored `pyodide-lock.json`. Existing `networkx`, `trimesh` and
`colormath` wheels stay in `python-packages`; the FatCat and neroued wheels
stay in `vendor/fatcat` and `vendor/neroued`.

`sync-wasm-local.mjs` verifies every local-backend wheel hash before copying.
The wasm-local lock records the added Pyodide files and `python-app.zip`.

### Native 3MF writer wheel

The browser runtime loads the upstream C++ writer as a Pyodide side module:

| Item | Value |
|---|---|
| Wheel | `vendor/neroued/neroued_3mf-0.4.2-cp313-cp313-pyodide_2025_0_wasm32.whl` |
| Wheel SHA-256 | `f4e761511153e4d6bc59e6ab3dd6de54b2410c12e6789c3b571c06b263e363f7` |
| Wheel size | 148,170 bytes |
| `_neroued_3mf.so` | 460,601 bytes; SHA-256 `42f276ca6e170ed3721219d03cdb1e5aec4eb914668360f1b61a2cf1289312a0` |
| Upstream | `https://github.com/Neroued/neroued_3mf` v0.4.2, commit `656f87c55caf742cef2e958a7fc5199cdba2c6f0` |
| Build | Emscripten 4.0.9, Pyodide 0.28 xbuildenv CPython 3.13.2 headers, nanobind 2.12.0 stable ABI (`Py_LIMITED_API=0x030C0000`) |

Build recipe:

1. Copy the upstream tree and apply
   `neroued-wasm/scripts/patches/external-model-requiredextensions.patch`
   (the same one-line Production-model patch used by the JS writer).
2. Compile `src/{types,builder,opc,writer,zip,watermark_detect}.cpp`,
   `python/src/bind.cpp` and nanobind's `src/nb_combined.cpp` with
   `-std=c++20 -fwasm-exceptions -fPIC -fvisibility=hidden -O3 -DNDEBUG`,
   `-DPy_LIMITED_API=0x030C0000`, `-DNEROUED_3MF_HAS_ZLIB=1`, `-sUSE_ZLIB=1`.
   OpenMP is disabled.
3. Link one side module with `-sSIDE_MODULE=1 -sSUPPORT_LONGJMP -shared`.
   The first wasm section must be `dylink.0`; the binding is linked manually
   rather than through `pyodide build`, matching the working FatCat Pyodide
   side-module path after its scikit-build-core CMake link was found to omit
   `dylink.0`.
4. Package `neroued_3mf/__init__.py`, `neroued_3mf/_neroued_3mf.so`,
   `py.typed` and the AGPL license into the Pyodide wheel.

A clean rebuild takes about 20.5 s on this machine and produces the same
module hash. The wheel is copied by the existing `integration-app/vendor/neroued`
directory entry in `sync-wasm-local.mjs`; its
hash is in `frontend/scripts/wasm-local.lock.json`. The worker loads it before
`api.app` and reports `neroued_load_ms` in the ready message. In the Node
Pyodide harness, `loadPackage` of the writer took 18 ms after the base packages;
the full browser run exercised `DocumentBuilder`, `add_mesh_object_zero_copy`,
`build`, `WriteOptions` and `write_to_file` through the real routes.

License: `neroued_3mf` is AGPL-3.0-or-later. The wheel, `LICENSE` and the
complete corresponding source (upstream revision, the patch above and this
build recipe) must stay available when the bundle is distributed. Serving the
WASM writer to browser users is a network interaction under AGPL section 13,
so users must be offered the corresponding source, including any modifications.
The app's own license is separate; do not treat the wheel as MIT/BSD or remove
the notice.

### Native SVG geometry wheel

`native/lumina-svg-core` is the project's own Apache-2.0 C++/pybind11 SVG
geometry engine. It is now built as two Pyodide side modules and vendored as a
wasm32 wheel:

| Item | Value |
|---|---|
| Wheel | `vendor/python-packages/lumina_svg_core-0.3.0-cp313-cp313-pyodide_2025_0_wasm32.whl` |
| Wheel SHA-256 | `65c70b23a608a070c0ff91616141f17c4ea6b5981244bd74078818836e883cd5` |
| Wheel size | 745,489 bytes |
| `_lumina_svg_core.so` | 1,241,243 bytes; SHA-256 `9cd86c5caf8f7a47914ec7b51758c33a10779ce66b3dde7f9b1650224821ff8f` |
| `_lumina_svg_compensation.so` | 922,984 bytes; SHA-256 `9d30ca279f35347d27358a555115c8950645cf803b72ca045782208709af9078` |
| Source | `native/lumina-svg-core` 0.3.0 snapshot, Apache-2.0 |
| Build | Emscripten 4.0.9, Pyodide 0.28 xbuildenv CPython 3.13.2, pybind11 3.1.0, LunaSVG `59690a23981489acc3f73b8db229ef57bb69c544`, Clipper2 `21ebba05db8894f0c7217ad35ea518080f324946` |

Build recipe:

1. The standard scikit-build-core/pyodide path does not configure this
   project: CMake requires a host Python interpreter and NumPy while
   cross-compiling to wasm32. The build uses the same manual Emscripten
   side-module pattern as the 3MF writer.
2. Clone the pinned LunaSVG and Clipper2 revisions and apply the checked-in
   `patches/lunasvg-paint-recorder.patch` and
   `patches/clipper2-svg-miter-fallback.patch`.
3. Compile LunaSVG, the vendored PlutoVG C sources, Clipper2 and the
   `lumina_svg_core` C++ sources with `-std=c++17 -O3 -fPIC
   -fwasm-exceptions -sSUPPORT_LONGJMP`, the Pyodide CPython 3.13 headers and
   the `LUNASVG_BUILD_STATIC`/`PLUTOVG_BUILD_STATIC` definitions.
4. Link `_lumina_svg_core.so` (bindings, recorder, kernel, projection, stroke
   expansion) and `_lumina_svg_compensation.so` (hole compensation) with
   `-sSIDE_MODULE=1 -sWASM_BIGINT -shared`. The first wasm section is
   `dylink.0`.
5. Package both modules, the package `__init__.py`, the Apache-2.0 license and
   all `THIRD_PARTY_LICENSES` into the wheel.

The wheel is built from the in-repo 0.3.0 snapshot; the desktop venv installs
the 0.3.4 PyPI release. Both expose result schema 4 and the Python entry points
used by `core.native_svg_adapter`, `core.svg_coordinate_domain` and
`core.svg_hole_compensation`; the local timing payload reports
`native_version: "0.3.0"` for this wheel.

The reproducible command is `scripts/build_lumina_svg_wasm.sh`; it requires
`EMSDK_DIR`, `PYODIDE_ROOT` and `PYBIND11_INCLUDE`. A clean rebuild takes about
25 s on this machine and produces the wheel hash above. The only
geometry-adapter change required for Pyodide was the ragged-offset handoff:
Shapely 2.2's `from_ragged_array` expects int64 offsets on every platform, and
`intp` is int32 on wasm32, so `core/native_svg_adapter.py` converts the native
`uint64` offsets to checked int64 values before the call. The local converter
preview and Generate actions route SVG input through the existing bridge
session (`ActionBar`), matching the puzzle path; it does not add a second SVG
implementation. No C++ source was changed.

License: `lumina-svg-core` is Apache-2.0. The wheel carries its `LICENSE`,
`THIRD_PARTY_NOTICES.md` and the LunaSVG/PlutoVG/Clipper2/FreeType/stb/
ChromaPrint3D/pybind11 license texts. The Apache-2.0 source and this build
recipe are part of the repository. Keep the wheel, notices and license files
together when the browser bundle is distributed.

### Vector/SVG dependency wheels

The remaining vector/SVG Python APIs are provided by real Pyodide wheels built
from the same upstream versions as the backend venv:

| Wheel | SHA-256 | Size | Upstream / license |
|---|---|---|---|
| `mapbox_earcut-2.1.0-cp313-cp313-pyodide_2025_0_wasm32.whl` | `cfa4c5b2746dbf0f0530b95342392e25e8b6f42841e3fbbeafebcf3edabae397` | 38,369 B | `skogler/mapbox_earcut_python` 2.1.0; ISC; `_core.so` 111,479 B |
| `manifold3d-3.5.5-cp313-cp313-pyodide_2025_0_wasm32.whl` | `fe749c3d5162642f2c94901403251c6f1a8ee2ce1093f3819d4267d7dab27244` | 374,633 B | `elalish/manifold` 3.5.5; Apache-2.0; Clipper2 BSL-1.0; `manifold3d.so` 1,177,074 B |
| `shapely-2.2.0-cp313-cp313-pyodide_2025_0_wasm32.whl` | `3d962f0b360be905d7ce78685db7274067eb51d09ea8d16fdc161d19408b66c0` | 371,930 B | `shapely/shapely` 2.2.0; BSD-3-Clause; links the Pyodide GEOS 3.12.1 shared library |
| `resvg_py-0.5.0-cp313-cp313-pyodide_2025_0_wasm32.whl` | `f544082e19158df7a14f460adc506807361d5dacbf697e32082d8dbbd9d10664` | 929,976 B | `baseplate-admin/resvg-py` 0.5.0; MIT wrapper, resvg/usvg MPL-2.0, tiny-skia BSD-3-Clause; `.so` 2,426,954 B |

`rasterio 1.4.3`, `gdal 3.8.3`, `affine 2.4.0`, `attrs 25.2.0`,
`click 8.2.1` and `cligj 0.7.2` come from the pinned Pyodide 0.28 packages
and are vendored under `offline-runtime/vendor/pyodide/v0.28.0/`. They feed
`core/pipeline/vector_glb_preview.py` and `core/pipeline/s11_glb_preview.py`;
the pinned Pyodide lock already contains every file and hash.

Build recipe: `scripts/build_vector_wasm.sh` with `EMSDK_DIR`, `PYODIDE_ROOT`,
`RUSTUP_TOOLCHAIN=nightly-2025-02-01` and `PYODIDE_RUNTIME`. The script
downloads the pinned sdists, builds the four side modules, packages the wheels
and prints their hashes. Cross-compilation edits, all in the build copy:

1. `mapbox_earcut` uses nanobind 2.12.0 stable ABI (`Py_LIMITED_API`).
2. `manifold3d` builds the static library with `MANIFOLD_PAR=OFF`,
   `MANIFOLD_CROSS_SECTION=ON` and the pinned builtin Clipper2, then compiles
   its nanobind binding manually. `-Wno-c++11-narrowing` covers the wasm32
   `size_t` check in the MeshGL64 `vert_properties` property.
3. Shapely 2.2 is built against GEOS 3.12.1 headers and the Pyodide NumPy 2.2.5
   headers. Cython 3.0.12 output references NumPy 2.3 accessors
   (`PyDataType_TYPEOBJ` and friends) that the 2.2 headers do not provide yet,
   so the build supplies the same direct-field accessors as compile definitions.
4. `resvg_py` is built with maturin and the Pyodide Rust sysroot. Rust 1.86
   needs the two upstream let-chain expressions rewritten and the
   `let_chains` feature enabled; no rendering code changes.

Licenses: the wheels and the Pyodide GEOS/rasterio/GDAL packages carry their
license files under `offline-runtime/vendor/licenses/`. `resvg_py` statically
links MPL-2.0 resvg/usvg crates; the pinned `Cargo.lock` and this build recipe
are the corresponding-source record. Keep the wheels, license files and
`vendor/LICENSES.md` together when the browser bundle is distributed.

Measured Node Pyodide 0.28 run with the generated `python-app.zip` and all
wheels (3-paint SVG, 48 mm width, 4-color LYBW source LUT):

| Path | Result | Time |
|---|---|---|
| `/api/convert/preview` (vector) | HTTP 200, 480 × 384 PNG, analytic GLB registered | 406 ms |
| `/api/convert/glb-status/{id}` | `ready`, 7,752-byte GLB | 47 ms GLB build |
| `/api/convert/generate` (vector) | HTTP 200, 126,076-byte 3MF, 4 components | 1.18 s |
| `/api/convert/preview` (high-fidelity SVG) | HTTP 200, 434 × 339 preview through `resvg_py` | 1.62 s |

These are measurements, not limits.

Remaining limits in this slice:

- `resvg_py` renders vector shapes without system fonts in Pyodide. SVG
  `<text>` needs an explicit `font_files`/`font_dirs` resource; the current
  `svg_rasterizer.py` call does not pass one, so text is omitted rather than
  substituted.
- Vector and bridge-geometry batch mode remains unavailable: the local batch
  plan is one image per direct pipeline input and has no per-item bridge
  preview/generate session, while large format and puzzle return package
  shapes that the one-Production-3MF-per-item ZIP contract does not represent.
  Single-file vector and geometry preview/generate use the bridge; batch keeps
  the real `local_wasm_issue_*` validation errors for those settings.
- Vectorizer stroke/paint-order output uses the legacy SVG fallback; see the
  vectorizer wheel section for the Pyodide GEOS limit.

### RAW decoder wheel

`rawpy` and its bundled LibRaw are built as one Pyodide side module. The Python
package is unchanged; the native `_rawpy` extension statically links
`libraw_r.a`, so there is no second RAW decoder and no Python-side format
conversion.

| Item | Value |
|---|---|
| Wheel | `vendor/python-packages/rawpy-0.28.0-cp313-cp313-pyodide_2025_0_wasm32.whl` |
| Wheel SHA-256 | `49fdd0a32ec462c4ad085d7c82f50c495445d224f711ecd628b84d28bf424e56` |
| Wheel size | 1,387,072 bytes |
| `_rawpy.so` | 1,318,091 bytes; statically links LibRaw 0.22.2 |
| Upstream | rawpy 0.28.0 sdist, LibRaw 0.22.2 (`external/LibRaw` in the sdist) |
| Build | Emscripten 4.0.9, Pyodide 0.28 xbuildenv CPython 3.13.2, Cython 3.0.12 generated against NumPy 2.2.5 |
| License | rawpy MIT; LibRaw LGPL-2.1 or CDDL-1.0 |

Build recipe: `scripts/build_rawpy_wasm.sh` with `EMSDK_DIR`, `PYODIDE_ROOT`
and `PYODIDE_RUNTIME` (the Pyodide 0.28 package directory containing the
NumPy 2.2.5 wheel). The script downloads the rawpy sdist, configures LibRaw
with `LIBRAW_PATH`, no OpenMP/LCMS/Jasper/JPEG/ZLIB, builds `libraw_r.a`,
Cythonizes `_rawpy.pyx` with NumPy 2.2.5's `.pxd` files, and links one side
module with `-sSIDE_MODULE=1 -sWASM_BIGINT -shared`. LibRaw's lossless DNG
decoder is internal; the optional lossy JPEG DNG codec is disabled. The module
was checked against the host output on the Kodak DC50 fixture:

| Check | Host rawpy | Pyodide rawpy |
|---|---|---|
| `decode_raw_image_bytes` BGR SHA-256 | `d45dd419d5c329394362e8e6f9a933f3b289a474f8ac84c65b59a7e5607142dd` | same |
| strict linear preview SHA-256 | `786382cb203a33b272382ee62436f2b88663825fc063b77ba1452923e7fa9c76` | same |

The checked-in build script was exercised from a separate work directory. Its
wheel hash differs because the generated Cython C++ embeds the work path, but
the module decoded the same fixture to the same hashes. The table records the
vendored wheel, not a byte-for-byte rebuild guarantee.

### Vectorizer wheel

`neroued_vectorizer` is built from the 0.2.0 sdist as a Pyodide side module.
The existing `api.workers.vectorizer_workers.worker_vectorize` calls the same
`VectorizerConfig` and `vectorize()` API; no route or worker branch is added
for the browser.

| Item | Value |
|---|---|
| Wheel | `vendor/python-packages/neroued_vectorizer-0.2.0-cp313-cp313-pyodide_2025_0_wasm32.whl` |
| Wheel SHA-256 | `47a7d08fa71125e30cfeebd82e7bffe3ed565327773d395c8de7cd919dca9e5f` |
| Wheel size | 3,583,555 bytes |
| `_core.so` | 3,539,165 bytes; statically links OpenCV 4.9.0, potrace 1.16, Clipper2, spdlog and image codecs |
| Upstream | neroued_vectorizer 0.2.0 sdist, OpenCV 4.9.0, potrace 1.16, zlib 1.3.1 |
| Build | Emscripten 4.0.9 with `-fwasm-exceptions`, Pyodide 0.28 xbuildenv CPython 3.13.2, pybind11 2.13.6 |
| License | GPL-3.0-or-later; OpenCV Apache-2.0; potrace GPL-2.0-or-later; Clipper2 BSL-1.0; spdlog MIT; image codecs as listed in `vendor/LICENSES.md` |

Build recipe: `scripts/build_neroued_vectorizer_wasm.sh` with `EMSDK_DIR`,
`PYODIDE_ROOT` and `PYODIDE_RUNTIME`. It configures OpenCV 4.9.0 with only
`core,imgproc,imgcodecs`, no OpenMP/IPP/TBB/SIMD, and `-fwasm-exceptions`;
compiles potrace and zlib as PIC static libraries; compiles the vectorizer
sources and the pybind11 binding with `-std=c++20 -fvisibility=hidden`; then
links one side module with `-sSIDE_MODULE=1 -sWASM_BIGINT -shared`. The
cross-compilation edit `-DFMT_CONSTEVAL=` is needed because the bundled
spdlog/fmt consteval checks do not evaluate under the wasm32 clang frontend.
The `-fvisibility=hidden` compile/link is required so the side module exports
only `PyInit__core` and its RTTI, matching the working nanobind/3MF pattern.
The image-codec objects are compiled with `-fwasm-exceptions`; this maps
`longjmp` to the `__wasm_longjmp` symbol that Pyodide exports instead of the
JavaScript-only `emscripten_longjmp` import.

The 64 x 64 three-color fixture produced the same SVG on the host module and
the wasm module: 17 shapes, 4 resolved colors, 83,908 bytes, SHA-256
`eb962b00164df535df547001f3645800653d2c5305bba622cf39a04db85bcaed`. A clean
rebuild from a different work path produced the same module behavior and SVG
but a different wheel hash, because Cython and the object paths are embedded in
the side module; the tables above record the vendored artifacts, not a
byte-for-byte rebuild contract.

Measured Node Pyodide 0.28 route run with the generated `python-app.zip` and
all wheels:

| Path | Result | Time |
|---|---|---|
| `/api/system/image-preview` (iPhone 6s Plus DNG, 4032 x 3024) | HTTP 200, 16,426,395-byte PNG | 8.35 s |
| `/api/convert/preview` (decoded DNG, 48 mm, 4-color LUT) | HTTP 200, 480 x 480 PNG, 12-color palette payload | 5.14 s |
| `/api/convert/generate` (decoded DNG) | HTTP 200, 10,493,758-byte 3MF | 49.57 s |
| `/api/vectorize` (64 x 64 PNG) | HTTP 200, 17 shapes, 4 colors | 303 ms |
| `/api/convert/preview` (vectorizer SVG, stroke disabled) | HTTP 200, native SVG backend, 480 x 480 PNG | 507 ms |
| `/api/convert/generate` (vectorizer SVG) | HTTP 200, 190,077-byte 3MF | 1.29 s |

Remaining limits in this slice:

- LibRaw is built without the optional lossy JPEG DNG codec and without
  LCMS/Jasper. Standard uncompressed/lossless DNG and the common camera RAW
  formats covered by LibRaw's internal codecs work; lossy DNG input returns
  the normal decode error.
- `neroued_vectorizer`'s default stroked output uses
  `paint-order="stroke fill"`, which `lumina_svg_core` 0.3.0 rejects; the
  converter then uses its legacy SVG parser. On the current Pyodide GEOS build,
  that fallback can raise an uncaught GEOS topology exception for complex
  self-intersecting paths. Stroke-free vectorizer output stays on the native
  SVG engine and completes image → vector → 3MF end to end; the vectorizer
  panel exposes the existing stroke toggle.
- HEIC/HEIF remains an optional `pillow-heif` package; it is not required for
  RAW or the vectorizer.

## What ran unchanged

`api/app.py`, all route modules, `api/routers/converter/preview.py`,
`api/routers/converter/puzzle.py`, `api/routers/calibration.py`,
`api/routers/extractor.py` ColorChecker routes,
`api/routers/single_stage.py` gradient-card extract/save routes,
`core/puzzle.py`, `core/colorchecker/*`, `core/single_stage/*`, `FileRegistry`,
`SessionStore`, request validation, middleware and response serialization ran
without a feature adapter.

Vector SVG preview through the real ASGI app:

1. the existing converter store uploads the SVG as the normal `image` form
   file and the selected LUT as `project_lut`; `modeling_mode=vector` selects
   the shared vector branch;
2. `/api/convert/preview` calls the normal worker, `core.vector_engine`
   imports `lumina_svg_core` from the vendored wheel and runs
   `analyze_svg`, returning the same `NativeSvgGeometry` shape data,
   clipped shapes, silhouette, coordinate domain and provenance as the
   desktop backend;
3. `core.svg_coordinate_domain` uses the native `project_regions_to_grid` and
   `canonicalize_grid_regions` entries, and optional SVG hole compensation uses
   `_lumina_svg_compensation.find_holes_mm` from the same wheel;
4. the route returns a real preview PNG and the existing palette, without a
   local SVG parser or geometry implementation. `FileRegistry` stores the
   preview and the adapter resolves `/api/files/...` to a blob URL.

Measured Node Pyodide run with the generated `python-app.zip`, all vendored
wheels and a 3-paint SVG at 48 mm width: `/api/convert/preview` returned HTTP
200 in 449 ms, a 480 x 384 PNG and three palette entries; the timing payload
reported `geometry_backend: "native"`, `native_version: "0.3.0"`,
`native_schema_version: 4`, three input paints and four visible components.
The same request against the host backend with the 0.3.4 wheel returned a
480 x 384 preview through `/api/convert/preview`.

The existing local converter page also reaches the same code. `setImageFile`
selects vector modeling mode for SVG, the existing local LUT library supplies
its normal project LUT, and the preview action routes SVG through the bridge
instead of the raster local plan. The page uses the same `Scene3D` center as
the hybrid page; the bridge preview session supplies `preview_glb_url` through
`/api/convert/glb-status/{id}`, and the original `ActionBar` shows the bridge
layer images. Measured Chromium 156 run on a fresh static port (`19446`, no API
proxy, dark theme): importing a 4-color `.npz` LUT and a 3-paint SVG, then
clicking `预览`, produced a 600 x 480 bridge preview in 5.1 s. The page-level
fetch/XHR probe and CDP `Network.requestWillBeSent` recorded zero `/api`,
`/health`, `/convert` or `/extractor` network requests. The same bridge session
exposes the analytic vector GLB to `Scene3D`; Generate uses
`/api/convert/generate` and returns the normal 3MF download.

Plain-raster previews use the same bridge preview action. For a material
source, the selected materials are packaged by the existing local material
archive builder and sent as `project_materials`; the archive uses the
`lumina_material_export.json` directory contract, and the shared importer
ignores an early empty bundle marker. For an IndexedDB LUT, its original bytes
are staged through the existing LUT upload route and the preview request uses
the resolved LUT name. `/api/convert/preview` returns the real 2D preview and
binds the session used by `/api/convert/glb-status/{id}` and
`/api/convert/layer-images/{id}`. The shared `Scene3D` renders the preview GLB,
the shared `ActionBar` fetches and shows the layer-image strip, and the
`Color2DOverlay` sub-tab provides the 2D editing view. Single-image Generate
uses the normal `/api/convert/generate` route through the bridge. Batch keeps
the existing local queue and worker pipeline because its one-3MF-per-image ZIP
contract has no bridge session per item.

Geometry and auxiliary features through the real ASGI app:

1. `frontend/src/wasmLocal/localBridgeCapabilities.ts` is a data table of
   selected converter features whose existing routes run through the bridge:
   vector input, outline, coating, cloisonné, relief, keychain loop,
   fridge-magnet cavities, puzzle, large format and model surface. It remains
   part of the local direct-export plan identity; the shared action bar does
   not branch per feature.
2. The shared converter sub-tabs expose the existing geometry/auxiliary
   widgets in `LOCAL_ONLY`; the existing preview and Generate actions then call
   the normal `/api/convert/preview`, `/api/convert/generate`,
   `/api/convert/generate-large-format` or `/api/convert/model-surface/*`
   routes. Outline/coating/loop/relief/fridge settings travel as the same
   request fields the server page sends.
3. Model surface keeps the existing `ModelSurfacePanel` and full `Scene3D`
   selector. Upload and face selection use the real model-surface routes; the
   preview places the recoloured artwork on the selected face and Generate uses
   `/api/convert/generate` with the same surface payload.
4. Large format uses the existing tile controls and
   `/api/convert/generate-large-format`; the normal `/api/files` blob rewrite
   serves the tile ZIP.

Measured Chromium 156 CDP runs on a fresh static port (`19621`, no API proxy,
dark theme) using the existing local UI and the existing backend worker:

| Run | Interaction | Result |
|---|---|---|
| outline + keychain loop | preview then Generate | bridge preview with GLB; 126,673-byte 3MF, 6 components |
| large format | preview then Generate | 90,674-byte ZIP containing one real `art_R1C1.3mf` |
| model surface | upload box STL, pick a face, preview, Generate | recoloured artwork on the model; 151,704-byte 3MF with model-surface assembly |

The page-level fetch/XHR probe and CDP `Network.requestWillBeSent` recorded
zero `/api`, `/health`, `/convert` or `/extractor` network requests in all
three runs. The route-level bridge test also covers outline + coating + loop
and large-format ZIP generation; its three tests ran in 4.88 s on the host.
The local path did not add a geometry adapter, copied route logic, writer or
second UI.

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
4. Generate swatch calls the real
   `/api/extractor/generate-material-swatch` route. With the writer wheel it
   returns the normal download and legend preview URLs; the downloaded 3MF has
   one object per material and passes the watertight validator.

Before the writer wheel, the measured Chromium 156 run on static port `18993`
(no API proxy) recorded Recipe Query loading 82 packaged profiles, a four-layer
recipe (`#A48372`), and Generate swatch reporting `ModuleNotFoundError: No
module named 'neroued_3mf'` with no download. Gamut Coverage reported 4.3%
sRGB coverage for four materials and four contribution rows. Solver Cache
showed "not built" for both the fixed cache and the hybrid runtime cache.
The current swatch UI run on port `19101` generated and downloaded a
35,161-byte 3MF with zero backend requests.

Calibration and ColorChecker through the real ASGI app:

1. the existing Calibration Board tab is part of the local navigation. Its
   color mode, block/gap/backing controls and `SlicerSelector` are unchanged;
   Generate calls the real `/api/calibration/generate` route. With the writer
   wheel it shows the normal status, preview, layer images and download link;
   the downloaded 3MF is a watertight four-material calibration board.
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
   24 patches. RAW/DNG input uses the same routes through the vendored
   `rawpy`/LibRaw wheel.

Before the writer wheel, the Chromium 156 run on static port `18999` (no API
proxy) showed the real `neroued_3mf` error and no fake file. The current run on
port `19101` generated a 647,684-byte calibration-board 3MF, showed the preview
and layer URLs, downloaded it through the existing button and made zero
`/api`, `/health`, `/convert` or `/extractor` network requests. The Extractor
ColorChecker dialog still loads the reference list, auto-detects the 24
patches, displays the calibrated image and metrics, and accepts the result
(`已校色 ✓`).

Gradient-card generation and extraction through the real ASGI app:

1. The local navigation includes the existing Gradient Generator and Gradient
   Extractor tabs. They mount `GradientCardGeneratePanel` and
   `GradientCardExtractPanel` with `useCalibrationStore` and
   `useSingleStageStore`; no local panel or algorithm is added;
2. Generate posts the existing single-stage palette/substrate/layer-height form
   to `/api/calibration/generate-single-stage-kit`. In Pyodide the route builds
   the shared kit geometry and writes the kit 3MF through the vendored writer;
   it returns the normal kit ZIP, manifest and preview URLs;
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

Before the writer wheel, the Chromium 156 run on static port `19007` (no API
proxy) showed `ModuleNotFoundError: No module named 'neroued_3mf'` for the
single-stage kit. The current Node Pyodide harness returned the kit ZIP and
manifest in 0.72 s. The Gradient Extractor ran a synthetic 3x2 gradient-card
dataset through the real Stage A route and displayed RGB `129, 117, 108`, hex
`#81756C`, mean/max DeltaE00 `0.029/0.354`, linear RMSE `0.0013`, 6 sample
boxes per substrate and `identity` orientation. The Stage A JSON blob contained
the real `parameters.channels[0].E` values; saving `Bridge Synthetic PLA`
reported success and the Material Library listed 83 profiles including that
archive. The dark theme stayed active and the run made zero `/api`, `/health`,
`/convert` or `/extractor` network requests.

Project workspace and revisions through the real ASGI app:

1. `ProjectWorkspace`, `ProjectToolbar`, `ProjectResourceLeases`,
   `ProjectDeviceDialog` and the existing project/revision stores are mounted
   in `LOCAL_ONLY`; there is no browser-only project page or second adapter.
2. `frontend/src/project/browserStorage.ts` provides the generic IndexedDB
   transaction helpers. The existing recent-project catalog
   (`lumina-project-files-v1`) and revision store
   (`lumina-project-recovery-v1`) keep their record shapes and keys. A project
   is keyed by `projectId`; each revision is keyed by `projectId:revisionId`.
   Browser-local saves treat a completed catalog write as persisted, so the
   project toolbar, references and revision history survive a page reload.
3. Converter saving uses the shared `captureCurrentProject()` and `.lum`
   serializer. In local mode a selected IndexedDB LUT is bound as the normal
   `project_lut` file, and selected materials use the existing browser material
   bundle. A browser template is written into the project as its normal
   template asset and imported back into the local template library on restore.
4. Opening a saved project runs the same shared converter adapter. Restore
   creates a real `/api/convert/preview` session when the saved snapshot had a
   preview; version restore reuses the same adapter and keeps the catalog entry
   bound to the project. The local `.lum` importer/exporter uses the same
   converter payload, recipe mapper and project validator, and carries the
   bridge geometry settings plus the heightmap and model-surface assets. A
   model surface is re-uploaded and its saved face reselected through the
   existing `/api/convert/model-surface/*` routes during restore. Extractor and
   single-stage checkpoints use `/api/projects/workflows/{kind}` and their
   downloads use the normal `/api/files` blob rewrite.
5. Project center "Revision history" lists the persisted snapshots. Restoring
   an older one runs the same transaction/rollback path as opening a file; the
   next save appends a new revision. The revision cap is 24 per project, and a
   failed catalog write never claims a persisted save.

Measured Chromium 156 CDP run on a fresh static port (`19321`, no API proxy,
dark theme) using the existing UI:

- created a converter project, uploaded a raster source, saved at `88 mm`,
  then saved a second revision at `66 mm`; revision history showed 1 and then 2
  snapshots;
- restored the older revision, verified the width returned to `88.0 mm`, and
  saved it as a new revision;
- reloaded the page, confirmed the recent-project entry and all 4 revisions
  were still in IndexedDB, reopened the project and verified the converter width
  and image returned;
- the page-level fetch/XHR probe and CDP `Network.requestWillBeSent` recorded
  zero `/api`, `/health`, `/convert` or `/extractor` network requests. The only
  runtime request family was `/wasm-local/*`.

A second Chromium 156 run on static port `19437` (no API proxy, dark theme)
used `frontend/scripts/verify-local-project-geometry-cdp.mjs`:

- created a named converter project, imported a project containing outline,
  keychain loop, relief and a bound heightmap, then saved it through the project
  toolbar;
- reloaded and reopened that project from the local project center; the
  outline, keychain and relief switches were still enabled and `heightmap.png`
  was still bound;
- previewed through the bridge and generated a new 807,712-byte 3MF. The ZIP
  passed `unzip -t` and contains `[Content_Types].xml`, `_rels/.rels`,
  `3D/3dmodel.model` and `3D/Objects/object_1.model`;
- the page fetch/XHR probe and CDP request log recorded zero `/api`, `/health`,
  `/convert` or `/extractor` requests.

Project content keeps the real error rather than a local substitute: a project
whose converter document requires Workshop runtime content, an editor
checkpoint or batch files remains outside the local project subset. Outline,
coating, cloisonné, relief, keychain loop, fridge magnets, large format, model
surface, vector and puzzle settings are preserved and restored; their existing
routes still run through the bridge. Batch mode remains on the direct
pipeline plan, which has no bridge session per item, so a batch that selects
those geometry features reports the same per-file validation error instead of
silently dropping them. Native model/vector project content is no longer
blocked.

## Converter layout

`LOCAL_ONLY` uses the hybrid converter page shell, not a local-specific
layout:

- the primary tabs and converter/material/LUT secondary tabs come from the
  shared `TabNavBar` and `SubTabBar`; local filtering hides Workshop, Settings,
  the cloud stores and the desktop LUT library, and adds the browser-local LUT
  merge page. Navigation state still lives in `useWidgetStore`.
- the center is the shared `Scene3D`. `browserLocal` skips client-log relay,
  scene transition snapshots and native bed geometry, while keeping the normal
  store-backed preview GLB, generated GLB, session, layer images, model-surface
  selector and layer overlays. When the loaded GLB bounds arrive,
  `PreviewCameraRangeBridge` frames them with the shared
  `createPreviewSpace`/`computeScaledPreviewBounds`/`computeFitDistance` tools
  and moves the orbit target to the model centre; it no longer leaves the
  camera at the bed-only pose.
- `ActionBar` keeps its original preview, batch, layer-strip and output
  controls. `SlicerSelector` gains the generic `browserDownloadOnly` mode, so
  the local page generates through `/api/convert/preview` plus
  `/api/convert/generate` and downloads in the browser instead of probing or
  launching a desktop slicer. Batch keeps `LocalBatchPanel` inside the same
  action-bar surface.
- `BasicSettings` keeps its original cards. The local material picker and local
  LUT library are data adapters inside the existing color-source card; local
  layer-height and backing constraints stay as short notes.
- `LocalDevicePicker` replaces `BedSizeSelector` in the action bar, and the
  local 3MF template picker plus optional direct-pipeline export sit in a
  collapsed advanced section of the same action bar.

Removed local-only layout code: `LocalPreviewPanel.tsx`, `LocalLutNav.tsx`
and `LocalScene3DPreview.tsx`. The deleted components were the parallel center,
navigation and result viewer; no second layout or viewer remains. The
browser-only data adapters that remain are IndexedDB LUT/template storage, the
local device table, the local material archive builder, the direct worker
pipeline used for batch/advanced export, and the generic bridge transport.

Measured Chromium 156 CDP runs on fresh static port `19446` (no API proxy, dark
theme, 1440 x 900) selected 4, 6 and 8 offline materials and separately
imported a 4-color `.npz` LUT. Each run previewed through the bridge, rendered
the preview in the shared `Scene3D` canvas, fetched the `分层预览` layer strip,
then generated and downloaded a valid 3MF (4-, 6- and 8-component models for
the material runs). The page-level fetch/XHR probe and CDP
`Network.requestWillBeSent` recorded zero `/api`, `/health`, `/convert` or
`/extractor` requests in all four runs. The screenshots show the upstream
header tabs, converter sub-tabs, project toolbar, left `BasicSettings` dock,
right `ActionBar` dock and centered bed scene.

Camera framing for the 60 x 33.7 x 1.6 mm preview/generated model before and
after generation: position `[0, -45.32, 98.19]`, orbit target `[0, 0, 0]`,
FOV 45. A pointer drag moved the camera while keeping the target; a wheel zoom
reduced the orbit distance; clicking a layer thumbnail opened
`LayerMaskViewerDialog`; the color sub-tab opened `Color2DOverlay`. All of that
ran with zero backend requests. The previous bed-only pose was
`[0, -247.94, 537.21]`, which made the same model tiny in the 256 mm bed.

## Native 3MF writing through the bridge

The writer wheel makes the existing writer routes produce real 3MF archives
without a feature adapter or a second writer:

- `/api/calibration/generate` returns the normal `CalibrationResponse`
  (`download_url`, `preview_url`, layer URLs) and a watertight 3MF.
- `/api/convert/generate-puzzle` reuses a preview session, runs the shared
  puzzle layout and per-piece workers through `LocalWorkerPool`, and assembles
  one 3MF with one assembly per piece.
- `/api/extractor/generate-material-swatch` returns the normal swatch
  `download_url` and legend `preview_url`; the 3MF has one object per material.
- `/api/calibration/generate-single-stage-kit` returns the normal kit ZIP and
  manifest; it was not part of the watertight acceptance set.

Measured Node Pyodide run with the kernel runtime and the generated
`python-app.zip` (after boot):

| Route | Result | Time | Output |
|---|---|---|---|
| Calibration board, 4-color RYBW | HTTP 200 | 3.34 s | 647,686-byte 3MF, 4 objects, 36,992 vertices, 58,608 triangles |
| Puzzle preview + layout + generate, 2 x 2 | HTTP 200 | 0.55 s + 0.02 s + 13.2 s | 692,656-byte 3MF, 4 assemblies, 12 objects, 26,995 vertices |
| Material recipe swatch, 4 recipes | HTTP 200 | 0.39 s | 35,266-byte 3MF, 5 objects |
| Single-stage kit, 1 material | HTTP 200 | 0.72 s | 340,078-byte ZIP with one 456,378-byte 3MF |

Measured Chromium 156 CDP run on a fresh static port (`19102`, no API proxy)
using a static harness that imports the same `localBackendClient` and worker:

- calibration, puzzle generate and swatch each returned HTTP 200 and real
  3MF bytes; the puzzle call took 14.5 s including its preview/analysis work;
- the 3MF validator checked required OPC parts, component/build targets,
  watertightness, winding, degenerate faces and positive volume for every
  object; calibration (4 objects), puzzle (12 objects across 4 assemblies) and
  swatch (5 objects) passed;
- zero `/api`, `/health`, `/convert` or `/extractor` network requests were
  observed in the page fetch/XHR probe and CDP `Network.requestWillBeSent`.

The existing converter UI on a fresh static port (`19217`, no API proxy) also
generated and downloaded a calibration board (647,687 bytes, four objects), a
material recipe swatch (34,959 bytes, five objects) and a puzzle (235,284
bytes, seven assemblies over 14 mesh objects), all through the existing
buttons. The puzzle run enabled the existing puzzle widget, uploaded the
IndexedDB LUT as the normal `project_lut` resource and created a real
`/api/convert/preview` session (520 ms) before `/api/convert/generate-puzzle`
finished in 7.7 s. The converter page's own `本地预览` still runs the local
pipeline worker for non-puzzle output; puzzle mode routes that same action
through the bridge so the layout overlay, bridge preview and generation share
one session. The dark theme stayed active and the run made zero `/api`,
`/health`, `/convert` or `/extractor` network requests.

## Route inventory

The app imports every route. Runtime viability depends on the route's actual
dependencies, not on a feature-specific allowlist.

Proven end to end through the bridge:

- `/api/health`, `/api/session/*`, `/api/client-log`, `/api/files/*`.
- `/api/convert/preview` for a raster project LUT input, for a
  material-archive selection, and for a vector-mode SVG input backed by the
  vendored `lumina_svg_core` wheel, including the existing converter store
  state and the preview-cache publication path.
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
- `/api/calibration/generate` from the local Calibration Board tab. It returns
  the normal calibration response and a watertight 3MF through the vendored
  writer; the downloaded file is validated on a fresh static port.
- `/api/calibration/generate-single-stage-kit` from the existing Gradient
  Generator tab. It returns the normal kit ZIP, manifest and preview URLs; the
  route was verified in Pyodide but its kit geometry is not part of the
  watertight acceptance set.
- `/api/extractor/generate-material-swatch` from Recipe Query. It returns the
  normal swatch download and legend preview; the 3MF has one object per
  material and passes the watertight validator.
- `/api/lut/upload` for staging an IndexedDB-local LUT into the worker LUT
  store, followed by `/api/five-color/base-colors`, `/query`,
  `/match-color` and `/generate-swatch` from the existing Five-Color tab. The
  swatch uses the same vendored writer and passes the watertight validator.
- `/api/convert/generate-puzzle` from the existing converter page. Enabling
  puzzle mode makes the normal preview and Generate actions create a bridge
  preview session and call this route; the 3MF has one assembly per piece.
- `/api/convert/generate` from the same page with outline, transparent coating,
  relief, keychain loop, fridge-magnet cavities or cloisonné parameters. The
  existing request fields and writer path are unchanged.
- `/api/convert/generate-large-format` from the existing large-format controls.
  It returns the normal tile ZIP and `/api/files` download.
- `/api/convert/model-surface/upload` and `/api/convert/model-surface/select`
  from the existing `ModelSurfacePanel` and `Scene3D` selector, followed by
  `/api/convert/preview` and `/api/convert/generate` with the surface payload.
- `/api/projects/templates` GET/POST, `/api/projects/revisions`,
  `/api/projects/workflows/{kind}` GET/POST, `/api/projects/lut-context` and
  `/api/projects/colorchecker` from the existing project workspace. Revision
  files stay private and are consumed by the generation route for embedding;
  workflow restores rebuild sessions and their normal `/api/files` downloads.
- `/api/system/printers` and `/api/system/slicers` for the existing project
  device dialog.

The Calibration Board, Extractor, Material Library, Gradient Generator,
Gradient Extractor, Recipe Query, Five-Color, Gamut Coverage and Solver Cache
tabs are part of the local navigation. The existing calibration store/panel, extractor
store, canvas, panel, material-library panel, gradient-card panels and material
workbench panels run unchanged; the only LOCAL_ONLY changes are the
navigation/list/tab gate removals, mounting the existing puzzle widget in the
local converter dock and routing puzzle preview/generate through the bridge.
The calibration panel's Generate now writes a real board; the gradient
generator returns a real kit ZIP; the ColorChecker and gradient-card Stage A
standard-image paths complete.

The converter's existing 2D color editor is reachable from the local action bar.
It opens the same `Color2DOverlay` used by the server page and calls the same
preview store actions; no editor state or replacement logic is local. Crop and
auto-detect stay in `BasicSettings`. Material-archive previews work end to end.
A LUT source that exists only in the browser's IndexedDB LUT library is read
back as the normal `project_lut` upload by the local bridge state layer, so the
editor and puzzle previews can bind it; imported projects with a bound
`projectLutFile` continue to use that file. The bridge reports the real route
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
- `/api/lut/*` list/info/colors/merge/compare/details operations that use
  `LUTManager` and the shared merger (no native extension).
- `/api/extractor/colorchecker-reference-normalize` for a browser-parsed custom
  xlsx reference; it uses the same NumPy color conversions as the proven
  standard-image routes and only needs a route-parity check.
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

- Workshop routes: `psutil` process control plus external `uv`/subprocess
  backends; cloud/feedback routes that require external HTTP services.
- HEIC/HEIF camera input: optional `pillow-heif` package; RAW/DNG and the
  vectorizer no longer use this list.

RAW/DNG ColorChecker source registration and calibration now run through the
real `rawpy` wheel, like the standard-image path. Vectorizer routes run through
the real `neroued_vectorizer` wheel; the stroke/paint-order fallback limit is
documented in the vectorizer wheel section above.

Puzzle status:

- `/api/convert/generate-puzzle` reuses a bridge preview session and shared
  puzzle layout, then calls `worker_generate_model` per piece. The inline
  worker pool, session/file transport, per-piece 3MF writer and final
  `assemble_puzzle_3mf` package now run in Pyodide; the measured 2 x 2 run
  returned a 692,656-byte 3MF with four assemblies and passed the watertight
  validator.
- The local converter now mounts the existing puzzle settings widget because
  the browser page has no secondary converter tabs. Enabling puzzle mode makes
  the existing preview action call the real `/api/convert/preview` route and
  the existing Generate action call `/api/convert/generate-puzzle`. An
  IndexedDB LUT is uploaded as the normal `project_lut` file by a small generic
  bridge resource helper; no puzzle-specific endpoint, Python module, layout
  code or writer was added. Non-puzzle generation and batch keep the direct
  local pipeline worker; every user-facing pre-generation preview, including
  plain raster, uses the bridge preview/GLB/layer-image routes.
- A measured 2 x 2 UI run on the fresh static port produced a 235,284-byte 3MF
  with seven assemblies after transparent-boundary cleanup, with the bridge
  preview and puzzle overlay both loaded.

## Remaining local adapters

The final inventory is in [local-web-reuse-audit.md](local-web-reuse-audit.md)
A16. No feature adapter is redundant with the generic bridge at this commit.
The remaining split is intentional:

- The **generic bridge** runs the existing FastAPI routes/core for SVG/vector
  input, the geometry and auxiliary features, the extractor/material/
  calibration/gradient-card workbench, five-color routes, and project workflow
  routes.
- The **direct local pipeline** remains for plain raster generation and
  batch. It calls the same shared Python raster, catalog, cleanup, mesher and
  FatCat code through the pinned worker overrides; it is not a second algorithm
  implementation. Its one-3MF-per-file batch contract has no bridge equivalent.
  The pre-generation preview is no longer a separate direct path: the existing
  `/api/convert/preview`, `/api/convert/glb-status/{id}` and
  `/api/convert/layer-images/{id}` routes supply the 2D map, preview GLB and
  layer strip through the bridge.
- **Browser-only infrastructure** (IndexedDB, service worker, ZIP/download,
  GLB construction and worker transport) has no backend replacement.

The `local_five_color.py`/`localFiveColor.ts` path was already removed. The
remaining `local_pipeline.py`, `local_lut_bridge.py`, `local_catalog.py`,
`local_template.py`, `local_fatcat.py` and `local_mesh.py` modules are the
direct-path generation backend; the worker overrides stay until A8 upstreams
their shared hunks. Release build and deployment steps are in
[local-web-release.md](local-web-release.md).

## Verification

- `python -m pytest tests/test_local_runtime_unit.py -q`: ASGI transport with
  multipart fields/files, the real puzzle layout route plus `/api/files/{id}`,
  the real extractor rotate/WB/extract/resolve/manual-fix/confirm/install flow
  with LUT and image downloads, the material-library list plus registered
  material/stage-file downloads, a material-archive preview session driven
  through crop, auto-detect, color/region replace, history, free colors, reset,
  gradient groups, layer images, editor-project export/restore and session-file
  cleanup, the recipe/gamut/cache route shapes, the mocked native
  recipe-swatch writer failure, the ColorChecker reference/upload/detect/warp/
  calibrate/confirm/release flow with JPEG/PNG downloads, the mocked
  calibration-board writer failure without a download, the gradient-card
  Stage A upload/extract/Stage A JSON/warp PNG/save/material-library flow, and
  the mocked single-stage kit writer failure without a download.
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
- `python scripts/run_vitest.py run src/wasmLocal/__tests__ src/__tests__/*puzzle* src/__tests__/*calibration* src/__tests__/*single* src/__tests__/*five*`:
  the local bridge adapter test covers the writer routes and their blob
  downloads, the LUT staging helper, the puzzle preview-session flow and the
  five-color bridge routes. The full slice ran 292 tests across 30 files.
- `pnpm exec tsc -b`, `pnpm build:local`, and
  `node frontend/scripts/sync-wasm-local.mjs --check`. The writer wheel is part
  of `vendor/neroued`, so the wasm-local lock records its SHA-256 and the
  license notice. The now-unused `local_five_color.py` bridge was removed from
  the worker payload and lock.
- Node Pyodide harness with the kernel runtime and generated `python-app.zip`:
  `import neroued_3mf` returned v0.4.2; calibration, puzzle preview/layout/
  generate, material swatch and single-stage kit all returned HTTP 200 with
  real 3MF/ZIP bytes. The calibration, puzzle and swatch archives passed the
  watertight/winding/degenerate/build-target validator.
- Chromium 156 CDP on a fresh static port (`19217`, no API proxy, dark theme):
  the existing Calibration Board, Recipe Query, Gradient Generator and converter
  pages generated and downloaded a 647,687-byte calibration board, a
  34,959-byte material swatch, a 340,461-byte single-stage kit ZIP and a
  235,284-byte puzzle 3MF. The calibration board, material swatch and puzzle
  passed the OPC/build-target/watertight/winding/positive-volume validator; the
  single-stage kit contains the shared kit 3MF and manifest and is not part of
  the watertight acceptance set. The puzzle preview base and overlay loaded at
  600 px. Zero `/api`, `/health`, `/convert` or `/extractor` network requests
  were observed in the page fetch/XHR probe and CDP
  `Network.requestWillBeSent`.
- `python -m pytest tests/test_local_runtime_unit.py -q` also covers project
  template capture/restore, private revision creation and `revision_bytes`,
  single-stage checkpoint restore with an 8-hour download, and checkpoint
  re-capture through the transport.
- `python scripts/run_vitest.py run src/wasmLocal/__tests__ src/__tests__/*project* src/__tests__/*workspace*`
  covers the project adapter, recent-project catalog, revision store, converter
  local resources and the local backend adapter; the slice ran 293 tests across
  30 files. `local-project-workspace.test.ts` reopens the catalog and revision
  database in place to verify project and revision bytes survive a reload.
- Chromium 156 CDP on fresh static port `19321` (no API proxy, dark theme)
  created and saved two project revisions, restored the older one, saved it,
  reloaded, reopened the project and kept 4 revisions. The restored converter
  width was `88.0 mm`; zero `/api`, `/health`, `/convert` or `/extractor`
  network requests were observed.
- The same converter UI generated the five-color swatch through
  `/api/five-color/generate-swatch` after uploading the IndexedDB LUT through
  the existing `/api/lut/upload` route; the 31,978-byte 3MF passed the same
  validator. The old `local_five_color` worker op is removed.
- `python -m pytest tests/test_local_runtime_svg_unit.py
  tests/test_native_svg_adapter_unit.py -q`: the transport test uploads an SVG
  with a project LUT, receives a 480 x 384 preview PNG and confirms
  `geometry_backend == "native"` and schema 4 through the real
  `/api/convert/preview` route. The adapter test also guards the `uint64` to
  int64 offset handoff that Shapely 2.2 requires on wasm32.
- `scripts/build_lumina_svg_wasm.sh` with `EMSDK_DIR`, `PYODIDE_ROOT` and
  `PYBIND11_INCLUDE`: a clean rebuild produced the 745,489-byte wheel with
  SHA-256 `65c70b23a608a070c0ff91616141f17c4ea6b5981244bd74078818836e883cd5`
  and the two module hashes recorded above.
- `LUMINA_SVG_WASM_WHEEL=... node scripts/check_lumina_svg_wasm.cjs`: the
  real Pyodide 0.28 runtime imported the wheel, ran `analyze_svg_svg`,
  `project_regions_to_grid`, `canonicalize_grid_regions` and
  `_lumina_svg_compensation.find_holes_mm`, and reported schema 4, three input
  paints, four visible components and read-only int64 coordinates.
- Node Pyodide harness with the generated `python-app.zip` and all vendored
  wheels: `import lumina_svg_core` reported 0.3.0, `analyze_svg_svg` returned
  schema 4, three raw paints and four visible components, and the real
  `/api/convert/preview` route returned a 480 x 384 PNG in 449 ms.
- `python scripts/run_vitest.py run src/wasmLocal/__tests__` and the relevant
  frontend SVG/store suites, `pnpm exec tsc -b`, `pnpm build:local` and
  `node frontend/scripts/sync-wasm-local.mjs --check` cover the worker payload,
  adapter, lock and static bundle. The wasm-local lock records the new wheel
  hash.
- Chromium 156 CDP on fresh static port `19446` (no API proxy, dark theme):
  imported the 4-color NPZ LUT and the 3-paint SVG through the existing local
  UI, clicked `本地预览`, and displayed the 600 x 480 `生成前预览` returned by
  the bridge in 5.1 s. The page-level fetch/XHR probe and CDP
  `Network.requestWillBeSent` recorded zero `/api`, `/health`, `/convert` or
  `/extractor` network requests.
- `python -m pytest tests/test_local_runtime_unit.py -q`: the new desktop-only
  transport test blocks `/api/slicer/*`, `/api/workshop/v1/*`,
  `/api/system/machine-registry/bed-model` and `/api/system/3mf-templates`
  with the stable `desktop_only` response, while `/api/health` and
  `/api/system/slicers` still return 200. The full file ran 13 tests.
- `python scripts/run_vitest.py run src/wasmLocal/__tests__ src/__tests__/*slicer* src/__tests__/*workshop*`:
  30 files and 293 tests passed. The new
  `local-desktop-boundary*.test.tsx` tests add 2 files and 4 tests for the
  local calibration action, hidden desktop settings, local navigation and
  native-bed suppression. The desktop calibration and interface-scale suites
  also pass in the hybrid test mode (`VITE_LOCAL_ONLY=0`).
- Chromium 156 CDP on fresh static port `19461` (built local bundle, no API
  proxy, Chinese UI): the local navigation listed the 13 browser tabs and no
  Workshop or Settings entry; the Calibration Board showed its browser download
  action and no slicer selector, generated and downloaded a 647,689-byte 3MF,
  and recorded zero `/api`, `/health`, `/convert` or `/extractor` requests and
  zero foreign-network requests. Blob URLs were excluded from the network
  check.
- `bash scripts/build_vector_wasm.sh` (with `EMSDK_DIR`, `PYODIDE_ROOT`,
  `RUSTUP_TOOLCHAIN=nightly-2025-02-01`, `PYODIDE_RUNTIME`) builds the four
  vector wheels. The checked-in recipe produces the hashes in the wheel table
  above; the local run used Emscripten 4.0.9, Pyodide 0.28 CPython 3.13.2,
  nanobind 2.12.0, Cython 3.0.12 and maturin 1.10.2.
- `node scripts/check_vector_wasm.cjs`: the real Pyodide runtime imported
  `mapbox_earcut` 2.1.0, `manifold3d` 3.5.5, Shapely 2.2.0/GEOS 3.12.1 and
  `resvg_py` 0.5.0. It returned the same triangle indices as CPython, a
  192 mm³ manifold extrusion, a 40 × 40 PNG, and an oriented/constrained
  Shapely polygon with area 96.
- `python -m pytest tests/test_local_runtime_vector_wasm_unit.py
  tests/test_local_runtime_svg_unit.py tests/test_native_svg_adapter_unit.py -q`:
  the real `/api/convert/preview` route returned the vector preview and a
  registered analytic GLB, `/api/convert/generate` returned a 126 KB 3MF with
  four components, and the high-fidelity SVG preview returned a PNG through
  `resvg_py`. The native adapter tests cover the int64 ragged-offset handoff.
- Node Pyodide 0.28 harness with the generated `python-app.zip`, all wheels and
  a 48 mm 3-paint SVG: vector preview 406 ms, GLB status `ready` with a
  7,752-byte GLB, vector generation 1.18 s (126,076-byte 3MF), and
  high-fidelity SVG preview 1.62 s. The same run loaded the complete
  33-package backend set in 16.6 s.
- `python scripts/run_vitest.py run src/wasmLocal/__tests__`: 29 files and 276
  tests passed, covering bridge material/LUT resource staging, the generic
  bridge, the local pipeline and the export-only material manifest.
- `python scripts/run_vitest.py run src/__tests__/Scene3D.test.tsx
  src/__tests__/action-bar-local-layout.test.tsx
  src/__tests__/basic-settings-local-layout.test.tsx
  src/__tests__/app-local-layout.test.tsx
  src/__tests__/local-desktop-boundary.test.tsx
  src/__tests__/local-desktop-boundary-bed.test.tsx`: 79 tests passed, covering
  the shared `Scene3D` browser-local mode and model framing, the shared
  `ActionBar` browser download path, the upstream `BasicSettings` cards, and
  local tab filtering.
- `python -m pytest tests/test_local_runtime_unit.py
  tests/test_local_runtime_geometry_bridge_unit.py -q`: 17 passed. The
  material-archive preview session polls `/api/convert/glb-status/{id}` to
  `ready` and fetches the GLB; the plain-raster LUT test returns five bridge
  layer images plus a ready GLB through the real local app.
- `python -m pytest tests/test_project_dependencies_unit.py -q`: 19 passed,
  including the early empty-bundle-manifest fallback through
  `stage_project_resources`.
- `pnpm exec tsc -b`, `pnpm build:local` and
  `node frontend/scripts/sync-wasm-local.mjs --check`: pass. The wasm-local
  lock records the reviewed `material_package.py` compatibility change.
- Chromium 156 CDP on fresh static port `19472` (headed, no API proxy):
  uploaded a 4-color raster and selected four PLA materials; the
  pre-generation `生成前预览` showed a ready bridge GLB in the existing
  `Scene3D` canvas (1388 x 1020), 3D mode selected by default, and five layer
  thumbnails. Switching to dark theme kept the same ready 3D state. Repeating
  with an imported IndexedDB JSON LUT produced the same ready 3D state.
  `Network.requestWillBeSent` recorded zero `/api`, `/health`, `/convert` or
  `/extractor` requests.
- `bash scripts/build_rawpy_wasm.sh` and
  `bash scripts/build_neroued_vectorizer_wasm.sh` with `EMSDK_DIR`,
  `PYODIDE_ROOT` and `PYODIDE_RUNTIME` build the two wheels listed above.
  `scripts/build_neroued_vectorizer_wasm.sh` also builds OpenCV 4.9.0, potrace
  1.16 and zlib 1.3.1.
- The real Pyodide 0.28 runtime imported both wheels. `rawpy` decoded the
  Kodak DC50 fixture to the same BGR and strict-preview hashes as the host
  (`d45dd4…` and `786382…`); `neroued_vectorizer` returned the same 83,908-byte
  SVG as the host (`eb962b…`). `node scripts/check_raw_vectorizer_wasm.cjs`
  repeats the wasm-side import, decode and SVG hash checks against the built
  runtime.
- `python -m pytest tests/test_raw_vectorizer_dependencies_unit.py -q`:
  5 passed. It covers host/wasm parity hashes, `/api/system/image-preview`
  uploading a real RAW fixture, and `/api/vectorize` returning a real SVG
  through the worker.
- Node Pyodide 0.28 route harness with the generated `python-app.zip` and all
  wheels: an iPhone 6s Plus DNG (4032 x 3024) decoded to a 16,426,395-byte PNG
  in 8.35 s; its preview returned a 480 x 480 PNG in 5.14 s and a
  10,493,758-byte 3MF in 49.57 s. `/api/vectorize` returned 17 shapes and 4
  colors in 303 ms; its stroke-free SVG produced a 480 x 480 native preview in
  507 ms and a 190,077-byte 3MF in 1.29 s.
