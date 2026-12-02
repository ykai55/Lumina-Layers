# Lumina Local Web Feature Inventory

This document is the working map for moving Lumina toward a fully local
browser build. It covers the current hybrid backend, the existing
`VITE_LOCAL_ONLY=1` path, and the work needed to make every browser-capable
feature run without a conversion backend.

It is deliberately broader than the current local page. The local page is a
narrow first slice, not the final feature set.

## Status legend

- **Local now**: already works in the `VITE_LOCAL_ONLY=1` page.
- **Local possible, not wired**: the UI or algorithm is already browser-side,
  or can run in the existing Pyodide/WASM runtime with modest work.
- **Needs port**: currently implemented in backend Python or native C++/Rust;
  it can become local only after porting, packaging or rebuilding.
- **External / cloud**: depends on an external application or remote service;
  keep it optional for offline use.

Runtime labels:

- **JS**: React/Zustand/browser APIs.
- **Pyodide**: CPython in WebAssembly worker, currently NumPy/OpenCV/Pillow.
- **Rust/WASM**: `neroued-3mf` writer and `lumina_search_kernel`.
- **C++/native**: CPython extensions or native libraries. `rawpy`, `neroued_vectorizer`, `neroued_3mf` and `lumina_svg_core` also have vendored Pyodide wasm32 wheels.
- **Python backend**: FastAPI/worker process.
- **External**: BambuStudio, OrcaSlicer, SSO, cloud HTTP services.

Important distinction: the current local path uses Pyodide + Rust/WASM + JS.
It does **not** mean every backend route is ported. `core/vector_engine.py`,
`core/model_surface/` and the vectorizer now run through the generic bridge
inside Pyodide, including the vendored `rawpy` and `neroued_vectorizer` wheels;
`core/puzzle.py` also runs through the same bridge.

## Execution status (2026-12-01)

The roadmap below is the queue; completed work is recorded here so a later
session does not infer status from the old "current state" wording.

| Item | Status |
|---|---|
| P0-1 offline shell/material cache | Done |
| P0-2 local 2D preview and layer thumbnails | Done: uploaded-image and generated-result 2D previews, bridge pre-generation 2D/GLB preview, generated-result and bridge layer strips, and the local 3D viewer |
| P0-3 local device picker | Done |
| P0-4 wire local advanced controls | Partial: isolated cleanup, quantize colors, auto color detection, backing infill, auto dynamic range, separate backing, precise matching, Hue protection and the backend 10 px/mm high-fidelity grid done; 30-layer unlock open |
| P0-5 local 3D preview | Done |
| P1-6 6/8-color correctness | Partial: 4-color 5–10, 6-color 5–7, 8-color 5–6 validated; 6x8/8x7 and larger open |
| P1-7 project import/export | Done: browser `.lum` import and export, the existing project workspace mounted in `LOCAL_ONLY`, recent-project storage, revision history with restore, and reload persistence using generic IndexedDB project/revision stores. Converter restore uses the shared adapter and bridge preview; local LUT/template assets are bound or re-imported as normal project resources. Outline, coating, cloisonné, relief, keychain loop, fridge magnets, large format, model surface, vector and puzzle settings are written through the shared converter recipe and restored through the same mapper. Heightmap and model-surface assets travel as normal project assets, and a restored model is re-uploaded/reselected through the existing model-surface routes. Workshop project content and editor/batch checkpoints remain outside the local subset; batch geometry keeps a real per-file error. |
| P1-8 batch/multi-image | Done: the existing batch list runs sequentially in the local page and writes a ZIP with one Production 3MF per success plus a per-file manifest; cancel, partial-failure reporting and nested separate-backing ZIP handling are covered |
| P1-9 LUT management + five-color | Done: browser-local LUT import/list/delete (JSON/NPY/NPZ/MSGPACK, IndexedDB) and 4/5/6/8-color LUT apply, including 5-Color Extended (2468) with six-layer air-padded recipes, run through the shared Python LUT manager, high-fidelity raster quantizer and matcher in Pyodide; Precise color matching (LUT-constrained quantization) and Hue protection use the same shared `LuminaImageProcessor` call as the backend, with the controls persisted in `.lum` and batch manifests. LUT Manager merge, LUT Compare and LUT Details run against the browser-local library through the shared `LUTMerger`/`LUTManager` in Pyodide, and merged LUTs are saved back to IndexedDB as self-describing files. The existing Five-Color Query tab stages the selected local LUT through the existing `/api/lut/upload` route and then loads base colors, queries recipe indices, matches a target hex and generates recipe swatches through the real `/api/five-color/*` routes; the vendored `neroued_3mf` writer produces the swatch package. |
| P1-10 Orca/other targets + custom templates | Partial: OrcaSlicer targets for the Bambu Lab registry subset and browser-local custom 3MF templates work through the shared FatCat adapter (A11); other OrcaSlicer machine families remain open |
| P2-11 geometry ports | Partial: the generic local backend bridge runs the real FastAPI app in Pyodide (puzzle layout preview, preview-cache editing, extractor, material library, material workbench, gradient-card Stage A and ColorChecker standard images proven); the vendored `neroued_3mf` side module writes calibration boards, puzzle pieces, material and five-color swatches and single-stage kits through the same routes. See [local-backend-bridge.md](local-backend-bridge.md). |
| P2-12 vector input | Done: SVG vector/high-fidelity preview and generation run through the existing converter routes with the vendored `lumina_svg_core`, `resvg_py`, `mapbox_earcut`, `manifold3d` and Shapely wheels. |
| P2-13 calibration/extractor | Partial: the LUT extractor (rotate, white-balance preview, standard-image extraction, manual fix, palette confirmation, install LUT) and the material library list/management routes run unchanged through the generic bridge. The Recipe Query tab previews recipes and writes real swatches; Gamut Coverage computes coverage/contributions; Solver Cache reads cache overview and fixed/dynamic status through the same bridge. The Calibration Board tab generates and downloads a real 3MF board through the vendored writer. ColorChecker standard-image upload, reference list, detect, warp, calibrate, confirm and release run through the same bridge and show the real DeltaE00/patch metrics. The Gradient Generator tab generates and downloads a real single-stage kit ZIP; the Gradient Extractor uploads the kit plus both captures, runs the real Stage A extract route, displays the shared RGB/DeltaE00/RMSE/orientation/sample-box result and warp previews, and saves the archive through the real material route into the MEMFS library. RAW needs `rawpy`; ColorChecker RAW decode uses the same native decoder. |
| P2-14 vectorizer | Done: the local Vectorizer tab calls `neroued_vectorizer` through `/api/vectorize`; its SVG opens in the converter. The default stroke/paint-order output uses the legacy SVG fallback, while stroke-free output uses the native SVG engine for 3MF generation. |
| P2-15 local editing | Partial: the existing 2D editor runs on a real `/api/convert/preview` session through the generic bridge. Crop, auto-detect colors, color and region replacement, undo/redo, free colors, reset, gradient groups, layer images and editor-project export/restore use their real routes. Material-archive, bound project-LUT and IndexedDB-only local LUT previews work; the bridge reads the IndexedDB bytes as the normal `project_lut` upload. |
| P3 cloud/workshop/external | Open |

