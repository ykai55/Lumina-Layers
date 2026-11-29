# Local 6-color / 8-color generation: correctness-first implementation plan

Status: Phase 1 and the 6x6, 6x7 and 8x6 part of Phase 3 are implemented.
Six-color and eight-color at five layers landed on `ykai55/feat/local-6-color`
(commits `569b21e` and `2f75952`) and `ykai55/feat/local-8-color`,
respectively. The exact
catalog extensions landed on `ykai55/feat/local-layer-ranges`. All are
validated end to end. Four-color first-layer alignment is validated too: every
local palette now pins the first layer to 0.08 mm, so a non-baseline four-color
palette with a bottom-only material keeps all four tools. Six-color at eight or
more layers and eight-color at seven or more layers remain rejected because
they exceed the current per-layer candidate budget. The sections below preserve
the plan that led to the implementation, so some "current behavior" rows
describe the pre-fix state.

Scope: the `VITE_LOCAL_ONLY=1` browser path that builds a BambuStudio
Production 3MF from a raster image and a material archive, using
`frontend/src/wasmLocal/*`, `lumina-wasm-kernel/integration-app/*` workers,
Pyodide, FatCat and the neroued WASM writer.

The short version:

- The local **pipeline, catalog builder, mesher and 3MF writer are already
  material-count generic**. The 4-material limit is almost entirely in the
  frontend app layer.
- 6 colors x 5 layers is **not a performance problem**. It is 7,776 catalog
  candidates. The current local app already allows 4 colors x 10 layers,
  which is 1,048,576 candidates. 6 x 5 is 0.7% of a catalog size the current
  path already permits.
- The real 6/8-color correctness bugs are in the **production facts mapping**
  (`part_id`, `assembly_id`, `source_materials`) and in the **missing
  wrapper-owned FatCat metadata** (`plate_1.json`, `assemble`, `face_count`)
  that the integration app adds but the local frontend path does not.
- Larger layer counts are a separate exactness question. The exact-universe
  catalog builder caps 6 colors at 7 layers and 8 colors at 6 layers under the
  current 1,048,576 candidate budget. That is a correctness-envelope decision
  (exact vs sampled), not a reason to defer 6/8 at 5 layers.

## 1. What is actually hardcoded vs already generic

### 1.1 Frontend app gates (hardcoded)

| File / function | Current behavior | Why it blocks 6/8 |
|---|---|---|
| `frontend/src/wasmLocal/prepareLocalExport.ts` (`inspectLocalWasm`) | `materialDirectories.length !== 4` -> issue `local_wasm_issue_materials` | Rejects 6 and 8 selected materials. |
| same | `state.color_mode !== ColorMode.FOUR_COLOR_RYBW` -> issue | Rejects 6-color / 8-color modes. |
| same | `state.quantize_colors !== 48` -> issue | Keeps 48; this is not material-count-specific and can stay for the first slice. |
| same | fixed `MIN_COLOR_LAYERS = 5`, `MAX_COLOR_LAYERS = 10`, dynamic layer count rejected | 8-color 7+ layers passes this gate and then fails in the catalog worker. Needs a material-count-aware max. |
| same | requires 0.08 mm layer height, 1.2 mm backing, single-sided, `spacer_thick = 1.2` | Not material-count-specific; keep for the first slice. |
| same | Bambu-only printer/slicer check | Not material-count-specific; keep. |
| `frontend/src/wasmLocal/localState.ts` (`localConverterStatePatch`) | forces `color_mode = FOUR_COLOR_RYBW`, `quantize_colors = 48`, `materialLayerCount` into 5..10 | After the user selects 6/8 materials, this patch can overwrite the state back to 4-color. |
| `frontend/src/components/sections/ActionBar.tsx` (local branch) | `localMaterialsReady = localMaterialCount === 4` | Generate button stays disabled for 6/8. |
| `frontend/src/components/ui/MaterialPickerDialog.tsx` (`selectProfile`) | `LOCAL_ONLY && staged.length >= 4` -> `local_only_material_limit` | User cannot select more than 4 materials. |
| `frontend/src/components/sections/BasicSettings.tsx` (local block) | fixed 4-color RYBW display; layer slider max from `materialLayerCountLimit` (10 / 30) | UI says 4-color only; 8-color can select 7+ layers that the catalog cannot build. |
| `frontend/src/wasmLocal/localExport.ts` (`generateLocalProduction3mf`) | hardcodes `colorMode: "4-Color (RYBW)"` in pipeline settings and project settings | Metadata-only, but wrong for 6/8 and visible in result/project JSON. |
| `frontend/src/i18n/translations.ts` | `local_only_need_four_materials`, `local_only_material_limit`, `local_only_color_mode_fixed`, `local_wasm_issue_materials`, `local_wasm_issue_color` | All user-facing strings assume exactly 4. |

### 1.2 Local production metadata mapping (hardcoded assumptions, real bugs)

