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
and its `/health` check. The project workspace, primary tabs, scene, batch flow
and backend-only panels are not mounted; the upload/settings panel and action
bar stay in place, and the action bar's generate action opens the local export
dialog. The page makes no `/health`, `/api`, `/convert` or `/extractor` requests;
it loads only the shell, `/offline-materials/*` and `/wasm-local/*`.

Build inputs are not committed:

```sh
pnpm sync:offline-materials   # 82 archives -> public/offline-materials
pnpm sync:wasm-local          # Pyodide/FatCat/neroued -> public/wasm-local
VITE_LOCAL_ONLY=1 pnpm build
```

`public/offline-materials/` is about 3.2 MiB (material.json +
stage_A_parameters.json per archive). `public/wasm-local/` is about 38 MiB. Both
are gitignored. The offline material catalog is served from
`/offline-materials/catalog.json`; `listGradientCardMaterials` uses it instead of
the backend when LOCAL_ONLY is true.

The local converter supports a single raster image, four, six, or eight offline
materials, one backing, 4-Color RYBW / six-color / 8-Color Max palette metadata
for those counts, 48 colours, 0.08 mm colour layers, 1.2 mm backing, standard
0.4 mm/px or high-fidelity 0.2 mm/px, and the persisted/default Bambu Lab
machine profile. Four materials keep the validated 5–10 layer range; six and
eight materials are validated at five layers, and six or more layers are
rejected with a layer-cap message. For more than four materials the exported
process pins the first layer to 0.08 mm so bottom-only colour layers are not
merged by BambuStudio. The picker accepts up to eight materials; generation is
enabled for four, six, or eight, while five or seven materials stay rejected.
On mount it normalizes persisted hybrid settings to this subset. It generates a
Production 3MF entirely in the browser. Unsupported modes (dynamic layers,
relief, outline, cloisonné, coating, loop, magnets, puzzle, large format, model
surface, batch) are not exposed.

An eight-filament project exceeds a single four-slot AMS: A1 mini needs manual
spool changes mid-print, while H2D/X1/P1 reach eight colours with two AMS units.
Generation and CLI slicing are still validated; the physical slot count is a
printer limitation, not a file-format one.

The hybrid Settings tab and its printer picker are not mounted, so machine
changes happen in the hybrid build, not this page. The four-material process
keeps its existing first layer; arbitrary four-color palettes with a bottom-only
material are the next correctness fix.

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
