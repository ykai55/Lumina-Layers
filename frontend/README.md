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

The local converter supports a single raster image, exactly four offline
materials, one backing, 4-Color RYBW / 48 colours, 5–10 fixed colour layers at
0.08 mm, 1.2 mm backing, standard 0.4 mm/px or high-fidelity 0.2 mm/px, and the
persisted/default Bambu Lab machine profile. On mount it normalizes persisted
hybrid settings to this subset and the material picker stops at four selections.
It generates a Production 3MF entirely in the browser. Unsupported modes (6/8
colours, dynamic layers, relief, outline, cloisonné, coating, loop, magnets,
puzzle, large format, model surface, batch) are not exposed. The hybrid Settings
tab and its printer picker are not mounted, so machine changes happen in the
hybrid build, not this page.

The service worker `/sw.js` caches only `/wasm-local/` runtime assets; it does
not cache the app shell, user images, material archives or generated 3MF. The
manifest is network-first and its `syncedAt` keys the runtime cache. Offline
material files are ordinary static files, not SW-cached.

A pure-frontend build still needs a static HTTP host for `dist`; it no longer
needs the Python conversion API. The current deployment at `18742` uses the
existing static file server for `dist`, but the page itself makes zero backend
requests. Set `VITE_LOCAL_ONLY=0` (or remove it) to build the original hybrid
app instead.

See [DESIGN.md](../DESIGN.md) for UI conventions, [AGENTS.md](../AGENTS.md) for repository guidance, and [test_operations.md](../docs/test_operations.md) for targeted and full checks.