| File / function | Current behavior | Problem for >4 / unused materials |
|---|---|---|
| `frontend/src/wasmLocal/localExport.ts` (`buildProductionRequest`) | `source_materials: facts.objects.map(...)` | `facts.objects` contains only materials that produced triangles. If a selected material is unused, the project has fewer filament slots than the 3MF `basematerials`, and `material_index` can point outside `source_materials`. |
| same | `parts[].part_id = object.part_id` from facts | Facts use `part_id = material.id + 1`, which assumes every material id maps to a compact object id 1..N. |
| `lumina-wasm-kernel/integration-app/mesh-worker.js` (`productionObjects`) | `part_id: mesh.id + 1` | If material 0 is unused and material 1 is used, neroued writes object id 1 for that mesh, but FatCat is told part id 2. Mismatch. |
| same (`facts`) | `assembly_id: 5` | Correct only for 4 used materials. neroued computes assembly id as `max(external object id) + 1`, so 6 materials -> 7, 8 -> 9. A fixed 5 makes `model_settings.config` point at the wrong object. |
| `frontend/src/wasmLocal/localExport.ts` (`onPipelineMessage`) | `backingMaterial: payload.backingMaterial ?? 3` | `3` is an arbitrary slot. If the catalog does not supply a backing index, 6/8 can use the wrong material. |
| `frontend/src/wasmLocal/localExport.ts` (`succeed`) | accepts a core 3MF fallback with a warning | A 6/8 "success" can be a single-material core 3MF with no extruder mapping. For >4, production must fail closed. |
| `lumina-wasm-kernel/integration-app/pipeline-worker.js` (`FATCAT_COMPOSE`) | keeps only `description.parts`; discards `relationships`, `content_types`; does not add `plate_1.json`, `plate_1_small.png`, `assemble`, `face_count` | The integration app's proven path adds these in `vendor/fatcat/fatcat_compose.py`. The local path is a simplified subset. High risk for BambuStudio parsing of 6/8 assemblies. |
| `frontend/src/wasmLocal/localExport.ts` (`buildProductionRequest`) | `plate.filament_map_mode = "Auto For Flush"`, `enable_prime_tower = "0"` | Not count-specific, but 6/8 AMS mapping and flush behavior are unvalidated. |

### 1.3 Already generic (no material-count change expected)

| Component | Finding |
|---|---|
| `pipeline-worker.js` `normalizeConfig` | No material cap. `quantizeColors` 1..255; `colorLayers` 1..30; `minCap/maxCap` arbitrary (max 32-wide range). |
| `pipeline-worker.js` `buildProjectCatalog` | Passes `selectedMaterialDirectories`, `min_layers`, `max_layers`, `backing_index`, `candidate_budget`; no 4-material assumption. |
| `pipeline-worker.js` `buildMeshRecipes` | Generic over `quantizeColors` and `colorLayers`; maps `dynamicOrder[canonical]`. **But it requires every chosen candidate to have exactly `colorLayers` layers** (`actualCount !== colorLayers` -> throw). |
| `catalog_builder.py` | Generic over material count. `Material` list, Beer-Lambert stack, `_recipe_digits`, dedup by packed RGB, `dynamic_order`, `backing_index` all generic. Exact-universe only, with a per-layer `candidate_budget`. |
| `mesher.mjs` | Generic. One mesh per material id; `outputs = materials.map(...)`; no 4-material assumption. |
| `vendor/neroued/n3mf-client.mjs` | Material count is a length argument; no 4-material assumption. |
| `threemf.mjs` | Generic core writer; one `basematerials` resource and one object per material. Not a production metadata path, but no 4-material cap. |
| FatCat `compose_project_settings` / `compose_model_metadata` | Upstream tests already export 8 materials: `tests/test_fatcat_b4_export_integration.py` (`slot_policy,active_count` includes `(True, 8)`, `(None, 8)`) and `tests/test_fatcat_b73_matrix_integration.py` (`filament_settings_id` length 8). |
| `n3mf` production assembly id | `neroued-wasm/upstream/src/opc.cpp` and `native/n3mf_wasm.cpp`: assembly id = `max(object ids) + 1`. Generic but must be reflected in FatCat requests. |
| Bambu profile data | The Pyodide FatCat wheel contains full BambuStudio machine/filament profiles (2340 Bambu files), not only A1 mini / PLA Basic. The progress string is stale. |

## 2. Catalog-size envelope (the actual layer-count limit)

`catalog_builder.build_catalog` enumerates the exact recipe universe for one
layer count and rejects the layer if `material_count ** layer_count` exceeds
`candidate_budget` (currently 1,048,576 in `buildProjectCatalog`).

| Materials | Layers | Candidates | Relative to current 4x10 max | Status |
|---:|---:|---:|---:|---|
| 4 | 5 | 1,024 | 0.1% | current default |
| 6 | 5 | 7,776 | 0.7% | enabled and validated |
| 8 | 5 | 32,768 | 3.1% | enabled and validated |
| 6 | 6 | 46,656 | 4.4% | enabled and validated |
| 8 | 6 | 262,144 | 25% | enabled and validated |
| 6 | 7 | 279,936 | 27% | enabled and validated |
| 4 | 10 | 1,048,576 | 100% | current allowed max |
| 6 | 8 | 1,679,616 | 160% | rejected; needs budget >= 1,679,616 |
| 8 | 7 | 2,097,152 | 200% | rejected; needs budget >= 2,097,152 |
| 5 | 9 | 1,953,125 | 186% | adjacent, same budget question |
| 6 | 9 | 10,077,696 | 961% | exact build not practical |
| 8 | 8 | 16,777,216 | 1600% | exact build not practical |
| 6 | 10 | 60,466,176 | 5767% | sampling required |

Consequences:

- 6 colors x 5 layers and 8 colors x 5 layers are **smaller than the current
  4-color 10-layer catalog the app already permits**. Performance cannot be
  the reason they are blocked.
- 6 colors x 6-7 layers and 8 colors x 6 layers fit the current exact budget
  and are enabled.
- A single budget increase to `2,097,152` would exactly cover 6x8 and 8x7 and
  5x9. That is a bounded exact extension, to be measured for Pyodide memory
  and wall time before enabling.
- 6x9, 8x8, 6x10 cannot be built exactly. They need candidate sampling or
  pruning (the backend already has `core/material_candidate_sampling.py`).

Note: the budget is checked per layer, not cumulatively. Dedup reduces the
retained rows, but peak memory still scales with the largest layer.

## 3. Hard blockers vs merely unvalidated

### 3.1 Hard blockers (code changes required)

1. **App selection gates** in `prepareLocalExport.ts`, `localState.ts`,
   `ActionBar.tsx`, `MaterialPickerDialog.tsx`, `BasicSettings.tsx`.
   Without these, 6/8 never reaches the worker.
2. **Production facts mapping**: compact object/part ids, `assembly_id =
   used object count + 1`, full selected palette in `source_materials`.
   Without this, 6/8 output has wrong object references or wrong filament
   slots even when every selected material is used.
