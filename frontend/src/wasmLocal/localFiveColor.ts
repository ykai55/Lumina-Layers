/*
 * Browser-local five-color query bridge.
 *
 * The worker runs the shared `core/five_color_combination.py` engine against
 * the bytes stored for the selected local LUT. This module only resolves the
 * IndexedDB entry, caches the worker's content handle and maps the response
 * payloads to the existing API types.
 */

import type {
  BaseColorsResponse,
  FiveColorMatchResponse,
  FiveColorQueryResponse,
} from "../api/types";
import {
  requestLocalLutOperation,
  type LocalLutOperationFile,
  type LocalLutOperationResponse,
} from "./localExport";
import {
  listLocalLutCatalog,
  type LocalLutCatalogEntry,
} from "./localLutCatalog";
import { getLocalLutFile } from "./localLutStorage";
import { LocalLutError, localLutErrorCode } from "./localLutTypes";

export interface LocalFiveColorLutOption {
  id: string;
  name: string;
  colorMode: string;
}

export interface LocalFiveColorSwatchResult {
  bytes: Uint8Array;
  previewUrl: string | null;
  recipeCount: number;
  message: string;
}

type LocalFiveColorOperation =
  | "five-base"
  | "five-query"
  | "five-match"
  | "five-swatch";

type LocalFiveColorRunner = (
  op: LocalFiveColorOperation,
  file: LocalLutOperationFile,
  options: Record<string, unknown>,
) => Promise<LocalLutOperationResponse>;

const defaultRunner: LocalFiveColorRunner = (op, file, options) =>
  requestLocalLutOperation(op, [file], options);

let runner: LocalFiveColorRunner = defaultRunner;
const handles = new Map<string, string>();

/** Test seam: replace the worker-backed runner with a Python fixture runner. */
export function setLocalFiveColorRunnerForTests(
  next: LocalFiveColorRunner | null,
): void {
  runner = next ?? defaultRunner;
}

export function resetLocalFiveColorCacheForTests(): void {
  handles.clear();
}

/** List the local LUT display names for the existing five-color dropdown. */
export async function listLocalFiveColorLuts(): Promise<LocalFiveColorLutOption[]> {
  const catalog = await listLocalLutCatalog();
  return catalog.map(({ entry, displayName }) => ({
    id: entry.id,
    name: displayName,
    colorMode: entry.colorMode,
  }));
}

function operationError(raw: Record<string, unknown>, fallback: string): LocalLutError {
  const message =
    typeof raw.message === "string" && raw.message.trim()
      ? raw.message
      : fallback;
  return new LocalLutError(localLutErrorCode(raw.code), message);
}

async function resolveEntry(lutName: string): Promise<LocalLutCatalogEntry> {
  const catalog = await listLocalLutCatalog();
  const match = catalog.find((candidate) => candidate.displayName === lutName);
  if (!match) {
    throw new LocalLutError(
      "lut-not-found",
      "The selected LUT is no longer in the browser-local library",
    );
  }
  return match;
}

async function loadFile(lutName: string): Promise<{
  entry: LocalLutCatalogEntry;
  file: LocalLutOperationFile;
}> {
  const entry = await resolveEntry(lutName);
  const stored = await getLocalLutFile(entry.entry.id);
  if (!stored) {
    throw new LocalLutError(
      "lut-not-found",
      "The selected LUT is no longer in the browser-local library",
    );
  }
  return {
    entry,
    file: { fileName: stored.entry.fileName, bytes: stored.bytes },
  };
}

async function runFiveColor(
  op: LocalFiveColorOperation,
  lutName: string,
  options: Record<string, unknown>,
): Promise<{ result: Record<string, unknown>; fileBytes: Uint8Array | null }> {
  const { entry, file } = await loadFile(lutName);
  const { result, fileBytes } = await runner(op, file, {
    ...options,
    display_name: entry.displayName,
    handle: handles.get(entry.entry.id) ?? null,
  });
  if (result.ok !== true) {
    throw operationError(result, "The local five-color operation failed");
  }
  if (typeof result.handle === "string" && result.handle) {
    handles.set(entry.entry.id, result.handle);
  }
  return { result, fileBytes };
}

function responsePayload<T>(result: Record<string, unknown>): T {
  const response = result.response;
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new LocalLutError("read-failed", "The local five-color response is missing");
  }
  return response as T;
}

export async function fetchLocalBaseColors(lutName: string): Promise<BaseColorsResponse> {
  const { result } = await runFiveColor("five-base", lutName, {});
  const base = result.base;
  if (!base || typeof base !== "object" || Array.isArray(base)) {
    throw new LocalLutError("read-failed", "The local five-color palette is missing");
  }
  return base as BaseColorsResponse;
}

export async function queryLocalFiveColor(request: {
  lut_name: string;
  selected_indices: number[];
}): Promise<FiveColorQueryResponse> {
  const { result } = await runFiveColor("five-query", request.lut_name, {
    selected_indices: request.selected_indices,
  });
  return responsePayload<FiveColorQueryResponse>(result);
}

export async function matchLocalFiveColorByHex(request: {
  lut_name: string;
  target_hex: string;
  neighborhood_radius?: number;
}): Promise<FiveColorMatchResponse> {
  const { result } = await runFiveColor("five-match", request.lut_name, {
    target_hex: request.target_hex,
    neighborhood_radius: request.neighborhood_radius ?? 2,
  });
  return responsePayload<FiveColorMatchResponse>(result);
}

export async function generateLocalRecipeSwatch(request: {
  lut_name: string;
  recipes: Array<{
    selected_indices: number[];
    result_hex: string;
    base_color_names: string[];
    base_color_hexes: string[];
  }>;
  block_size_mm: number;
  gap_mm: number;
  cols: number;
  structure_mode: string;
}): Promise<LocalFiveColorSwatchResult> {
  const { result, fileBytes } = await runFiveColor("five-swatch", request.lut_name, {
    recipes: request.recipes.map((recipe) => ({
      selected_indices: recipe.selected_indices,
      result_hex: recipe.result_hex,
    })),
    block_size_mm: request.block_size_mm,
    gap_mm: request.gap_mm,
    cols: request.cols,
    structure_mode: request.structure_mode,
  });
  if (!fileBytes) {
    throw new LocalLutError("read-failed", "The local swatch export produced no file");
  }
  const response = responsePayload<{
    message?: unknown;
    preview_data_url?: unknown;
    recipe_count?: unknown;
  }>(result);
  return {
    bytes: fileBytes,
    previewUrl:
      typeof response.preview_data_url === "string" && response.preview_data_url
        ? response.preview_data_url
        : null,
    recipeCount:
      typeof response.recipe_count === "number" ? response.recipe_count : request.recipes.length,
    message:
      typeof response.message === "string" && response.message
        ? response.message
        : "Generated local recipe swatch",
  };
}
