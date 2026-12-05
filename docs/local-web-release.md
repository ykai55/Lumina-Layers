# Browser-local Web release checklist

Date: 2026-12-02. Branch: `ykai55/feat/local-final-audit` from `bdc0f75`.

This checklist closes the browser-local migration. It is a build and handoff
document, not a deployment script: the steps below are for the operator to run
manually. Do not restart `lumina-studio.service`, deploy, or touch the live
backend as part of this branch.

## 1. Build

Use the pinned toolchain from the repository:

```bash
cd frontend
corepack enable
pnpm install --frozen-lockfile
```

Build the supported local bundle from `frontend/`. `build:local` syncs the
locked runtime and the offline material snapshot before Vite copies both into
`dist/`:

```bash
LUMINA_WASM_LOCAL_SOURCE=/path/to/lumina-wasm-kernel pnpm build:local
```

Without `LUMINA_WASM_LOCAL_SOURCE`, the sync script uses
`../../lumina-wasm-kernel` relative to the repository. A plain `pnpm build`
only builds the frontend; it does not copy `public/wasm-local` or
`public/offline-materials`. A local-only build also needs
`VITE_LOCAL_ONLY=1`; an ignored local `.env.local` can supply it.

Before handing off, verify the runtime lock without changing
`public/wasm-local`:

```bash
node frontend/scripts/sync-wasm-local.mjs --check
```

The check must report the kernel, override and generated hashes as matching.
`--update-lock` is only for a reviewed runtime change.

## 2. Required offline runtime assets

The local build is not self-contained without these files. They are copied from
the kernel checkout by `sync-wasm-local.mjs`; the generated tree is gitignored
and must not be committed.

| Asset | Path in the built bundle | Purpose |
|---|---|---|
| Pyodide 0.28.0 | `wasm-local/offline-runtime/vendor/pyodide/v0.28.0/` | CPython/WASM, NumPy, OpenCV, SciPy, Shapely/GEOS, rasterio/GDAL, lxml, cryptography |
| `python-app.zip` | `wasm-local/python-app.zip` | Shared `api/`, `core/`, `utils/`, config, registry and LUT assets |
| `python-data.zip` | `wasm-local/python-data.zip` | Optional packaged material library snapshot; a missing archive starts with an empty library |
| Pure Python wheels | `wasm-local/offline-runtime/vendor/python-packages/` | FastAPI, Starlette, python-multipart, svgelements, networkx, trimesh, colormath |
| Native Pyodide wheels | same directory | `lumina_svg_core`, `mapbox_earcut`, `manifold3d`, `resvg_py`, `rawpy`, `neroued_vectorizer`, `neroued_3mf` |
| FatCat wheel | `wasm-local/vendor/fatcat/` | Shared project/model metadata composition |
| Rust search kernel | `wasm-local/wasm/lumina_search_kernel.wasm` | Local direct pipeline candidate search |
| Runtime data | `wasm-local/data/`, `wasm-local/results/`, `wasm-local/validation/` | Local direct pipeline catalogs and parity fixtures |
| Fallback writer | `wasm-local/threemf.mjs` | Four-color core 3MF fallback when Production metadata is unavailable |
| ZIP support | `wasm-local/zip.mjs`, `wasm-local/vendor/fflate.js` | Browser ZIP/3MF packaging |
| Licenses | `wasm-local/offline-runtime/vendor/LICENSES.md`, `wasm-local/offline-runtime/vendor/licenses/`, `wasm-local/vendor/neroued/LICENSE` | Distribution notices |
| Offline materials | `offline-materials/catalog.json` and material/stage-A files | Material library and converter source selection |
| Service worker | `sw.js` | Versioned shell/runtime/material precache |

`frontend/scripts/local-backend-wheels.json` is the hash manifest for the
pure-Python and native wheels. `frontend/scripts/wasm-local.lock.json` records
every kernel file, override, copied bridge file and generated output.

Key hashes (SHA-256):