3. **Missing wrapper-owned FatCat metadata** (`plate_1.json`,
   `plate_1_small.png`, `<assemble>`, `face_count`) in the local
   `FATCAT_COMPOSE` path. The integration app adds these because FatCat
   0.1.8 does not. This is a known gap; whether BambuStudio tolerates its
   absence for 6/8 is unvalidated. Treat it as required until the CLI proves
   otherwise.
4. **Catalog budget** for 6x8 / 8x7 and above. Not a blocker for 5 layers, but
   a hard limit for "larger layer ranges" under the exact-universe design.
5. **Dynamic layer ranges are not supported by the mesh recipe extractor.**
   `buildMeshRecipes` requires `minCounts[candidate] === colorLayers`.
   `min != max` can select a shorter recipe and fail. The local path already
   sets `minLayerCount = maxLayerCount = colorLayers`, so fixed N is fine.
   Do not expose a 5..10 dynamic range for 6/8 without variable-layer mesh
   support or a policy that forces exactly N.
6. **Core fallback is fail-open for 6/8.** `succeed` accepts
   `production === false` with a warning. A 6/8 file without production
   metadata is not a multi-material project. Gate it.
7. **Physical AMS slot capacity** is not modeled. The 3MF can carry 8
   filaments, but a 4-slot printer (A1 mini / one AMS) cannot print 8 colors
   without manual spool changes. This is a hardware/UX constraint, not a
   file-format blocker. Generation can succeed; slicing may not.

### 3.2 Merely unvalidated (no code change known to be required)

- `mesher.mjs` with 5-8 materials and more components.
- `n3mf` production writer with 5-8 materials and assembly ids 6-9.
- `threemf.mjs` fallback with 5-8 materials (core only; not a production claim).
- `catalog_builder.py` with 6/8 materials at 5-7 layers.
- `pipeline-worker.js` with 6/8 materials at 5 layers; the saved-catalog
  fallback fails safely because `buildMeshRecipes` returns null for non-project
  catalogs, but the error message is misleading.
- FatCat `compose_project_settings` / `compose_model_metadata` with the local
  minimal request shape (the upstream 8-material tests use the full writer
  request, not the local request).
- BambuStudio CLI parsing/slicing 6/8 Production 3MF.
- H2D / multi-AMS 8-color slicing; X1/P1 with 2 AMS.
- Third-party / mixed PLA-PETG 6/8 palettes.
- High-fidelity 0.2 mm/px mesh (240x300) with 8 materials.
- Duplicate material names and duplicate estimated colors in a 6/8 palette.
- `plate_1.json` filament ids/colors, `model_settings.config` extruder ids,
  `slice_info.config` after slicing.

## 4. Phase 1: smallest correct 6-color slice (fixed 5 layers)

Target: 6 selected materials, 5 color layers, 15 backing layers (1.2 mm),
0.08 mm layer height, 48 quantized colors, 120x150 mesh at 0.4 mm/px,
single-sided, BambuStudio, one of the supported Bambu printers.

### 4.1 New shared capability module

Create `frontend/src/wasmLocal/localCapabilities.ts`:

```ts
export const LOCAL_MATERIAL_COUNTS = [4, 6, 8] as const;

export const LOCAL_MAX_COLOR_LAYERS: Record<number, number> = {
  4: 10, // current exact budget: 4^10 = 1,048,576
  6: 7,  // validated exact envelope: 6^7 = 279,936
  8: 6,  // validated exact envelope: 8^6 = 262,144
};

export function localColorModeForMaterialCount(count: number): ColorMode | null;
export function localMaxColorLayers(count: number): number;
export function localSupportsMaterialCount(count: number): boolean;
```

Why a module: the same table is needed by the plan validator, state
normalizer, action bar, picker and BasicSettings. This is a domain concept
("what the local exact catalog supports"), not a one-line wrapper.

The mode mapping can be:
- 4 -> `ColorMode.FOUR_COLOR_RYBW` (preserve current behavior)
- 6 -> `ColorMode.SIX_COLOR` (metadata label; the actual materials are the
  user-selected stack, not the fixed CMYWGK LUT)
- 8 -> `ColorMode.EIGHT_COLOR`

The local path does not use a LUT for these modes; the dynamic catalog
supplies the recipes. The mode string is project metadata/UI only.

### 4.2 Exact files and functions

**`frontend/src/wasmLocal/prepareLocalExport.ts`**

- Import the capability helpers.
- In `inspectLocalWasm`:
  - Replace `materialDirectories.length !== 4` with
    `!localSupportsMaterialCount(materialDirectories.length)`.
  - Remove/relax the `color_mode !== FOUR_COLOR_RYBW` issue; derive the mode
    from the material count and put it in `LocalWasmPlan`.
  - Replace `MAX_COLOR_LAYERS` with `localMaxColorLayers(materialCount)`.
  - Keep `quantize_colors === 48` for Phase 1, but make the issue text say
    "local 6/8 first slice uses 48" rather than implying 48 is universally
    required.
  - Add an issue when the requested layer count exceeds the material-count
    max, with detail like `6x8` / `8x7`.
  - Keep 0.08 mm / 1.2 mm / single-sided / no edits / Bambu-only checks.
- Extend `LocalWasmPlan` with `materialCount`, `colorMode`, `maxColorLayers`.
- In `buildLocalWasmInput`, pass `colorMode` into `LocalWasmInput` (or let
  `generateLocalProduction3mf` derive it; explicit is better).

**`frontend/src/wasmLocal/localState.ts`**

- Stop forcing `color_mode` to `FOUR_COLOR_RYBW`; set it to
  `localColorModeForMaterialCount(selectedMaterialDirNames.length)` when the
  count is supported, otherwise leave it or leave the current value.
- Clamp `materialLayerCount` to
  `min(10, localMaxColorLayers(supportedCount))` instead of always 5..10.
  If the count is unsupported, keep the current 5..10 behavior so the dialog
  can explain the material issue.
