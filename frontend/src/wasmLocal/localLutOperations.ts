/*
 * Browser-local LUT management through the shared Python implementation.
 *
 * Merge, compare, info and details all run in the Pyodide pipeline worker
 * through `utils/lut_manager.py`, `core/lut_merger.py` and
 * `core/lut_details`. This module only moves IndexedDB bytes and the resulting
 * response shapes.
 */

import type {
  CompareResponse,
  LutDetailsResponse,
  LutInfoResponse,
  MergeResponse,
} from "../api/types";
import { requestLocalLutOperation } from "./localExport";
import { LocalLutError } from "./localLutTypes";
import { getLocalLutFile } from "./localLutStorage";

export interface LocalLutMergeResult {
  response: MergeResponse;
  bytes: Uint8Array;
  fileName: string;
  format: string;
}

export interface LocalLutSmokeResult {
  colormath_version: string;
  networkx_version: string;
  delta_e_red_blue: number;
  merged_rows: number;
  merged_layers: number;
  total_before: number;
  total_after: number;
  similar_removed: number;
}

function operationError(raw: Record<string, unknown>, fallback: string): LocalLutError {
  const message =
    typeof raw.message === "string" && raw.message.trim()
      ? raw.message
      : fallback;
  return new LocalLutError("read-failed", message);
}

async function loadOperationFile(entryId: string): Promise<{
  fileName: string;
  bytes: ArrayBuffer;
}> {
  const stored = await getLocalLutFile(entryId);
  if (!stored) {
    throw new LocalLutError(
      "storage-failed",
      "This local LUT is no longer in the library",
    );
  }
  return { fileName: stored.entry.fileName, bytes: stored.bytes };
}

export async function fetchLocalLutInfo(entryId: string): Promise<LutInfoResponse> {
  const file = await loadOperationFile(entryId);
  const { result } = await requestLocalLutOperation("info", [file]);
  if (result.ok !== true) {
    throw operationError(result, "The local LUT info could not be read");
  }
  return result.info as LutInfoResponse;
}

export async function mergeLocalLuts(options: {
  primaryId: string;
  secondaryIds: string[];
  dedupThreshold: number;
  sourceNames: string[];
}): Promise<LocalLutMergeResult> {
  const ids = [options.primaryId, ...options.secondaryIds];
  const files = await Promise.all(ids.map((id) => loadOperationFile(id)));
  const { result, fileBytes } = await requestLocalLutOperation("merge", files, {
    primary_index: 0,
    secondary_indices: options.secondaryIds.map((_, index) => index + 1),
    dedup_threshold: options.dedupThreshold,
    source_names: options.sourceNames,
  });
  if (result.ok !== true || !fileBytes) {
    throw operationError(result, "The local LUT merge did not produce a file");
  }
  const response = result.response as MergeResponse;
  return {
    response,
    bytes: fileBytes,
    fileName: response.filename,
    format: typeof result.file_format === "string" ? result.file_format : "npz",
  };
}

export async function compareLocalLuts(options: {
  idA: string;
  idB: string;
  nameA: string;
  nameB: string;
  topN?: number;
}): Promise<CompareResponse> {
  const files = await Promise.all([
    loadOperationFile(options.idA),
    loadOperationFile(options.idB),
  ]);
  const { result } = await requestLocalLutOperation("compare", files, {
    top_n: options.topN ?? 10,
    name_a: options.nameA,
    name_b: options.nameB,
  });
  if (result.ok !== true) {
    throw operationError(result, "The local LUT comparison failed");
  }
  return result.response as CompareResponse;
}

export async function fetchLocalLutDetails(
  entryId: string,
  displayName: string,
): Promise<LutDetailsResponse> {
  const file = await loadOperationFile(entryId);
  const { result } = await requestLocalLutOperation("details", [file], {
    display_name: displayName,
  });
  if (result.ok !== true) {
    throw operationError(result, "The local LUT details could not be read");
  }
  return result.detail as LutDetailsResponse;
}

/** Dependency and merger smoke check used by the offline runtime verification. */
export async function runLocalLutSmoke(): Promise<LocalLutSmokeResult> {
  const { result } = await requestLocalLutOperation("smoke", []);
  if (result.ok !== true) {
    throw operationError(result, "The local LUT dependency smoke test failed");
  }
  return result as unknown as LocalLutSmokeResult;
}