Next queue: remaining P1-10 Orca machine families, then P2
geometry/vector/editing. P1-9 LUT management and the five-color query are
complete; five-color swatches now use the real bridge routes and writer. The
extractor standard-image, material-library, material recipe/gamut/cache,
ColorChecker, gradient-card Stage A, material-save, calibration board,
single-stage kit, puzzle, RAW/DNG, vectorizer and swatch routes are bridged.
The 30-layer and 6x8/8x7 questions remain in P1-6 as exact-vs-sampled catalog
decisions.

## Architecture reuse correction queue

The local path is meant to be a browser bridge that reuses the existing
implementation first. The first parallel implementation drifted: some browser
modules reimplemented algorithms or readers that already exist in `core/`,
`utils/` or the integration app. Do not continue P1-9 feature work until the
high-priority corrections below are resolved.

Rules for every correction and every later feature:

1. Reuse existing React components, stores and hooks before adding a local
   replacement.
2. Pure Python/NumPy algorithms run in Pyodide with the original `core`/`utils`
   modules; do not rewrite them in TypeScript unless Pyodide cannot run them.
3. Rust/C++ code stays WASM/native; do not reimplement it in JS.
4. Only browser-specific capabilities (IndexedDB, Service Worker, file/ZIP
   download, browser-only viewer chrome) may be new code.
5. A new module must name the existing code it replaces or explain why none can
   be reused; add a fixture/hash/slice check against the existing implementation.
6. After a bridge works, delete or demote the parallel implementation; do not
   leave two active code paths for the same feature.

| ID | Current local implementation | Reuse target | Priority | Status |
|---|---|---|---|---|
| A1 3D preview | Mesh-worker `viewerMeshes` become a GLB Blob URL through Three's `GLTFExporter`, then render in `Scene3D` with a local-only mode; `local3mfPreview.ts` and `LocalWasm3DViewer.tsx` are removed | Reuse `Scene3D`/the existing viewer; bridge the local mesh or GLB into it; keep only a thin browser loader if required | P0 | Done |
| A2 isolated cleanup | The pipeline worker calls `core/isolated_pixel_cleanup.py` through Pyodide; the old JS detector is deleted | Reuse the shared Python cleanup through a label-grid bridge | P0 | Done |
| A3 auto dynamic range | The pipeline worker calls `core/pipeline/processing_ops/dynamic_range_compressor.py` through Pyodide; the local JS Cineon curve is deleted and LUT targets use true L* | Reuse the shared Python compressor and true-L* targets | P0 | Done |
| A4 LUT parse/apply | LUT parsing, color-mode canonicalization, 4/5/6/8-color recipe reconstruction (including 5-Color Extended 2468 with Air members), the backend 10 px/mm raster resize, shared bilateral/median/K-Means quantization (including LUT-constrained), `count_visible_rgb` palette order (`all` colours for LUT, `mask_solid`-scoped for material archive), `MIN_PRINTABLE_ALPHA` air labels through cleanup/mesh/preview, `lut_color_matcher.match_db_colors` and the shared `HueAwareColorMatcher` all run through shared Python in Pyodide; the worker only passes the LUT handle and matching settings | Reuse `utils/lut_manager.py`, `raster_scale.py`, `raster_quantize.py`, `color_histogram.py`, the shared matcher and the existing LUT/stack assets in Pyodide; keep IndexedDB/file UI as browser glue | P1 | Done for resolution/quantize/matching/air/five-color/precision/Hue/merge/compare/details |
| A5 `.lum` parser | `lumProject.ts` reads archives through `frontend/src/project/archive.ts::parseProject` and the shared `frontend/src/project/converterPayload.ts` reader; `localProjectImport.ts` keeps only local subset checks and nested `materials.zip` extraction | Reuse the canonical project parser and converter payload adapter; do not use the less strict kernel `lum-project.js` | P1 | Done |
| A6 batch UI/results | The local batch queue maps its manifest through `localBatchResult.ts` to the shared `BatchResponse` and renders `BatchResultSummary`; only queue/progress/cancel and object URLs stay local | Reuse existing batch components/types for rows/results; keep only the browser queue/ZIP transport | P1 | Done |
| A7 browser-only infra | Service Worker, IndexedDB LUT storage, ZIP download, static device table, preview panel chrome | Keep: no equivalent backend module; document the boundary | Keep | Accepted |
| A8 worker overrides | `pipeline-worker.js`/`mesh-worker.js` are tracked copies with local patches; `wasm-local.lock.json` pins the kernel/override/generated hashes and `--check` verifies a temp copy | Audit against the kernel source; keep only patches that cannot live in shared modules | P1 | Partial: lock/check, headers and hunk audit done; upstreaming remains |
| A9 dynamic candidate catalog | The pipeline worker calls `local_catalog.build_catalog()`, which uses `core/material_candidate_universe.py` for exact-or-sampled recipes, Lab-cell selection, full-stack prediction and packed-RGB deduplication; `catalog_builder.py` is no longer copied | Reuse the shared pure candidate universe in Pyodide; keep archive/MEMFS/worker transport as browser glue | P0 | Done |