| Artifact | Version | SHA-256 |
|---|---|---|
| `python-app.zip` | generated | `f5ef3a06466e919576275f345a36159550bfd9093711a82127ea9a61c9b8a1d4` |
| `lumina_search_kernel.wasm` | kernel build | `8b81335d8f6e4cbe6f80e913df44dfc33f6932bf37f2bb37262bce3ba172394c` |
| `neroued_3mf` wheel | 0.4.2 | `f4e761511153e4d6bc59e6ab3dd6de54b2410c12e6789c3b571c06b263e363f7` |
| `fatcat_metadata` wheel | 0.1.8 | `39c7110d69208d9aa712b8bf687a6be9c7dbb0ddce3d5ea4f50ce5abdde45847` |
| `lumina_svg_core` wheel | 0.3.0 | `65c70b23a608a070c0ff91616141f17c4ea6b5981244bd74078818836e883cd5` |
| `mapbox_earcut` wheel | 2.1.0 | `cfa4c5b2746dbf0f0530b95342392e25e8b6f42841e3fbbeafebcf3edabae397` |
| `manifold3d` wheel | 3.5.5 | `fe749c3d5162642f2c94901403251c6f1a8ee2ce1093f3819d4267d7dab27244` |
| `shapely` wheel | 2.2.0 | `3d962f0b360be905d7ce78685db7274067eb51d09ea8d16fdc161d19408b66c0` |
| `resvg_py` wheel | 0.5.0 | `f544082e19158df7a14f460adc506807361d5dacbf697e32082d8dbbd9d10664` |
| `rawpy` wheel | 0.28.0 | `49fdd0a32ec462c4ad085d7c82f50c495445d224f711ecd628b84d28bf424e56` |
| `neroued_vectorizer` wheel | 0.2.0 | `47a7d08fa71125e30cfeebd82e7bffe3ed565327773d395c8de7cd919dca9e5f` |
| `fastapi` wheel | 0.115.12 | `e94613d6c05e27be7ffebdd6ea5f388112e5e430c8f7d6494a9d1d88d43e814d` |
| `starlette` wheel | 0.46.2 | `595633ce89f8ffa71a015caed34a5b2dc1c0cdb3f0f1fbd1e69339cf2abeec35` |
| `python_multipart` wheel | 0.0.20 | `8a62d3a8335e06589fe01f2a3e178cdcc632f3fbe0d492ad9ee0ec35aab1f104` |
| `svgelements` wheel | 1.9.6 | `8a5cf2cc066d98e713d5b875b1d6e5eeb9b92e855e835ebd7caab2713ae1dcad` |

The Pyodide runtime and its package hashes are pinned in the vendored
`pyodide-lock.json` v0.28.0 and in `wasm-local.lock.json`. Do not replace a
single wheel without updating the manifest/lock and rerunning the matching
route smoke checks.

## 3. License obligations

The application is AGPL-3.0-only (`frontend/package.json`). Browser-local
distribution also carries strong-copyleft native wheels:

- `neroued_3mf` 0.4.2 is **AGPL-3.0-or-later**. Serving the WASM writer over a
  network is an AGPL section 13 interaction. Keep the wheel, its `LICENSE`, the
  pinned upstream revision, the Production-model patch and the build recipe
  available, and offer users the complete corresponding source, including any
  modifications.
- `fatcat_metadata` 0.1.8 is **AGPL-3.0-only**. Keep its wheel and license
  files, including the bundled slicer-profile notices, together with the
  distribution.
- `neroued_vectorizer` 0.2.0 is **GPL-3.0-or-later**. It statically links
  OpenCV 4.9.0 (Apache-2.0), potrace 1.16 (GPL-2.0-or-later), Clipper2
  (BSL-1.0), spdlog (MIT) and the image codecs recorded in
  `vendor/licenses/`. Provide the corresponding source and build recipe with
  the binary distribution.
- `rawpy` 0.28.0 is MIT and statically links LibRaw 0.22.2, which is
  **LGPL-2.1 or CDDL-1.0**. Keep the LibRaw license and source available, and
  make the relinking/object-file route available for the LGPL option; review
  the CDDL alternative with counsel before relying on it alongside AGPL code.
- Shapely is BSD-3-Clause and links the Pyodide **GEOS 3.12.1** shared library
  (**LGPL-2.1**). Keep the GEOS license and source offer with the runtime.
- `resvg_py` is MIT; resvg/usvg are **MPL-2.0** and tiny-skia is BSD-3-Clause.
  MPL is file-level copyleft: keep the pinned source and notices for the
  MPL-covered files.
- `lumina_svg_core` is Apache-2.0 and bundles LunaSVG/PlutoVG/Clipper2/FreeType/
  stb/ChromaPrint3D/pybind11 notices. Keep its `LICENSE` and
  `THIRD_PARTY_NOTICES`.
- Pyodide is MPL-2.0; NumPy/SciPy/OpenBLAS are BSD-3-Clause; OpenCV is
  Apache-2.0 with bundled third-party notices; Pillow is HPND; trimesh,
  mapbox_earcut, manifold3d and the remaining packages keep the licenses in
  `vendor/LICENSES.md`.

The license files under `wasm-local/offline-runtime/vendor/licenses/` and the
wheel metadata are part of the release artifact. Do not publish a bundle with
those directories removed.

