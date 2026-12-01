# Lumina Studio Frontend

React, TypeScript, Zustand, and Three.js UI. The default hybrid build can use the
Python API; the `LOCAL_ONLY` build is a self-contained browser studio. Run the
backend from the repository root with `python api_server.py` or start both
services with `python start_all.py` only for hybrid mode.

From this directory:

```sh
corepack enable
pnpm install
pnpm dev
pnpm build
pnpm lint
```

Use the pnpm version pinned in `package.json`. Vite serves development at `http://localhost:4174` and proxies API requests to port `8000`.

Run tests from the repository root through the process-cleanup wrapper:

```sh
python scripts/run_vitest.py run
```

## Pure browser mode (LOCAL_ONLY)

Set `VITE_LOCAL_ONLY=1` in `frontend/.env.local` for a serverless build. `App.tsx`
then keeps the original converter page (`AppContent`) but skips `AppReadiness`
and its `/health` check. The existing project toolbar and project center are
mounted with their normal save/open/recent/revision controls, backed by
IndexedDB. The primary tabs, scene, batch flow and backend-only panels are not
mounted; the upload/settings panel, action bar, LUT extractor, material library,
gradient-card generator/extractor and material recipe/gamut/cache workbench stay
reachable, and the action bar's generate action opens the local export dialog.
The page makes no `/health`,
`/api`, `/convert` or `/extractor` network requests; it loads the shell and
`/wasm-local/*`, and the service worker may prefetch `/offline-materials/*` for
its offline cache.

Build inputs are not committed:

```sh
pnpm sync:wasm-local          # Pyodide/FatCat/neroued -> public/wasm-local
pnpm sync:offline-materials   # 82 archives -> public/offline-materials + python-data.zip
VITE_LOCAL_ONLY=1 pnpm build
```

`public/offline-materials/` is about 3.1 MiB (material.json +
stage_A_parameters.json per archive). `public/wasm-local/` is about 66 MiB
including Pyodide and the runtime. Both are gitignored. The extractor,
material library, material recipe/gamut/cache workbench, gradient-card
generator/extractor and converter 2D color editor call the existing FastAPI
routes through the generic bridge;
`python-data.zip` seeds the backend material directory so the real
`/api/extractor/gradient-card-materials` route lists the packaged profiles.
Material-library writes are session-scoped and reset on reload. Calibration
boards, recipe swatches, five-color swatches, single-stage kits, puzzle pieces
and converter previews call the existing routes through the bridge; the
vendored `neroued_3mf` writer produces the normal 3MF/ZIP downloads. The
gradient-card extractor runs Stage A extraction, warp previews and archive save
through the real routes; the saved archive appears in the same material
library.

The local converter supports a single raster image or the existing multi-image
batch list, four, six, or eight offline materials, one backing, 4-Color RYBW /
six-color / 8-Color Max palette metadata for those counts, 8–255 quantized
colours (48 by default), 0.08 mm colour layers, 1.2 mm backing, standard
0.4 mm/px or high-fidelity 0.2 mm/px, and a bundled BambuStudio device set.
Isolated pixel cleanup uses the existing
control in the local pipeline: target labels are resolved to their recipe
stacks, strict 8-neighbour stack outliers are replaced by the neighbour mode
in both the preview and mesh label grids before geometry is built, and toggling
it drops a retained result.
Four materials keep the validated 5–10 layer range; six materials support 5–7
layers and eight materials support 5–6 layers. Six materials at eight or more
layers and eight materials at seven or more layers are rejected with a layer-cap
message because those exact catalogs exceed the current per-layer candidate
budget. Every local palette pins the first layer to
0.08 mm so a material that appears only in the bottom colour layer is not
merged into the layer above by BambuStudio. The picker accepts up to eight
materials; generation is enabled for four, six, or eight, while five or seven
materials stay rejected.
On mount it normalizes persisted hybrid settings to this subset. It generates a
Production 3MF entirely in the browser. Puzzle mode switches the existing
preview and Generate actions to the generic bridge session so the shared
`core/puzzle.py` and per-piece writer run; unsupported direct-local modes
(dynamic layers, relief, outline, cloisonné, coating, loop, magnets, large
format and model surface) are not exposed.