A4 parsing, recipe reconstruction, resolution, quantization, exact matching,
Precise color matching, Hue protection and the five-of-eight color-combination
query are done, and the P1-9 merge, compare and details paths use the shared
Python merger and details parser. The frontend-only A5/A6 reuse corrections
are done. A8 now has a kernel lock, a `--check` mode and a per-hunk
disposition; its remaining work is to upstream the shared blocks. The audit
also records A10–A14 in the kernel runtime copied by `sync-wasm-local`: the
shared Python layer mesher now runs in Pyodide (A10 done), the FatCat/3MF
composition (A11, done for target, request and model composition), and smaller
LUT/five-color loader and fallback-writer duplications (A12–A14). A9 is done: the dynamic candidate catalog now uses the
shared `core/material_candidate_universe.py` path, including 6×8/8×7 sampling
and the 30-layer ceiling. P1-10 is now partial: OrcaSlicer works for the Bambu
Lab registry subset and browser-local custom 3MF templates work end to end;
other OrcaSlicer machine families remain open. Details and reuse targets are in
[local-web-reuse-audit.md](local-web-reuse-audit.md).

## 1. Input and conversion core

| Feature | Current state | Local-only? | Runtime | Cloud/external dependency |
|---|---|---|---|---|
| PNG/JPEG/WebP/GIF/BMP single image | Works in the local page | Local now | JS + Pyodide | None |
| RAW (CR2/NEF/ARW and similar) | The local page uploads RAW through `/api/system/image-preview`; the vendored `rawpy`/LibRaw Pyodide wheel decodes it before the existing preview/generate routes run | Local now | Python/Pyodide + `rawpy` wheel | None |
| SVG/vector input | The local page routes SVG through the existing converter preview/generate routes; native `lumina_svg_core`, `resvg_py`, `mapbox_earcut`, `manifold3d` and Shapely run in Pyodide | Local now | Pyodide bridge + native wheels | None |
| Crop and rotate | The existing crop dialog runs through the real `/api/convert/crop` route in the local page; the response file is downloaded through the generic `/api/files` blob rewrite | Local now | JS + Pyodide bridge | None |
| Multiple images / batch | The existing batch file list runs sequentially in the local page; one Production 3MF per successful image, a `manifest.json` with per-file status/errors, and a nested ZIP for separate-backing images | Local now | JS queue + Pyodide/WASM | None |
| Width, height, aspect, pixel density | Works in the local page | Local now | JS + Pyodide | None |
| `.lum` project import | Browser parser and LOCAL_ONLY import of the primary image, embedded materials, dimensions, colour layers and Bambu device; parser lives in `frontend/src/wasmLocal` | Local now | JS + fflate | None |
| `.lum` project export/save | LOCAL_ONLY writes the supported converter subset as a content-addressed `.lum` ZIP, reusing an imported material archive or building one from the offline catalog. The existing project workspace saves through the same serializer and keeps the archive plus revision snapshots in IndexedDB; the toolbar and revision history survive a reload | Local now | JS + fflate + Web Crypto + IndexedDB | None for browser-local projects |
| Production 3MF export | Works for the local four-, six-, and eight-material paths | Local now | Rust/WASM `neroued-3mf` + Pyodide FatCat + shared Python mesher | None |
| Custom 3MF template / project embed | Browser-local template library imports, selects and applies project 3MF settings through the shared FatCat template policy; `.lum` exports embed the template settings | Local now | IndexedDB + Pyodide FatCat | None; the local `.lum` envelope is not accepted by the hybrid workspace |
| Slicer detection, open, GUI slicing | Backend/Electron and external applications | External only | BambuStudio / OrcaSlicer | External application |

## 2. Materials, LUTs and color