- Keep `quantize_colors = 48`, `materialLayerHeightMm = 0.08`,
  `spacer_thick = 1.2`, single-sided, `materialDynamicLayerCountEnabled =
  false`.

**`frontend/src/components/sections/ActionBar.tsx`**

- `const localMaterialsReady = localSupportsMaterialCount(localMaterialCount);`
- Update the hint key: "Select 4, 6, or 8 materials for local generation."
- Keep the button disabled when the count is 5 or 7; the user can add/remove
  one material.

**`frontend/src/components/ui/MaterialPickerDialog.tsx`**

- Change the local cap from 4 to `LOCAL_MATERIAL_COUNTS.at(-1)` (8).
- Update `local_only_material_limit` to say "up to 8; local generation uses
  4, 6, or 8".
- Do not change the non-local path.

**`frontend/src/components/sections/BasicSettings.tsx`**

- In the `LOCAL_ONLY` color-mode block, replace the hardcoded
  `ColorMode.FOUR_COLOR_RYBW` with the derived mode; if the count is not
  4/6/8, show "select 4, 6, or 8 materials".
- For the local material source, set the layer slider `max` to
  `localMaxColorLayers(selectedMaterialDirNames.length)` when supported;
  otherwise keep `materialLayerCountLimit`.
- Add an effect (or a clamp in the existing local effect) so that when the
  material count changes to 6/8, a previously persisted 8/10-layer count is
  clamped to the new max. The dialog validator is still the authoritative
  gate; the slider is UX.
- Do not change the fixed 0.08 mm layer-height message.

**`frontend/src/wasmLocal/localExport.ts`**

- Add `colorMode: string` to `LocalWasmInput`; use it in both
  `settings.colorMode` and `project.colorMode` (replace the two hardcoded
  `"4-Color (RYBW)"` strings, lines ~785 and ~791/796).
- `backingMaterial`: use `payload.backingMaterial ?? run.input.backingIndex ??
  0` (or fail if none). Do not default to 3.
- Progress text: `mesh: building ${materialCount}-material layers...`.
- `succeed`: if `run.input.materialDirectories.length > 4` and
  `!stats.production`, reject with a clear error instead of accepting the
  core fallback. Keep the 4-color fallback behavior.

**`lumina-wasm-kernel/integration-app/mesh-worker.js`**

This is the source of truth copied into `frontend/public/wasm-local/` by
`frontend/scripts/sync-wasm-local.mjs`.

- In `productionObjects`, set `part_id: index + 1` (compact position in
  `viewerMeshes`), not `mesh.id + 1`. Keep `material_index: mesh.id`.
- In the production facts, set `assembly_id: viewerMeshes.length + 1`.
- Add `materials: model.materials.map(({ id, name, color }) => ({ id, name,
  color }))` to facts so the frontend can build full-palette
  `source_materials`.
- Keep `backingMaterial` validation against `materials.length`.

**`frontend/src/wasmLocal/localExport.ts` `buildProductionRequest`**

- Extend `ProductionFacts` with `materials`.
- Build `source_materials` from **all** `facts.materials` in palette order,
  not from `facts.objects`:
  ```ts
  source_materials: facts.materials.map((material) => ({
    name: uniqueSourceName(material, facts.materials),
    material_type: fatcatMaterialType(input.materialTypes[material.id]),
    colour: material.color,
  }))
  ```
- Keep `parts` from `facts.objects`; `part_id` is now the compact object id,
  `material_index` is the palette id.
- Add a duplicate-name guard: if two selected materials share the same
  display name, append the directory/slot to `source_materials.name` (or
  fail with an actionable issue). Duplicate `filament_settings_id` values are
  a likely source of wrong slot mapping.
- Do not change `matrix`, `source_offset_*`, `layer_ranges`, or
  `plate_summary` semantics beyond full-palette counts.

**`lumina-wasm-kernel/integration-app/pipeline-worker.js`**

- No material-count logic changes for 5 layers.
- Improve the project-catalog failure path: if
  `config.selectedMaterialDirectories.length !== 4` and the project catalog
  fails, do not fall back to the 43,345-row 4-material saved catalog; throw a
  clear "project catalog failed for N materials" error. The current fallback
  ends in "Project catalog did not provide 5-layer recipes", which is
  misleading.
- Keep `buildMeshRecipes` exact-layer enforcement for Phase 1.

**`frontend/src/i18n/translations.ts`**

Add/update keys in all supported UI languages:
- `local_only_need_four_materials` -> "Select 4, 6, or 8 materials..."
- `local_only_material_limit` -> "up to 8; local generation uses 4/6/8"
- `local_only_color_mode_fixed` -> dynamic 4/6/8 text
- `local_wasm_issue_materials` -> "4, 6, or 8 materials"
- `local_wasm_issue_color` -> remove or repurpose
- New `local_wasm_issue_layer_cap` with detail interpolation, e.g.
  "The local catalog supports at most {max} color layers for {count}
  materials (exact recipe catalog)."
- `local_wasm_issue_production_required` for the 6/8 core-fallback rejection.

### 4.3 Tests for Phase 1

Extend `frontend/src/wasmLocal/__tests__/prepareLocalExport.test.ts`:

- accepts 4 materials at 5 and 10 layers (regression);
- accepts 6 materials at five layers;
- rejects 6 materials at six layers with `local_wasm_issue_layer_cap`;
- accepts 8 materials at five layers;
- rejects 8 materials at six layers with `local_wasm_issue_layer_cap`;
- rejects 5 and 7 materials with `local_wasm_issue_materials`;
- derives `SIX_COLOR` for 6 and `EIGHT_COLOR` for 8;
- still rejects dynamic layer count, non-0.08 height, non-1.2 backing,
  double-sided, edits, non-Bambu printer.

Add `frontend/src/wasmLocal/__tests__/localExport.test.ts`:

- `buildProductionRequest` with a 6-material palette where one material is
  unused:
  - `source_materials` length is 6;
  - `parts` length is 5;
  - part ids are 1..5, not material ids+1;
  - material indices preserve the palette slots;
  - `assembly_id` is 6 (used objects + 1);
  - `part_face_counts` keys match part ids.
- same with all 8 used: `source_materials` 8, part ids 1..8, assembly 9.
- duplicate names get disambiguated (or rejected).
- 6/8 core fallback is rejected; 4-color core fallback remains a warning.

Run:

```bash
python scripts/run_vitest.py src/wasmLocal/__tests__/prepareLocalExport.test.ts \
  src/wasmLocal/__tests__/localExport.test.ts
```

Worker tests: because `mesh-worker.js` is a plain module in the kernel repo,
extract the production-facts construction into a small exported function
(e.g. `productionFactsForMeshes({ viewerMeshes, model, ... })`) and add a
Node test under `lumina-wasm-kernel/integration-app/` (or validate it through
the frontend test by duplicating only the pure mapping). Do not leave the
mapping logic untested.

### 4.4 Phase 1 acceptance

- 6 selected materials, 5 layers, 48 colors, 120x150 mesh, 48x60 mm:
  Generate is enabled and completes.
- Output 3MF:
  - 6 `basematerials` entries;
  - 6 `source_materials` / `filament_settings_id` / `filament_colour`
    entries, even if one selected material has no triangles;
  - external object ids 1..N for used materials; assembly id N+1;
  - `model_settings.config` object id = assembly id; part ids 1..N; part
    `extruder` values are the correct 1-based palette slots;
  - `plate_1.json` (if present) has `filament_ids` length 6 and
    `filament_colors` length 6;
  - `layer_config_ranges.xml` points at object 1, `min_z = 0.4`,
    `max_z = 1.6`, backing range layer height 0.2;
  - watertight, winding consistent, total volume 4,608 mm^3 for a full
    48x60 rectangle at 1.6 mm.
- 4-color baseline still slices all four filaments with positive `main_used_g`.
  Every local palette now pins the first layer to the 0.08 mm colour-layer
  height, so an arbitrary four-color palette whose material appears only in the
  bottom colour layer also keeps that material's toolpath. The 4-color case with
  an unused material intentionally keeps four filament slots instead of
  compacting to the used meshes.
- 8-color at five and six layers is accepted; 8x7 is rejected with the
  layer-cap message.
- Metadata completeness: either the wrapper-owned pieces (`plate_1.json`,
  `<assemble>`, `face_count`) are ported and present, or the BambuStudio CLI
  validation explicitly records that BambuStudio accepts their absence for
  6/8. "The file opens" is not enough; check the assembly/part/extruder
  values in the parsed project.

## 5. Phase 2: validation harness

### 5.1 New validator script (suggested)

Create `scripts/validate_local_wasm_3mf.py` (or a kernel-repo script if the
runtime stays external). It should accept:

```
--path <3mf>
--materials 6|8
--color-layers 5..N
--backing-layers 15
--layer-height 0.08
--mesh 120x150
--expected-used N
```

Checks:

1. ZIP integrity, required parts, XML well-formedness.
2. `3D/3dmodel.model`:
   - `basematerials` count == selected material count;
   - production assembly object exists with id == used object count + 1;
   - external object references exist and parse.
3. External model:
   - object ids 1..N, no gaps;
   - per-object `pindex` / material index in 0..M-1;
   - watertight, winding consistent, finite volume;
   - total volume == width_mm * height_mm * 1.6 (for a full rectangle).
4. `Metadata/project_settings.config`:
   - `filament_settings_id` length == M;
   - `filament_colour` length == M;
   - `filament_type` length == M;
   - `filament_map_mode` present;
   - `enable_prime_tower` as intended;
   - `layer_height`, `nozzle_diameter`, `printer_settings_id` sane.
5. `Metadata/model_settings.config`:
   - object id == assembly id;
   - part ids 1..N;
   - every part has `extruder` in 1..M;
   - `face_count` metadata (if present) matches triangle counts;
   - `<assemble>` object id == assembly id, volume ids 0..N-1 (if present).
6. `Metadata/plate_1.json` (if present):
   - `filament_ids` length M;
   - `filament_colors` length M;
   - `bbox_all` matches the mesh bounds.
7. `Metadata/layer_config_ranges.xml`:
   - object id == 1 (first external object);
   - `min_z`/`max_z` match `colorLayers * layerHeight` and
     `(colorLayers + backingLayers) * layerHeight`;
   - backing range layer height 0.2.
8. `Metadata/slice_info.config` / CLI output:
   - after slicing, all intended filaments appear in the sliced result;
   - no "unknown filament" / "extruder out of range" errors.

### 5.2 Existing validators to reuse

- Topology / production extension:
  `/home/kai/src/lumina-wasm-kernel/neroued-wasm/test/validate_production_3mf.py`
- Watertight/volume for production external models:
  `/home/kai/src/lumina-wasm-kernel/fatcat-wasm/e2e/trimesh_production.py`
  (it needs expected vertices/triangles/volume; use `--expect-*` for new
  fixtures or relax the exact count check).
- Basic package:
  `/home/kai/src/lumina-wasm-kernel/mesh-prototype/scripts/validate_3mf.py`
- Generic trimesh (core only):
  `/home/kai/src/lumina-wasm-kernel/mesh-prototype/scripts/validate_with_trimesh.py`
- BambuStudio CLI (installed at `/usr/bin/bambu-studio`):
  ```bash
  mkdir -p /tmp/local-6c-slice
  bambu-studio --debug 1 --allow-newer-file --slice 0 \
    --outputdir /tmp/local-6c-slice \
    /path/to/local-6c.3mf
  ```
  The project already has the reference command in
  `scripts/verify_native_svg_slicer_outputs.py` (`_validation_command`).
  Run twice for determinism; inspect exit code, generated gcode/3mf, and log.

### 5.3 Test assets

