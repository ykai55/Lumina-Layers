/*
 * Stage a browser-local LUT into the generic bridge.
 *
 * Five-color routes resolve LUTs by their normal display name from the
 * backend LUT store. A LUT imported into the browser lives only in IndexedDB,
 * so this helper uploads its original bytes through the existing LUT upload
 * route and returns the backend display name. No five-color or writer logic is
 * copied here; the routes see the same files they see on the server.
 */

import { uploadLut } from "../api/converter";
import { listLocalLutCatalog } from "./localLutCatalog";
import { getLocalLutFile } from "./localLutStorage";
import { LocalLutError } from "./localLutTypes";

const bridgeLutNames = new Map<string, string>();

function bridgeFileName(id: string, fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const extension = dot > 0 ? fileName.slice(dot) : "";
  return `${stem}-${id.slice(0, 8)}${extension}`;
}

/** Upload one IndexedDB LUT through `/api/lut/upload` and return its name. */
export async function ensureLocalLutInBridge(displayName: string): Promise<string> {
  const catalog = await listLocalLutCatalog();
  const match = catalog.find((entry) => entry.displayName === displayName);
  if (!match) {
    throw new LocalLutError(
      "lut-not-found",
      "The selected LUT is no longer in the browser-local library",
    );
  }
  const cached = bridgeLutNames.get(match.entry.id);
  if (cached) return cached;
  const stored = await getLocalLutFile(match.entry.id);
  if (!stored) {
    throw new LocalLutError(
      "lut-not-found",
      "The selected LUT is no longer in the browser-local library",
    );
  }
  const uploaded = await uploadLut(
    new File([stored.bytes], bridgeFileName(match.entry.id, match.entry.fileName), {
      type: "application/octet-stream",
    }),
  );
  bridgeLutNames.set(match.entry.id, uploaded.name);
  return uploaded.name;
}

/** Test helper: drop cached backend names without touching IndexedDB. */
export function resetLocalBridgeLutCacheForTests(): void {
  bridgeLutNames.clear();
}