| Feature | Current state | Local-only? | Runtime | Cloud/external dependency |
|---|---|---|---|---|
| Offline material catalog | 82 profiles are packaged as the local backend data archive (`python-data.zip`) and the Material Library tab lists them through the real `/api/extractor/gradient-card-materials` route. Import/export/edit/delete use the same route and write to the session MEMFS tree; a reload restores the packaged snapshot | Local now | JS/Pyodide bridge + build-time snapshot | None; build-time snapshot |
| Material import/export/delete/calibration | Import/export/edit/delete run through the real `/api/extractor/gradient-card-materials*` routes on the local MEMFS data tree. Gradient-card Stage A extraction and archive save run through the real extract/save routes and appear in the same library; the single-stage kit 3MF is written by the vendored writer and packaged into the normal kit ZIP | Partial | Python/OpenCV; OPFS + Pyodide possible | None for Stage A and kit generation |
| Preview-cache color editing | The existing 2D editor opens from the local action bar and edits a real `/api/convert/preview` session through the bridge: replace color, region detect/replace, undo/redo, free colors, reset, gradient groups and layer images. Material-archive, bound project-LUT and IndexedDB-only local LUT previews work; the bridge reads the IndexedDB bytes as the normal `project_lut` upload | Partial | Python/NumPy/OpenCV + Pyodide bridge | None |
| Material cloud sync / community | Backend registry | External only | HTTP | Material registry / GitHub |
| LUT library, manager, merge, compare, details | The local page imports, lists, deletes and applies 4/5/6/8-color LUTs from IndexedDB; parsing and recipes come from `utils/lut_manager.py` in Pyodide, and only the original bytes plus UI metadata stay in IndexedDB. LUT Manager merge, LUT Compare and LUT Details use the shared `LUTMerger`/`LUTManager`/`core.lut_details` in Pyodide; merged files are saved back to IndexedDB and offered for download | Local now | JS + IndexedDB + Pyodide | None for local files; cloud sync is separate |
| LUT cloud sync | Backend registry | External only | HTTP | LUT registry / GitHub |
| Five-color query, matching and swatches | The existing tab stages the selected IndexedDB LUT through `/api/lut/upload`, then loads base colors, queries recipes and matches hex colors through the real `/api/five-color/*` routes. Swatches use `/api/five-color/generate-swatch` and the vendored `neroued_3mf` writer, so the preview and download are the normal route artifacts | Local now | Python/NumPy + Pyodide bridge | None |
| Material Stage A, color checker, extractor | LUT extraction runs the real `/api/extractor/*` routes through the generic bridge for standard images: rotate, white-balance preview, extract, resolve cell, manual fix, confirm palette and install LUT. ColorChecker standard-image upload, reference list, detect, warp preview, calibration, confirmation and release use the real `/api/system/preview-resources` and `/api/extractor/colorchecker-*` routes, and the dialog shows the shared DeltaE00/patch/luminance summary. Gradient-card Stage A extraction/save and warp previews use the real `/api/extractor/extract-gradient-card-stage-a` and `/api/extractor/save-gradient-card-material` routes; the single-stage kit generator writes the kit 3MF through the vendored writer. RAW/DNG decode uses the vendored `rawpy`/LibRaw wheel | Local now | Python/OpenCV + Pyodide bridge + `rawpy` wheel | None |
| Material recipe query, gamut and solver cache | The existing Recipe Query, Gamut Coverage and Solver Cache tabs run through the generic bridge: recipe preview, gamut coverage/contributions, cache overview and fixed/dynamic cache status call the real `/api/extractor/*` routes, with the shared NumPy/SciPy solver and cache helpers running in Pyodide. Recipe swatch generation uses `/api/extractor/generate-material-swatch` and the vendored writer, returning the normal swatch download and legend | Local now | Python/NumPy/SciPy + Pyodide bridge | None |
| 4-color RYBW/CMYW/BW | Local supports 4-color RYBW; CMYW/BW are not wired | Partial | Pyodide/JS | None |
| 5/6/8-color | 4/5/6/8-color are local; the 5-Color Extended LUT applies six-layer recipes with five slots and Air members, four materials support 5–10 layers, six 5–7 and eight 5–6, and the 0.08 mm first-layer alignment for every local palette is validated | Local now | Pyodide + tracked runtime overrides | None |
| LUT / predictive LUT / native material source | Backend | Needs port | Python | None |
| Quantize colors | Local high-fidelity palette takes 8–255 quantized colors (48 default) through the shared bilateral/median/K-Means raster quantizer; the 8192-color unlock stays visible but only the 255 cap applies locally | Local now | Pyodide | None |
| Hue protection, precise matching, auto color detection | LUT sources use the shared `HueAwareColorMatcher` and LUT-constrained K-Means through Pyodide, with the same rule that precise matching disables Hue protection; auto color detection calls the real `/api/convert/auto-detect-colors` route through the bridge | Local now | Pyodide | None |
| Auto dynamic range | Local pipeline compresses the source L* range into the catalog's reachable L* range before quantization, using the shared Cineon compressor in Pyodide; catalog and LUT targets both use true L* | Local now | Pyodide | None |

## 3. Layer structure, geometry and special processes

| Feature | Current state | Local-only? | Runtime | Cloud/external dependency |
|---|---|---|---|---|
| 5–10 layers, 0.08 mm, 1.2 mm backing | Works in the local page (4-color 5–10, 6-color 5–7, 8-color 5–6) | Local now | Pyodide/JS | None |
| Dynamic layer count, 30-layer unlock | Backend; worker accepts min/max but the local app hardcodes the range | Local possible, not wired | Pyodide/JS | None |
| Single-sided / double-sided structure, separate backing | Local is fixed single-sided. Separate backing splits the colour and backing print roles and supports both outputs: one 3MF with a distinct `Backing` object, or a ZIP with `plate_1_model.3mf` + `plate_2_backing.3mf` | Local now | Shared Python mesher + Rust/WASM + FatCat | None |
| Backing infill density | Local writes `sparse_infill_density` and a 100% protected layer range; 100% default; 4/6/8 verified | Local now | JS/FatCat 3MF | None |
| Relief / height map | Backend `core/vector_engine` | Needs port | Python + shapely/trimesh/cv2 | None |
| Outline, cloisonné, coating, keychain loop, fridge magnets | Backend geometry | Needs port | Python + shapely/trimesh/native | None |
| Puzzle | The existing puzzle widget creates a real `/api/convert/preview` session through the bridge when puzzle mode is enabled; `/api/convert/generate-puzzle` runs the shared `core/puzzle.py` layout, per-piece workers and `assemble_puzzle_3mf` with the vendored writer | Local now | Python/NumPy/PIL + Pyodide bridge + `neroued_3mf` | None for raster puzzle generation |
| Large format / tiling | Backend `core/vector_large_format` | Needs port | Python/native | None |
| Model surface | Backend `core/model_surface`, trimesh/shapely booleans | Needs port | Python/native | None |
| Vector modeling / SVG geometry | Backend `vector_engine` + `lumina-svg-core` | Needs port | C++ native + Python | None |