- **6-color palette** (all PLA, white backing):
  - `拓竹/拓竹PLA Basic 玉石白 by昏惩` (255,255,255)
  - `拓竹/Bambu PLA Basic 红色` (254,61,54)
  - `拓竹/拓竹PLA Basic 黄色 by昏惩` (244,238,42)
  - `Bambu Lab/PLA Basic 蓝色` (35,73,177)
  - `拓竹/拓竹PLA Basic 拓竹绿 by昏惩` (15,171,90)
  - `拓竹/Bambu PLA Basic 黑色` (65,63,63)
- **8-color palette**: add
  - `拓竹/拓竹PLA Basic 青色 by昏惩` (0,134,214)
  - `拓竹/Bambu PLA Basic 品红` (254,54,162)
- **Image**: a deterministic 4:5 PNG with 6/8 large color patches made from
  the selected materials' `estimated_rgb`, so every material is exercised.
  Also run the existing lynx fixture for a natural image.
- **Archives**: `buildSelectedMaterials` already creates a zip from the
  offline catalog; for repeatable tests, generate `lumina_materials_6.zip`
  and `_8.zip` at test time from those directories. Do not commit large
  binaries to the repo; keep them in `.scratch/` or a temp dir.
- **Expected outputs**: save `local-6c-5l-120.3mf`,
  `local-8c-5l-120.3mf`, `local-8c-6l-120.3mf` and their validator JSON in
  a local scratch directory, not in git.

### 5.4 Expected failure modes to test

| Failure | Expected signal |
|---|---|
| 6 materials, 5 layers, all used | success; 6 filaments; assembly 7; parts 1..6; extruders 1..6 |
| 6 materials, one unused | success; 6 filaments; assembly 6; parts 1..5 compact; each part's `extruder` matches its palette slot (e.g. 2..6 if slot 1 is unused) |
| 8 materials, 5 layers | success; 8 filaments; assembly 9; parts 1..8 |
| 6 materials, 7 layers | success; exact 7-layer recipes |
| 8 materials, 6 layers | success; exact 6-layer recipes |
| 8 materials, 7 layers | app rejects with layer-cap issue before worker |
| 6 materials, 8 layers | app rejects with layer-cap issue before worker |
| Dynamic layer range (min<max) | app rejects; if forced, `buildMeshRecipes` throws "needs X layers" |
| Catalog build failure for 6/8 | clear "project catalog failed for N materials"; no saved 4-material fallback |
| Production metadata failure for 6/8 | hard error, no core 3MF download |
| Missing `plate_1.json` / `<assemble>` / `face_count` | Bambu CLI parse warning/error; decide whether to port wrapper metadata |
| 8 filaments on A1 mini / one AMS | generation succeeds; CLI or printer reports slot/AMS limit; expected hardware constraint |
| Duplicate material names | source_materials names disambiguated; no duplicate filament_settings_id |
| Missing estimated_rgb | actionable error or explicit fallback; do not silently paint white |
| Non-watertight mesh | trimesh/validator fails; do not claim success |

## 6. Phase 3: 8-color and larger fixed layer counts

### 6.1 8-color 5 layers

Implemented on `ykai55/feat/local-8-color`. Same code path as 6-color 5 layers;
only the capability table, UI strings, and tests differ. Validated:

- 8 `basematerials`, 8 `source_materials`, assembly 9, parts 1..8,
  extruders 1..8;
- 8-material palette with one unused material: assembly 8, parts 1..7,
  source_materials 8;
- preview uses the correct top-layer material for all 8;
- Bambu CLI with H2D / 2 AMS; the sliced G-code lists filaments 1–8 and every
  filament reports positive `main_used_g`.

A1 mini has one four-slot AMS. It can parse and slice an eight-filament file,
but it cannot feed eight slots without manual spool changes. This is a
hardware constraint; the generated 3MF remains valid.

### 6.2 6-color 6-7 layers and 8-color 6 layers

Implemented on `ykai55/feat/local-layer-ranges`. `LOCAL_MAX_COLOR_LAYERS` is now
4: 10, 6: 7, 8: 6, and both the local slider and the persisted-state clamp read
that table.

Measured with a fresh worker (warm HTTP cache), 120x150 mesh, 48 quantized
colors, a 48x60 mm rectangle and the offline six-/eight-PLA palettes:

| Case | Raw candidates | Retained rows | Catalog build | Pyodide heap growth | Total wall | Main-thread max gap |
|---|---:|---:|---:|---:|---:|---:|
| 6x6 | 46,656 | 16,186 | 565 ms | 53.9 MiB | 6.04 s | 101.8 ms |
| 6x7 | 279,936 | 49,754 | 788 ms | 79.8 MiB | 6.46 s | 101.2 ms |
| 8x6 | 262,144 | 101,016 | 786 ms | 79.4 MiB | 6.29 s | 101.5 ms |

`catalog_build_ms` and `heap_before_bytes` / `heap_after_bytes` come from the
pipeline worker. The main-thread gap is a 100 ms page heartbeat during the run;
around 101 ms is the timer floor itself, so the tab stayed responsive while
Pyodide built the catalog. Every case completed well inside the 15-minute run
timeout.

Checks passed:
- `buildMeshRecipes` returned exact 6- and 7-layer recipes;
- assembly id was 7 for 6x6/6x7 and 9 for 8x6, parts and extruders were 1..N;
- meshes were watertight with volumes 4,838.4 mm^3 (6 layers) and
  5,068.8 mm^3 (7 layers), matching the 1.68/1.76 mm full-rectangle stacks;
- BambuStudio CLI sliced every case, all configured filaments appeared in the
  G-code header and reported positive `main_used_g`, with the first layer at
  0.08 mm.

Regression checks on the same build: 4x5, 6x5 and 8x5 still generate
Production 3MFs with assembly ids 5/7/9, watertight 4,608 mm^3 meshes, all
configured filaments in the sliced G-code, and a 0.08 mm first layer.