With two or more images selected, the existing batch file list stays active and
the local action bar gains **Generate batch ZIP**. It snapshots the current
materials and settings, runs each image sequentially on the same Pyodide/Rust
worker pair, and reports per-file status. The ZIP contains one Production 3MF
per successful image plus `manifest.json`, which records the source name, output
entry, Production/core state, byte count, SHA-256, shared settings, warnings,
validation issues and any failure. A failed or unsupported image does not stop
the rest of the queue. A separate-backing image contributes its own nested
`...-separate-backing-production.zip` entry instead of flattening
`plate_1_model.3mf` and `plate_2_backing.3mf`, so two images cannot overwrite
each other's plate files. Filenames are made filesystem-safe and de-duplicated
before the ZIP is written.

Batch cancellation stops the active file and does not write a batch ZIP; the
rows already completed keep their status for inspection. The batch keeps only
each finished 3MF's bytes and metadata, and drops its preview/layer maps as it
moves to the next image. The single-image dialog is unchanged and still uses
the same worker caches when it follows a batch run.

The upload/drop zone also accepts a `.lum` project in this build. The project
ZIP (`manifest.json`, converter document, primary image and `materials.zip`) is
parsed in the page with fflate; the primary image, embedded material archive,
selected material directories, dimensions, colour layers, layer height,
isolated-pixel cleanup and BambuStudio printer/nozzle/plate are mapped into the
existing converter state.
Generation uses the embedded archive, so imported material directories do not
need to exist in the packaged material library. Projects outside the local
subset
(dynamic layers, quantize counts outside 8–255, non-0.08 mm layers, non-1.2 mm
backing, double-sided or separate backing, non-Bambu devices, unsupported
features or a missing material file) are rejected with a field list and leave
the current project unchanged.

The same upload area exports the current state as a `.lum` project. The writer
emits `manifest.json`, `project.json`, `documents/converter.main.json`, the
current primary image, the original image when it is still available,
`materials.zip` and a best-effort thumbnail. An imported project's embedded
material archive is reused; otherwise the ZIP is built from the same offline
catalog the material picker uses. Resources are content-addressed with SHA-256,
so export needs Web Crypto (HTTPS or localhost) and fails with a clear message
on an insecure origin. Export rejects the same unsupported states as import,
plus a missing image or material palette, instead of writing a partial project.
It runs entirely in the page and makes no backend request. The existing
project toolbar opens the same project center; saved `.lum` bytes and revision
snapshots live in IndexedDB, the recent list and revision history survive a
reload, and restoring a revision uses the shared project adapters. Projects with
native model-surface, vector, RAW, vectorizer or Workshop content stay outside
the local subset and report the real unsupported workspace.

The action bar also carries a compact **Local LUTs** button and dialog. It is a
browser-only LUT library: import, list, delete and apply 4-, 6- and 8-color
LUTs, with no backend request. Imported files and their derived metadata live in
IndexedDB (`lumina-local-luts-v1`); the original file bytes feed the local
generation path and `.lum` project export. The dialog shows the name, color
mode, material channel count, color-entry count, format, byte size, import time,
and the JSON/NPZ palette or sampled RGB swatches.

The local parser accepts keyed and flat JSON LUTs, NPY RGB arrays, and NPZ
archives with `rgb.npy`, optional `metadata_json` and optional `stacks.npy`.
Legacy NPY tables rebuild their Top2Bottom recipes in TypeScript: 4-color LUTs
use the backend's 4^5 index stacks and channel remap, while 6/8-color LUTs use
bundled copies of the backend Smart 1296/2738 stack assets. NPZ and keyed JSON
LUTs must carry explicit recipes. Numeric NPY dtypes and C-order arrays are
supported; Fortran-order, object/structured dtypes, `.msgpack`, corrupt files,
empty files, inputs over 64 MiB, missing recipes, wrong row/layer counts, Air
members and unsupported five-color extended tables fail with a typed error.
NPY/NPZ parsing runs in TypeScript and does not start Pyodide. A selected LUT
can be used for local preview and generation, and the same source survives a
`.lum` export/import round trip; five-color queries remain open P1-9 work.

The action bar also has a **Local preview** action beside Generate. It runs the
same pipeline worker (image, material and catalog), stops before the mesh
worker and 3MF writer, and reports progress, cancellation and errors in the
center panel. When ready, the panel shows the full-resolution top-layer
material map and the same `1/N` layer strip as a generated result, without a
download or a retained result. Changing the plan cancels an active preview and
drops a finished one. A later Generate reuses the pipeline worker's image,
material and catalog caches when the plan is unchanged. Preview supports the
same four-, six- and eight-material palettes and the current quantize, colour
layer and isolated-cleanup settings.