## 4. Preview and editing

| Feature | Current state | Local-only? | Runtime | Cloud/external dependency |
|---|---|---|---|---|
| Top-layer material preview after generation | Available in the local export dialog and the main center panel | Local now | JS | None |
| Pre-generation color/layer preview | The action bar's local preview action runs the pipeline worker and stops before mesh/3MF writing; the center panel shows progress, the full-resolution top-layer map and the `1/N` layer strip, with no download or retained result | Local now | JS + Pyodide/WASM | None |
| Local 3D mesh preview after generation | The center panel switches between the 2D top-layer map and a Three.js view parsed from the generated 3MF in memory; per-material colours, orbit/zoom and a 2D fallback when WebGL is unavailable | Local now | JS + Three.js + fflate | None; main-thread parse, no bed/grid/textures |
| Main 3D GLB preview | Hybrid mode loads the backend `previewGlbUrl`; local mode uses the local 3MF mesh viewer instead | Hybrid only | Three.js + backend GLB | Conversion backend |
| Layer thumbnails / layer viewer | Pre-generation previews and generated local results carry one compact material map per colour layer; the center panel shows `1/N`…`N/N` thumbnails and uses the selected layer for the large 2D map, with the top layer as default. Backend layer masks for hover/editing are separate | Local now | JS | None |
| Puzzle overlay preview | The existing puzzle widget and `usePuzzleLayoutPreview` fetch `/api/convert/puzzle-layout-preview` through the bridge and show the real overlay over the preview base | Local now | JS + Pyodide bridge | None |
| Model-surface/keychain overlay previews | Backend | Needs port | Python + Three.js | None |
| High-precision 3D preview | Backend | Needs port | Python/GLB | None |
| Local color replacement, selection, region detection | Backend editor APIs | Needs port | Python/OpenCV + JS editor | None |
| Custom recipe / recipe override | Backend | Needs port | Python | None |

## 5. Export, devices, projects and batch

| Feature | Current state | Local-only? | Runtime | Cloud/external dependency |
|---|---|---|---|---|
| Bambu Production 3MF | Works for four, six, and eight materials in the local page | Local now | Rust/WASM + Pyodide | None |
| Orca / other slicer targets | Backend/FatCat | Needs port | Python/FatCat | None |
| Printer, nozzle and build-plate selection | Compact BambuStudio picker in the local action bar; the hybrid app still uses `/api/system` | Local now | Bundled static subset of `machine_registry/registry.json` | None |
| Batch / multiple images | Runs the existing multi-image list sequentially on the shared worker pair and writes `lumina-local-batch-<timestamp>.zip`; failures stay in `manifest.json` and successful outputs remain | Local now | Sequential JS queue + workers + fflate | None |
| Project import | LOCAL_ONLY accepts a `.lum` file in the existing uploader, parses it with fflate and maps the supported converter subset | Local now (import) | JS + fflate | None |
| Project save/load/revisions | The existing project workspace is mounted in `LOCAL_ONLY`; saves write `.lum` bytes and revision snapshots to generic IndexedDB stores, the recent list and revision history survive reload, and restore reuses the shared project adapters. Converter restore uses the bridge preview and binds local LUT/template resources; bridge geometry settings, heightmaps and model-surface assets round-trip through the shared converter recipe. Workshop, editor and batch project content remain blocked | Local now | JS + IndexedDB + Pyodide bridge | None for the supported browser-local project subset |
| Project sharing / contribution | Community/contribution service | External only | HTTP | Contribution service |
| Custom 3MF template | Browser-local IndexedDB library imports a project 3MF through the shared template parser; export applies the template through the shared FatCat policy and `.lum` embeds its settings | Local now | IndexedDB + Pyodide FatCat | None; hybrid `.lum` template restore is not supported for the local envelope |
| Embedded project materials | Imported `.lum` projects bind the embedded `materials.zip` as the generation resource; local export reuses it instead of rebuilding from the catalog | Local now (import/export) | JS zip + Pyodide | None |

## 6. Pages, cloud and platform

| Module | Current state | Local-only? | Runtime | Cloud/external dependency |
|---|---|---|---|---|
| LUT management page | Local page has a browser-only import/list/delete foundation; hybrid data, merge and details are backend | Partial | JS + IndexedDB + Python | None for local files; cloud sync separate |
| Five-color page | The existing UI stages the local LUT through `/api/lut/upload` and runs the real `/api/five-color/*` query, match and swatch routes | Local now | JS + Pyodide bridge | None |
| Vectorizer page | The local tab uploads through `/api/vectorize`, displays the returned SVG and sends it to the converter; the vendored `neroued_vectorizer` wheel runs in Pyodide | Local now | Pyodide bridge + `neroued_vectorizer` wheel | None |
| Material cloud sync | Backend registry | External only | HTTP | Material registry |
| LUT cloud sync | Backend registry | External only | HTTP | LUT registry |
| Creative Workshop | Iframe modules + backend registry/local module process | External/partial | JS iframe + local Python + cloud registry | GitHub registry / mirror |
| Calibration and extractor | The Calibration Board tab calls the real `/api/calibration/generate` route; board generation writes a watertight 3MF through the vendored writer and shows the normal preview, layer images and download. The LUT Extractor tab runs the real rotate, white-balance preview, extract, resolve-cell, manual-fix, confirm-palette and install-LUT routes through the generic bridge. ColorChecker standard-image upload, reference list, detect, warp, calibrate, confirm and release use the real `/api/system/preview-resources` and `/api/extractor/colorchecker-*` routes. The Gradient Generator tab calls the real single-stage kit route and downloads the normal kit ZIP; the Gradient Extractor tab runs Stage A extraction, warp previews and archive save through the real `/api/extractor/*` routes. The Material Library tab lists and manages the packaged material snapshot plus any saved Stage A archives through the real `/api/extractor/gradient-card-materials*` routes. RAW/ColorChecker RAW and the vectorizer use their vendored Pyodide wheels | Local now | Python/OpenCV + Pyodide bridge + native wheels | None |
| Settings, theme, i18n | Mostly frontend; server settings sync is disabled in local mode | Local now / partial | JS | None |
| Announcements | Static frontend data | Local now | JS | None |
| Analytics, feedback, error tickets | Optional cloud services | External/partial | HTTP | Umami / launcher |
| SSO | Reverse proxy | External only | External | SSO |