Do not enable a 5..10 dynamic range. Fixed N only. If dynamic layer count is
wanted later, the mesh worker needs variable per-cell layer counts, or the
pipeline must force every selected candidate to exactly N layers.

### 6.3 Bounded exact extension to 6x8 / 8x7

Option A: raise `candidate_budget` from 1,048,576 to 2,097,152 in
`pipeline-worker.js` `buildProjectCatalog`. This exactly covers:
- 5x9 = 1,953,125
- 6x8 = 1,679,616
- 8x7 = 2,097,152

Measure:
- catalog build wall time;
- peak Pyodide heap;
- retained rows after dedup;
- WASM search time;
- whether the browser tab remains responsive.

If it passes, update the capability table:
- 5: 9
- 6: 8
- 8: 7

If it fails, keep the 6x7 / 8x6 caps and move to Phase 4. Do not lower the
budget in a way that changes existing 4-color results.

### 6.4 Sampling / pruning for 6x9+, 8x8+, 6x10+

The exact universe is not viable. Options, in order of least behavioral
change:

1. **Color-dedup before full Lab conversion.** The exact builder already
   dedups by packed RGB after prediction. A two-stage prune (coarse RGB grid,
   then exact) could cut peak memory, but must be proven not to drop colors
   that the exact builder would retain.
2. **Port `core/material_candidate_sampling.py` to the browser catalog
   builder.** It generates deterministic pinned uniform recipes + Sobol/RNG
   samples within a budget. This changes the candidate universe and therefore
   the best recipe for some targets. It must be validated against the backend
   solver on the same material set and image before being called correct.
3. **Precompute catalogs offline for common material sets.** Arbitrary
   user-selected materials make this limited, but the 82 offline profiles
   could have prebuilt 6/8 catalogs for common PLA sets. This trades disk for
   runtime and avoids Pyodide catalog build. It does not solve arbitrary
   imported materials.
4. **Persist catalogs in OPFS/IndexedDB.** The current cache is in-memory /
   Pyodide FS per worker lifetime. Persisting descriptor-hash-keyed arrays
   would make repeated 6/8 runs fast without changing correctness. This is a
   performance/caching feature, not a candidate-universe change.

Do not mix sampling with exactness claims. If sampling is adopted, document
that 6x9+ uses a bounded candidate set, and keep the exact path for 6x7 /
8x6.

## 7. Phase 4: performance and catalog optimization (after correctness)

Ordered by value/risk:

1. Measure the real 6x5 / 8x5 timings first. They are expected to be small;
   do not optimize before measuring.
2. Cache project catalogs across worker restarts (OPFS/IndexedDB) keyed by
   the existing `catalog_key` descriptor hash.
3. Reduce catalog build memory:
   - avoid the full 16.7M `seen` / `reaches_maximum` bool arrays for small
     candidate counts; size them to the actual packed range or use a hash set;
   - chunk `_predict_linear` and `np.unique` more aggressively;
   - release intermediate arrays before allocating the next layer.
4. Exact budget extension to 2,097,152 (6x8 / 8x7), if measurements allow.
5. Sampling/pruning for 6x9+ / 8x8+.
6. Precompute/ship catalogs for common offline 6/8 material sets.
7. Mesh/search performance for 240x300 high fidelity; keep 120x150 as the
   default for 6/8.
8. Do not optimize by changing the recipe order, backing padding, or
   `dynamic_order` mapping; those are correctness contracts covered by
   `integration-app/validation/verify_recipe_mapping.py`.

## 8. Printer / profile constraints

- Local path is BambuStudio only. OrcaSlicer is not local.
- Nozzle size is 0.4 mm in the current validated path; 0.2/0.6 are not part of
  the local gate.
- Build plate is whatever `settingsStore` resolves; `prepareLocalExport`
  builds `plate:<id>`.
- `mesh-worker.js` centers geometry on a hardcoded 256x256 bed. The 48x60 mm
  test model fits every supported printer, so this is not a 6/8 blocker, but
  large-format models on H2D/X1 will be off-center. Track separately.
- The FatCat Pyodide wheel contains full BambuStudio machine and filament
  profiles; the "A1 mini / PLA Basic" progress string is stale.
- Physical AMS slots are not modeled anywhere in the repo. A 3MF with 6/8
  filaments can be generated and parsed, but printing requires enough AMS
  slots or manual spool changes. Add a UI warning for >4 materials and test:
  - H2D (dual nozzle) with 2 AMS;
  - X1/P1 with 2 AMS;
  - A1 mini with 1 AMS (expected slot limit).
- The upstream writer can map one selected material to an external spool
  (`utils/fatcat_metadata.py::external_spool_filament_map`, written as
  `plate.filament_maps`). The local path never sets `filament_maps`. For 6/8
  on a printer that needs an external spool, this is unvalidated; port the
  mapping only if the CLI/printer tests require it.
- `enable_prime_tower = "0"` is current local behavior. With 6/8 colors,
  flush/bleed behavior is a print-quality question, not a file-correctness
  blocker. If the tower is enabled later, the local path must pass the real
  printer/nozzle/build-plate to the tower solver; the integration app's
  `vendor/fatcat/fatcat_compose.py` currently hardcodes
  `printer_id="bambu-a1-mini"` and `slicer="BambuStudio"` for tower
  placement. Do not copy that hardcode into the local path.

## 9. Recommended first implementation task

**Task: "Local 6-color, 5-layer vertical slice with correct production
mapping."**

One follow-up subagent, two commits:

1. **App gate + capability table**
   - Add `frontend/src/wasmLocal/localCapabilities.ts`.
   - Update `prepareLocalExport.ts`, `localState.ts`, `ActionBar.tsx`,
     `MaterialPickerDialog.tsx`, `BasicSettings.tsx`, translations.
   - Extend `prepareLocalExport.test.ts`.
   - Acceptance: 6 materials at 5 layers enables Generate; 8 materials still
     rejected with a clear Phase 3 message; 4-color baseline unchanged.