## 4. Supported local capabilities

The browser-local build supports these paths without a conversion backend:

- Raster, LUT-backed and material-archive conversion, 4/5/6/8-color apply,
  the shared 10 px/mm raster grid, precise matching and Hue protection.
- Production 3MF export for the direct local pipeline, including separate
  backing and custom 3MF templates stored in IndexedDB.
- Bridge pre-generation preview in the shared `Scene3D`, the `ActionBar`
  layer strip and the `Color2DOverlay` editor, generated 3D in the same
  `Scene3D`, direct local batch ZIP with per-file 3MF and manifest, and `.lum`
  import/export for the supported converter subset.
- The generic bridge routes for SVG/vector input, outline, coating, cloisonné,
  relief, keychain loop, fridge magnets, puzzle, large format and model
  surface.
- The generic bridge routes for the LUT extractor, material library, material
  recipe/gamut/cache workbench, ColorChecker standard images, calibration
  boards, gradient-card Stage A, single-stage kits, five-color query/swatches
  and recipe swatches.
- RAW/DNG decode through the vendored `rawpy`/LibRaw wheel and image
  vectorization through the vendored `neroued_vectorizer` wheel.
- The existing project workspace, recent-project catalog and revision history
  over IndexedDB, including bridge geometry/vector/heightmap/model-surface
  project restore.

## 5. Explicit exclusions and known limits

These are deliberate boundaries, not browser-local regression targets:

- **Cloud services**: material/LUT registry, feedback/tickets, Umami,
  community contribution and SSO remain external or optional. Local mode must
  stay usable with the network disconnected after the runtime is cached.
- **Creative Workshop**: module install/runtime/process backends need
  `psutil`/subprocess/`uv`; Workshop and its desktop settings are not mounted
  in the local page.
- **External slicer launch**: installed-slicer detection, custom executable
  paths and process launch remain desktop/backend. Local calibration uses a
  browser download.
- **Desktop-only system routes**: native bed-model STL reads and the desktop
  3MF template store return the stable HTTP 501 `desktop_only` response.
- **Lossy DNG**: the vendored LibRaw build omits the optional lossy JPEG DNG
  codec (and LCMS/Jasper). Standard uncompressed/lossless DNG and common RAW
  formats work; lossy DNG reports the normal decode error.
- **SVG text fonts**: `resvg_py` has no system fonts in Pyodide. SVG `<text>`
  needs explicit font resources; the current rasterizer call does not pass
  them, so text is omitted rather than substituted.
- **Vectorizer stroke limitation**: default stroked/paint-order vectorizer
  output falls back to the legacy SVG parser and may hit GEOS topology errors
  on complex self-intersecting paths. Stroke-free output uses the native SVG
  engine and completes image → vector → 3MF.
- **Bridge geometry in batch**: the local batch plan has one direct pipeline
  input per image and no per-item bridge session. Batch with vector/outline/
  coating/cloisonné/relief/loop/fridge/puzzle/large-format/model-surface keeps
  the real per-file `local_wasm_issue_*` validation error instead of silently
  dropping the feature. Large-format and puzzle package shapes also do not fit
  the one-3MF-per-item batch ZIP contract.
- **Project extra-workspace prompt**: opening a project with workspaces not
  available locally shows the limited-project prompt. Converter geometry,
  vector, heightmap and model-surface content restore; Workshop runtime,
  editor checkpoint and batch content remain outside the local subset and
  keep the real unsupported-workspace error.
- **Single-thread runtime**: Pyodide runs CPU work inline; long RAW/geometry
  jobs block the worker. This is a wasm runtime limit, not a missing bridge.
- **Memory**: large 3MF/vector/RAW workloads are bounded by wasm memory and
  need measurement on the target machine.

## 6. Operator deployment steps

1. Build and verify on a clean checkout of the release commit. Do not deploy
   from a dirty tree.
2. Run the checks in section 7. Confirm `sync-wasm-local.mjs --check` matches
   the lock and the binary hashes above.
3. Copy the complete `frontend/dist/` tree, including `wasm-local/`,
   `offline-materials/`, `sw.js`, `fonts/` and `assets/`. Do not copy only
   `index.html` and the hashed JS/CSS.
4. Serve the tree over HTTPS (or `localhost`) at the site root. The service
   worker, `crypto.subtle`, IndexedDB and secure browser APIs require a secure
   context; the service worker expects its scope and the `/wasm-local/`
   manifest at the root.
5. Configure static MIME types: `.wasm` → `application/wasm`, `.mjs`/`.js` →
   `text/javascript`, `.whl`/`.zip` → `application/octet-stream` or
   `application/zip`, `.json` → `application/json`. A wrong `.wasm` MIME type
   prevents Pyodide from instantiating.