## Cloud services currently referenced

| Service | Purpose | Address/config |
|---|---|---|
| Material/LUT registry | Cloud materials, LUT catalogs, community catalog | `https://materials.luminastudio.com.cn/api/material-registry/v1`; fallback `https://dan5.shmx.top/api/material-registry/v1`; GitHub raw fallback |
| Workshop Registry | Signed module catalog and releases | GitHub signed registry; optional `LUMINA_WORKSHOP_MIRROR_URL` |
| Feedback server | Bug reports and feedback | `https://launcher.luminastudio.com.cn` |
| Umami | Optional analytics | `VITE_UMAMI_*` / runtime config |
| SSO | Public login | Deployment reverse proxy, outside this repository |

## Milestones and task grouping

The target is **offline-capable local web**: the browser owns conversion,
preview, editing, project state and file output. Network services remain
optional enhancements, not prerequisites.

### P0 — Offline foundation

1. **Offline web shell and materials cache**
   - Precache the app shell and `/offline-materials/*` in addition to
     `/wasm-local/*`.
   - Keep user images, project archives and generated 3MF out of the cache.
   - Verify first online load, reload, and offline reload.
2. **Local 2D preview and layer thumbnails**
   - Post-generation top-layer maps are shown in the main center panel, and the
     generated result carries one compact material map per colour layer. The
     panel renders a `1/N`…`N/N` layer strip from those maps, defaults to the
     top layer, and switches the large 2D map on selection. The maps are built
     from the existing mesh labels, recipes and palette without a second
     pipeline run and are invalidated with the result when the plan changes.
   - Done: a pre-generation preview action uses the existing
     `/api/convert/preview` bridge route with the selected material archive or
     an IndexedDB LUT staged through the existing upload route. It shows the
     top-layer 2D map immediately, defaults to the bridge preview GLB in
     `LocalScene3DPreview` when `/api/convert/glb-status` reports ready, and
     builds the layer strip from `/api/convert/layer-images`. If the GLB build
     fails, the real 2D preview stays visible with the build error; the action
     never creates a download. Direct local generation keeps its own worker and
     cache path.
3. **Local device picker**
   - Done: the local action bar has a compact BambuStudio printer, nozzle and
     plate picker backed by a static subset of `machine_registry/registry.json`
     bundled in `frontend/src/wasmLocal/bambuDevices.ts`.
   - The bundled set covers A1 mini, A1, A2L, P1P, P1S, P2S, X1, X1 Carbon,
     X1E, X2D, H2D, H2D Pro, H2S, H2C and H3C with the registry profile and
     plate ids. Device changes update the persisted settings and the generated
     3MF `machine_uid`, `nozzle_uid` and `build_plate_uid` without calling
     `/api/system`.
   - Unsupported nozzle or plate choices fall back to a supported value for the
     new printer. A1 mini has one four-slot AMS; six- and eight-color jobs need
     another AMS or manual spool changes. Generation remains enabled for 4, 6
     and 8 colors because the file format is not limited by the hardware slots.
4. **Wire local advanced controls (do not hide during migration)**
   - The migration keeps the existing controls visible until the feature set is
     complete; do not hide controls merely because they are not wired yet.
   - Backing infill density is wired through the local Production request; the
     local 1.2 mm backing keeps a 100% protected range and reports the requested
     sparse density.
   - Quantize colors is wired for the local high-fidelity palette: the existing
     slider is shown with an explicit 8–255 range and 48 remains the default.
     The count reaches the shared raster quantizer, the project settings and
     the generated Production 3MF's `Metadata/lumina_local_generation.json`. The
     8192-color unlock control stays visible, but its note states that the local
     path caps at 255 and the unlock only affects server-side generation. Auto
     color detection calls the real `/api/convert/auto-detect-colors` route
     through the bridge and the result is clamped to the local 8–255 range.
   - `.lum` import/export accepts any supported local count (8–255) and
     preserves it; only values outside that range are rejected.
   - Isolated pixel cleanup is wired into the local label pipeline. The
     existing control reaches the pipeline worker, strict 8-neighbour isolates
     are replaced by the neighbour mode before the preview and mesh consume the
     labels, and changing the toggle invalidates the retained result. `.lum`
     import/export preserves the flag. The local path resolves every target
     label to its fixed-layer recipe stack first, so isolation and the copied
     neighbour use the same material-stack identity as the backend.
   - Auto dynamic range is wired into the local pipeline and stays visible. The
     toggle reaches the worker, which resizes the decoded source to the shared
     10 px/mm target grid, takes the L* range reachable by that job's catalog and
     compresses that source with the backend's Cineon curve before the shared
     quantizer, the mesh labels and the recipe search. Preview and mesh
     therefore use one compressed source, and changing the toggle invalidates
     the retained result. `.lum` import/export and the Production 3MF
     provenance record the flag. The curve matches the backend implementation
     table-for-table; the target range comes from the job catalog instead of the
     backend's persisted solver cache, so it is not claimed as pixel-identical
     backend parity.
   - Separate backing is wired for the fixed single-sided local structure. The
     shared Python mesher splits geometry by print role before it groups by material,
     so a material used in both the colour stack and the backing yields one
     colour object and a distinct `Backing` object. `same_project` keeps one
     3MF; `separate_project` writes `plate_1_model.3mf` and
     `plate_2_backing.3mf` into a ZIP. Both projects keep per-material colours,
     first-layer 0.08 mm, quantize/cleanup provenance and Production metadata;
     the model project drives the 2D/3D preview. `.lum` import/export preserves
     `separate_backing` and `backing_output`.
   - Colour matching and hue protection are wired for LUT sources through the
     shared matcher and LUT-constrained quantizer; precise matching disables
     Hue protection as in the backend processor.