The generated 3MF is available for download and is also previewed in the main
center panel. The panel keeps the 2D top-layer material map as the default and
adds a **3D model** toggle. After generation it also shows a compact layer strip
with one labeled thumbnail per colour layer (`1/5` through `5/5`, bottom to
top). Selecting a thumbnail switches the large 2D map to that layer and returns
from the 3D view when needed; every new result starts again on the top layer.
The per-layer maps are built from the pipeline's existing mesh labels, recipes
and material palette, without a second pipeline run. They are downsampled to at
most 300 px on the long edge, while the full-resolution top-layer map remains
the default 2D image. A plan change drops both the retained result and the
preview with their strips.

The 3D view parses the same in-memory
`result.bytes` with fflate, reads part extruders from
`Metadata/model_settings.config` and filament colours from
`Metadata/project_settings.config`, and renders one Three.js mesh per material.
The local mesher puts the colour face on the build plate, so the viewer mirrors
Z and reverses the index winding to show the colour face from above, matching
the 2D preview. Drag rotates, the wheel zooms, and **Reset view** restores the
initial isometric view. No backend GLB, API call or second mesh copy is
involved.
The archive is filtered before unzip so plate thumbnails and other large
package entries are never inflated. Parsing runs on the main thread, and the
renderer, geometries and materials are disposed when the result changes or the
panel unmounts. If WebGL is unavailable, the 3D tab shows the 2D layer preview
with an explicit message instead of a blank canvas. Remaining limitations:
no print bed, grid or textures; the parser expects the flat BambuStudio-style
part layout and attribute order emitted by the local writer; and the
pre-generation preview is a material/label map that stops before geometry, so it
shows colors and layers but not a sliced model.

An eight-filament project exceeds a single four-slot AMS: A1 mini needs manual
spool changes mid-print, while H2D/X1/P1 reach eight colours with two AMS units.
Generation and CLI slicing are still validated; the physical slot count is a
printer limitation, not a file-format one.

The action bar carries a compact BambuStudio device panel with printer, nozzle
and build-plate pickers. It reads a static subset of
`machine_registry/registry.json` bundled under `src/wasmLocal/bambuDevices.ts`
and never calls `/api/system`. Changing the device updates the persisted
settings and the generated 3MF `machine_uid`, `nozzle_uid` and
`build_plate_uid`; unsupported nozzle/plate combinations fall back to a
supported value for the new printer. The hybrid Settings tab itself is still not
mounted in this build.

The bundled set includes A1 mini, A1, A2L, P1P, P1S, P2S, X1, X1 Carbon, X1E,
X2D, H2D, H2D Pro, H2S, H2C and H3C with their BambuStudio nozzle sizes and
supported plates. A1 mini has one four-slot AMS; six- and eight-color jobs need
another AMS or manual spool changes even though the generated file is valid.

The service worker `/sw.js` makes the build offline-capable after one
successful online load. Its cache strategy:

- **App shell**: navigations are network-first with a cached fallback, so the
  next online load picks up a new deploy instead of being pinned to an old
  shell. On install it caches `index.html`, the entry JS/CSS it references, and
  the fonts those files use. Hashed `/assets/*` files are cache-first because a
  content hash makes them immutable; `/fonts/*` is stale-while-revalidate.
- **Offline materials**: install precaches `catalog.json` plus every
  `material.json` / `stage_A_parameters.json` URL it lists. Requests are
  network-first with a cached fallback, so updated archives are picked up
  online and the last snapshot keeps working offline.
- **Local runtime**: `/wasm-local/manifest.json` stays network-first with a
  cached fallback, and its `syncedAt` value keys the runtime cache. The
  generated manifest lists the runtime files, which install prefetches into
  that cache; any other runtime file is cached on demand. A new runtime
  snapshot therefore invalidates and replaces the previous runtime cache.

The worker never intercepts `/api/*`, `/health`, `/convert*`, `/extractor*`,
cross-origin requests, user images, `.lum` archives, or generated 3MF/ZIP
downloads. Service worker registration and precaching are skipped in
development (`import.meta.env.PROD`), so `pnpm dev` is unaffected.

A pure-frontend build still needs a static HTTP host for `dist`; it no longer
needs the Python conversion API. The current deployment at `18742` uses the
existing static file server for `dist`, but the page itself makes zero backend
requests. Set `VITE_LOCAL_ONLY=0` (or remove it) to build the original hybrid
app instead.

See [DESIGN.md](../DESIGN.md) for UI conventions, [AGENTS.md](../AGENTS.md) for repository guidance, and [test_operations.md](../docs/test_operations.md) for targeted and full checks.