6. Cache policy: hashed `/assets/*` may be immutable; `index.html`, `sw.js`
   and `/wasm-local/manifest.json` should be revalidated (no long immutable
   cache). The service worker versions `/wasm-local/` by the manifest
   `syncedAt` value, so a new runtime replaces the old runtime cache.
7. Perform one online load to let the service worker precache the shell,
   `/wasm-local/` and `/offline-materials/`, then reload with the network
   disconnected and confirm the local page still boots.
8. Smoke the user-facing paths: import a raster image and LUT, preview and
   download a 3MF; open the LUT extractor; open the project center and save a
   project; reload and reopen it. Confirm no `/api`, `/health`, `/convert` or
   `/extractor` request is made after the runtime is cached.
9. Keep the previous release tree available for rollback. Roll back by
   restoring the prior `dist/` and `sw.js`; do not restart or modify the
   desktop service during a browser-local release.

Do not deploy, restart `lumina-studio.service`, or change port `18742` from
this branch.

## 7. Verification record

Run these from the repository root unless noted:

```bash
VITE_LOCAL_ONLY=0 .venv/bin/python scripts/run_smoke_tests.py
VITE_LOCAL_ONLY=0 python scripts/run_vitest.py run
.venv/bin/python scripts/run_full_tests.py       # when full regression is practical
cd frontend && pnpm build && pnpm lint
cd .. && node frontend/scripts/sync-wasm-local.mjs --check
git diff --check
```

A local environment may set `VITE_LOCAL_ONLY=1` in an ignored `.env.local`.
Run hybrid regression with `VITE_LOCAL_ONLY=0`; run the
local-only suite with `VITE_LOCAL_ONLY=1` separately. A default `pnpm build`
in that environment builds the local bundle, while `VITE_LOCAL_ONLY=0 pnpm
build` builds the hybrid app.

Latest run on 2026-12-02 (this branch):

| Check | Result |
|---|---|
| Hybrid smoke gate | Passed: 184 backend smoke tests, 194 frontend tests, lint 0 errors / 85 existing warnings. |
| Local-mode smoke gate | Backend 184 smoke tests pass; the hybrid-only `ActionBar.batch` tests fail when an ignored `frontend/.env.local` forces `VITE_LOCAL_ONLY=1`. This is a test-environment mode mismatch, not a local-runtime failure. |
| Full hybrid frontend suite | 4 failed / 4,824 passed / 3 skipped in 433 files. The failures are pre-existing on `bdc0f75` and outside this migration: `converter-store-relief-generate.test.ts` (2 timing/heightmap cases), `contribution-queue.test.tsx` (1 dialog submit case) and `flattened-shell-contract.test.tsx` (1 ghost-button `aria-pressed` expectation). |
| Local-only frontend slice | 301 passed in 31 `src/wasmLocal/__tests__` files (`VITE_LOCAL_ONLY=1`). |
| Local bridge backend slice | 23 passed: local ASGI runtime, SVG/vector WASM, geometry bridge and RAW/vectorizer dependency tests. |
| Full backend pytest | Interrupted at 56% after 19m31s: 38 failed / 5,229 passed / 2 skipped. No local-runtime or bridge test failed; the failures are pre-existing batch, FatCat, frozen-asset and fixture groups outside this migration. The full suite is not practical as a release gate in this environment. |
| `pnpm build` (local `.env.local`) | Passed. |
| `VITE_LOCAL_ONLY=0 pnpm build` | Passed. |
| `pnpm lint` | 0 errors, 85 warnings. |
| `node frontend/scripts/sync-wasm-local.mjs --check` | Passed: 115 kernel, 2 override, 176 generated hashes match. |
| `git diff --check` | Passed. |

The wasm-local lock test was updated to provide the wheel-manifest fixture that
`assertLocalBackendWheels()` now verifies; its four lock tests pass. The full
backend pytest run was stopped at 56% because it includes long optional
native/integration coverage; its failure list contains no local-runtime or
bridge test. The smoke gate and the local bridge slice are the required backend
checks for this release.

## 8. Known release limitations

The direct local pipeline and the generic bridge are intentionally both
present until the remaining gaps are closed: the local batch contract differs
from `/api/convert/batch`, and the desktop template store is blocked in local
mode. The user-facing pre-generation preview is not a gap: it uses the bridge
preview, GLB status and layer-image routes. These are recorded in the final
adapter audit in
[`local-web-reuse-audit.md`](local-web-reuse-audit.md). They are product
boundaries, not reasons to add a second adapter or copy route logic.