5. **Local 3D preview**
   - Done for the generated local result: the center panel switches between the
     2D top-layer map and a Three.js view that parses the in-memory 3MF with
     `fflate`. Part extruders and filament colours come from
     `Metadata/model_settings.config` and `Metadata/project_settings.config`.
   - The viewer flips the colour face up for display, supports drag/zoom and a
     reset view, disposes its renderer/geometry/materials on result change, and
     falls back to the 2D preview when WebGL is unavailable.
   - Remaining: print-bed/grid/texture context, and a worker parse for
     unusually large results.

### P1 — Local feature expansion

6. **6/8-color correctness first**
   - Detailed plan: [`docs/local-6-8-plan.md`](local-6-8-plan.md).
   - 6-color and 8-color generation is implemented and validated (production
     mapping, first-layer alignment and sliced-filament validation). Four
     materials keep 5–10 colour layers, six materials support 5–7 layers, and
     eight materials support 5–6 layers. Six at eight or more layers and eight
     at seven or more remain rejected because their exact catalogs exceed the
     current per-layer candidate budget. Eight filaments need two AMS units or
     manual spool changes; A1 mini has only one four-slot AMS, so generation and
     slicing work but the hardware cannot supply all eight slots automatically.
   - All local palettes pin the first layer to 0.08 mm. A non-baseline
     four-color palette with a material that appears only in the bottom colour
     layer slices all four filaments with positive usage.
   - The app-layer four-material hardcode is removed.
   - The next exact step, six materials at eight layers and eight materials at
     seven layers, requires raising the 1,048,576 per-layer candidate budget
     and re-measuring catalog build time and memory.
   - Validate FatCat metadata, external filaments, assembly parts and
     BambuStudio parsing.
   - Treat catalog size as a correctness envelope; never substitute sampling
     for exactness without documenting it as a different candidate universe.
7. **Project import/export and embedded materials**
   - `.lum` import is local for the converter subset: the page parses the
     project ZIP, loads the primary image and embedded `materials.zip`, maps
     dimensions, colour layers and the Bambu device, and rejects unsupported
     projects without changing state.
   - `.lum` export is local for the same subset: the page writes `manifest.json`,
     `project.json`, the converter document, the primary image, the optional
     original image, `materials.zip` and a best-effort thumbnail. Export reuses
     an imported material archive, otherwise it builds the ZIP from the offline
     material catalog. It uses SHA-256 content-addressed resources and makes no
     backend request.
   - The existing project workspace is mounted in `LOCAL_ONLY`. The recent
     project list, saved `.lum` bytes and revision history live in generic
     IndexedDB stores keyed by `projectId` and `projectId:revisionId`; a
     browser-local catalog write counts as a persisted save. The project center
     lists revisions and restores them through the same shared adapter path as
     opening a file.
   - Converter restore uses the real `/api/convert/preview` bridge when the
     snapshot had a preview. A browser-local LUT is bound as the normal
     `project_lut` resource, a browser template is stored as the project
     template asset and re-imported into the local template library, and
     selected materials use the browser material bundle. Extractor and
     single-stage checkpoints restore through `/api/projects/workflows`.
   - `.lum` projects preserve outline, coating, cloisonné, relief, keychain,
     fridge-magnet, large-format, model-surface, vector and puzzle settings
     through the shared converter recipe. Heightmap and model-surface assets
     are project resources; a restored model is re-uploaded and reselected
     through the real model-surface routes. Workshop runtime content, editor
     checkpoints and batch files keep the real unsupported-project error.
8. **Batch and multi-image queue**
   - Done: the existing multi-image batch state runs inside the local page
     without a backend. Each file is planned against the same material/settings
     snapshot and runs sequentially on the shared pipeline/mesh worker pair, so
     the image and material/catalog caches are reused between images.
   - Output is `lumina-local-batch-<timestamp>.zip`: one Production 3MF per
     successful same-project image and `manifest.json` with per-file status,
     output entry, byte count, SHA-256, shared settings, warnings, validation
     issues and errors. A failed or unsupported image stays in the manifest and
     does not stop later files. A separate-backing image stays one nested
     `...-separate-backing-production.zip` entry rather than flattening its
     `plate_1_model.3mf` / `plate_2_backing.3mf` into the batch root.
   - The action bar shows per-file pending/running/done/failed/skipped status
     and progress. Cancel stops the current file, marks the remaining files
     cancelled and produces no partial ZIP; completed rows stay inspectable.
   - The single-image dialog remains the unchanged path. Running the batch
     again after changing the file list or shared settings starts from a fresh
     plan and invalidates the old ZIP. A per-file retry is not a separate
     action; rerunning the batch retries failures together with the other
     images.
