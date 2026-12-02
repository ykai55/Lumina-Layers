/*
 * Bridge resources for browser-local preview sessions.
 *
 * The existing `/api/convert/preview` route returns the real 2D preview plus
 * the session that the GLB status route and layer-image route use. The route
 * needs the same project resources the desktop page uploads, so this module
 * resolves the selected material archive as `project_materials`, or reads
 * original IndexedDB LUT bytes for project checkpoints. The preview action
 * stages a local LUT through the existing LUT upload route and passes the
 * resolved name; raw LUT bytes are not a valid `project_lut` package. This
 * module does not call any route itself and has no preview logic.
 */

import type { ConverterState } from "../stores/converter/types";
import { boundProjectResources } from "../stores/converter/project";
import { listLocalLutCatalog } from "./localLutCatalog";
import { getLocalLutFile } from "./localLutStorage";

export interface LocalBridgePreviewResources {
  lut: File | null;
  materials: File | null;
}

/** Read an IndexedDB LUT by the display name used in project checkpoints. */
export async function readLocalProjectLut(name: string): Promise<File | null> {
  const match = (await listLocalLutCatalog()).find(
    (entry) => entry.displayName === name,
  );
  if (!match) return null;
  const stored = await getLocalLutFile(match.entry.id);
  if (!stored) return null;
  return new File([stored.bytes], stored.entry.fileName, {
    type: "application/octet-stream",
  });
}

/** Resolve the resource files the existing preview route expects. */
export async function resolveLocalBridgePreviewResources(
  state: ConverterState,
  { includeLocalLut = true }: { includeLocalLut?: boolean } = {},
): Promise<LocalBridgePreviewResources> {
  const bound = boundProjectResources(state);
  if (bound.lut || bound.materials) {
    return { lut: bound.lut, materials: bound.materials };
  }
  if (state.source_version === "material") {
    if (!state.selectedMaterialDirNames.length) {
      return { lut: null, materials: null };
    }
    const { buildSelectedMaterialArchive } = await import("./localMaterials");
    const archive = await buildSelectedMaterialArchive(state);
    return {
      lut: null,
      materials: new File([archive.bytes], archive.filename, {
        type: "application/zip",
      }),
    };
  }
  if (
    !includeLocalLut ||
    state.source_version !== "legacy" ||
    !state.localLutId
  ) {
    return { lut: null, materials: null };
  }
  const stored = await getLocalLutFile(state.localLutId);
  if (!stored) {
    return { lut: null, materials: null };
  }
  return {
    lut: new File([stored.bytes], stored.entry.fileName, {
      type: "application/octet-stream",
    }),
    materials: null,
  };
}
