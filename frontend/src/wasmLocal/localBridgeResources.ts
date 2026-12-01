/*
 * Bridge resources for browser-local preview sessions.
 *
 * The converter's local preview path runs the pipeline worker directly and
 * does not have a backend session. Routes that need a session, such as puzzle
 * generation, still use the existing `/api/convert/preview` bridge. A LUT that
 * lives only in the IndexedDB library has no project file yet, so this module
 * reads its original bytes and gives the existing route the normal
 * `project_lut` upload. It does not call any route itself and has no puzzle
 * logic.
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
): Promise<LocalBridgePreviewResources> {
  const bound = boundProjectResources(state);
  if (bound.lut || bound.materials) {
    return { lut: bound.lut, materials: bound.materials };
  }
  if (state.source_version !== "legacy" || !state.localLutId) {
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