2. **Production facts mapping + 6/8 fail-closed**
   - Update `lumina-wasm-kernel/integration-app/mesh-worker.js`
     (`part_id` compact, `assembly_id = used + 1`, `materials` in facts).
   - Update `frontend/src/wasmLocal/localExport.ts`
     (`ProductionFacts`, full-palette `source_materials`, color mode, backing
     fallback, core-fallback rejection for >4).
   - Update `pipeline-worker.js` project-catalog failure message for non-4.
   - Add `localExport.test.ts`.
   - Sync with `node frontend/scripts/sync-wasm-local.mjs`.
   - Acceptance: 6-color 5-layer 3MF passes `validate_production_3mf.py`,
     `trimesh_production.py`, and BambuStudio `--slice 0`; metadata counts
     match the checks in section 5.

Do not change `catalog_builder.py`, `mesher.mjs`, `threemf.mjs` or the n3mf
WASM binary for this task. They are already generic; changing them expands
the review surface without addressing a known 6-color 5-layer blocker.

The first commit can land independently (UI unblocked but worker mapping not
yet fixed); do not ship the second without the first. If the subagent must
choose one, choose the mapping fix plus the app gate together, because a
6-color 3MF with a wrong assembly id is worse than a disabled button.

## 10. Open decisions for the user

1. **Exactness policy for larger layer counts.** Keep exact-only and cap at
   6x7 / 8x6, or allow a bounded exact 2M budget, or adopt sampling? The
   first slice does not need this decision.
2. **Printer policy.** Should local 6/8 generation warn or refuse when the
   selected printer has fewer than 6/8 AMS slots? The repo has no slot
   metadata; adding it is a separate device-profile task (P0-3).
3. **Material scope.** First slice uses PLA Basic offline profiles. Are PETG
   and mixed-material 6/8 palettes in scope for the first release, or a
   follow-up?
4. **Core fallback.** Should 4-color also fail closed when production metadata
   fails, or keep the current warning + core 3MF? The 6/8 path should fail
   closed regardless.

## 11. Current line anchors (commit 23226ef)

Use these only as a starting point; re-check after concurrent edits.

| File | Lines / symbols |
|---|---|
| `frontend/src/wasmLocal/prepareLocalExport.ts` | 15-19 constants; 100-107 layer clamp; 126-158 material/color/quantize/layer checks; 191-196 printer/slicer |
| `frontend/src/wasmLocal/localState.ts` | 20-41 color mode / quantize / layers / height / structure |
| `frontend/src/components/sections/ActionBar.tsx` | 199-210 local ready + hint |
| `frontend/src/components/ui/MaterialPickerDialog.tsx` | 415-423 local 4-material cap |
| `frontend/src/components/sections/BasicSettings.tsx` | 1514-1523 layer slider; 1543-1556 fixed 4-color block |
| `frontend/src/wasmLocal/localExport.ts` | 455-514 production request; 547-562 mesh handoff; 705-807 pipeline config |
| `lumina-wasm-kernel/integration-app/mesh-worker.js` | 293-309 production objects; 317-337 facts / assembly id |
| `lumina-wasm-kernel/integration-app/pipeline-worker.js` | 489-553 project catalog; 622-650 mesh recipes |
| `lumina-wasm-kernel/integration-app/catalog_builder.py` | 34-38 constants; 446-449 layer range; 472-480 budget check |
| `lumina-wasm-kernel/integration-app/vendor/fatcat/fatcat_compose.py` | 40-83 enrich model settings; 86-109 plate summary |
| `lumina-wasm-kernel/neroued-wasm/native/n3mf_wasm.cpp` | 269-283 assembly id |
| `lumina-wasm-kernel/neroued-wasm/upstream/src/opc.cpp` | 148-153 assembly id |

## 12. File reference index

Frontend:

- `frontend/src/wasmLocal/prepareLocalExport.ts`
- `frontend/src/wasmLocal/localExport.ts`
- `frontend/src/wasmLocal/localState.ts`
- `frontend/src/components/sections/ActionBar.tsx`
- `frontend/src/components/ui/MaterialPickerDialog.tsx`
- `frontend/src/components/sections/BasicSettings.tsx`
- `frontend/src/i18n/translations.ts`
- `frontend/src/wasmLocal/__tests__/prepareLocalExport.test.ts`
- `frontend/scripts/sync-wasm-local.mjs`

WASM kernel (source of truth for copied runtime):

- `lumina-wasm-kernel/integration-app/pipeline-worker.js`
- `lumina-wasm-kernel/integration-app/mesh-worker.js`
- `lumina-wasm-kernel/integration-app/catalog_builder.py`
- `lumina-wasm-kernel/integration-app/mesher.mjs`
- `lumina-wasm-kernel/integration-app/threemf.mjs`
- `lumina-wasm-kernel/integration-app/vendor/neroued/n3mf-client.mjs`
- `lumina-wasm-kernel/integration-app/vendor/fatcat/fatcat_compose.py`
- `lumina-wasm-kernel/neroued-wasm/native/n3mf_wasm.cpp`
- `lumina-wasm-kernel/neroued-wasm/upstream/src/opc.cpp`

Backend / metadata reference:

- `utils/fatcat_metadata.py`
- `utils/bambu_3mf_writer.py`
- `tests/test_fatcat_b4_export_integration.py`
- `tests/test_fatcat_b73_matrix_integration.py`
- `core/material_candidate_sampling.py`

Validation:

- `lumina-wasm-kernel/neroued-wasm/test/validate_production_3mf.py`
- `lumina-wasm-kernel/fatcat-wasm/e2e/trimesh_production.py`
- `lumina-wasm-kernel/mesh-prototype/scripts/validate_3mf.py`
- `lumina-wasm-kernel/mesh-prototype/scripts/validate_with_trimesh.py`
- `scripts/verify_native_svg_slicer_outputs.py`
- `/usr/bin/bambu-studio`