9. **Local LUT management and five-color**
   - Done: browser-local LUT import, list, delete and apply foundation. The
     action bar's **Local LUTs** dialog stores the original file bytes in
     IndexedDB (`lumina-local-luts-v1`) and makes no backend request. When a
     LUT is imported or applied, the pipeline worker receives the bytes, writes
     them to MEMFS, and calls `utils/lut_manager.py` in Pyodide for parsing,
     color-mode canonicalization, palette metadata and recipe reconstruction.
     Keyed and flat JSON, NPY RGB arrays, NPZ archives with `rgb`, optional
     `metadata_json` and optional `stacks`, and keyed `.msgpack` payloads run
     through the same loader; native model packages still need their own
     runtime. Empty, corrupt and inputs over 64 MiB fail with specific errors.
     Metadata covers name, color mode, material channel count,
     color-entry count, palette or sampled RGB swatches, source format, byte
     size and import time. Persistence is browser-local; clearing site data
     removes the library.
   - Done: the local generation path applies 4-, 6- and 8-color LUTs with the
     same legacy recipe/channel order as the backend. NPY tables rebuild their
     Top2Bottom stacks through the shared manager helpers (4^5 index stacks for
     4-color; bundled Smart 1296/2738 stacks for 6/8-color); NPZ and keyed JSON
     must carry explicit 5-layer recipes. Missing recipes, wrong row/layer
     counts, Air members and five-color extended tables fail with typed errors.
     The shared Python recipe path is byte-equal to the backend fixtures for
     4c CMYW/RYBW, 6c CMYW/RYBW and 8c. Matching calls the shared DB matcher;
     the 8c bridge test matches its 200-centre and tie-case indices exactly.
     The selected LUT also exports and imports through `.lum` without a
     backend request. The local raster path now uses the backend 10 px/mm
     target grid and the shared `quantize_high_fidelity_raster` +
     `count_visible_rgb` palette order; the parity fixture matches the backend
     processor palette, LUT indices, recipes and material matrix.
   - Done: the existing Five-Color Query tab resolves the selected local LUT
     by its library display name, reads the original bytes from IndexedDB and
     stages them through the existing `/api/lut/upload` route. Base colors,
     combinations, recipe queries, hex matches and swatches then use the real
     `/api/five-color/*` routes in the generic bridge. The swatch route builds
     the shared `core/recipe_swatch.py` layout and legend and writes the normal
     FatCat/`neroued_3mf` package, so the existing download button receives the
     same slicer-project artifact as the server page. Unsupported or missing
     local LUTs surface the localized local-LUT errors, and the page makes no
     direct `/api/five-color/*` network request.
10. **Remaining local Orca/other 3MF targets**
    - Extend FatCat/3MF metadata beyond the Bambu Lab Orca registry subset.

### P2 — Geometry and algorithm ports

11. **Geometry features, one at a time**
    - Relief, outline, coating, cloisonné, keychain loop, fridge magnets.
    - Large format, model surface.
    - Puzzle is bridged through `core/puzzle.py`; the rest need a WASM/JS port,
      local preview and 3MF validation.
12. **Vector input and vector modeling**
    - Port or replace `core/vector_engine.py` and `lumina-svg-core` needs.
13. **Calibration, extractor and material recipes**
    - Port the Pyodide-compatible parts; identify native-only dependencies.
    - Done: the generic bridge runs the extractor, material library, recipe/
      gamut/cache workbench, ColorChecker standard images and gradient-card
      Stage A extract/save. The Calibration Board, single-stage kit, puzzle,
      material swatch and five-color swatch writers run through the same
      vendored `neroued_3mf` module.
14. **Vectorizer**
    - Done: `neroued-vectorizer` is built as a Pyodide wasm32 side module and
      runs through the existing `/api/vectorize` route. Stroke-free SVG output
      uses the native SVG engine; the default stroke/paint-order fallback is
      documented in [local-backend-bridge.md](local-backend-bridge.md).
15. **Local editing**
    - Selection, region detection, color replacement, recipe overrides and
      undo/redo on top of local preview labels.

### P3 — Optional online/external

16. Cloud material/LUT catalogs, community, contributions and Workshop
    registry.
17. Feedback, analytics, SSO and desktop-only slicer integration.

## Suggested first subagent split

| Workstream | Scope | Priority | Depends on |
|---|---|---|---|
| `offline-web` | P0-1 offline shell/material cache + offline reload test | P0 | None |
| `local-preview` | P0-2 and P0-5: bridge pre-generation 2D/GLB preview and layer strip, generated-result layer thumbnails, local 3MF 3D viewer | P0 | None for preview, layer thumbnails and 3D |
| `local-device` | P0-3 static device profiles and picker | P0 | None |
| `local-fixes` | P0-4 material-source controls are wired; LUT precision/Hue are wired through the shared matcher/quantizer; 30-layer exact/sampling remains P1-6 | P0 | P1-9 merge/compare and five-color query |
| `local-colors` | P1-6 6/8 correctness with limited layers | P1 | Local preview/validation harness |
| `local-project` | P1-7 project import/export: `.lum` import/export, project workspace, IndexedDB save/list/open and revision history/restore are local; bridge geometry, vector, heightmap and model-surface assets use the shared project archive/adapters; Workshop, editor and batch project content remains blocked | P1 | Project/IndexedDB + Pyodide bridge |
| `local-lut` | P1-9 LUT management + five-color | P1 | LUT bundle/local storage |
| `local-geometry` | P2-11 geometry ports | P2 | Preview/3MF validation |
| `local-vector` | P2-12/14 vector input and vectorizer are bridged through the vendored native wheels | P2 | Native/WASM build recipes |

## Guardrails

- Keep the original converter UI. Do not replace the page with a new studio.
- Do not add backend calls to the local-only path.
- Do not hide a control only because it is not wired yet; finish the migration
  first and keep unsupported states explicit.
- Do not cache user images, project archives or generated 3MF in the service
  worker.
- Keep cloud services optional; local mode must remain usable with the network
  disconnected.
- Validate local 3MF output with the existing validator, trimesh and
  BambuStudio CLI before claiming a feature works.
