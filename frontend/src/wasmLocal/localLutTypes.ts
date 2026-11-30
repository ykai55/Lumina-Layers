/*
 * Shared types and browser-facing constants for the local LUT library.
 *
 * Parsing and recipe reconstruction live in the shared Python LUT manager and
 * run through the Pyodide bridge. This module only keeps the stable error codes
 * and the small metadata shape the library UI needs.
 */

export type LocalLutFormat = "json" | "npy" | "npz" | "msgpack";

export const MAX_LOCAL_LUT_BYTES = 64 * 1024 * 1024;

/** Color layers the local mesh path prints for a standard LUT source. */
export const LOCAL_LUT_COLOR_LAYERS = 5;

/** 5-Color Extended adds one viewing-surface layer to the standard stack. */
export const LOCAL_FIVE_COLOR_LAYERS = 6;

export type LocalLutErrorCode =
  | "unsupported-format"
  | "file-too-large"
  | "read-failed"
  | "invalid-json"
  | "invalid-json-entries"
  | "invalid-npy"
  | "npy-order"
  | "npy-dtype"
  | "invalid-npz"
  | "npz-missing-rgb"
  | "lut-mode-unsupported"
  | "lut-layer-count"
  | "lut-table-unsupported"
  | "lut-recipes-missing"
  | "lut-recipe-width"
  | "lut-recipe-member"
  | "lut-layer-order"
  | "lut-palette"
  | "lut-empty"
  | "lut-not-found"
  | "storage-unavailable"
  | "storage-failed"
  | "quota-exceeded";

export const LOCAL_LUT_ERROR_KEYS: Record<LocalLutErrorCode, string> = {
  "unsupported-format": "local_lut_error_unsupported_format",
  "file-too-large": "local_lut_error_too_large",
  "read-failed": "local_lut_error_read",
  "invalid-json": "local_lut_error_invalid_json",
  "invalid-json-entries": "local_lut_error_invalid_json_entries",
  "invalid-npy": "local_lut_error_invalid_npy",
  "npy-order": "local_lut_error_npy_order",
  "npy-dtype": "local_lut_error_npy_dtype",
  "invalid-npz": "local_lut_error_invalid_npz",
  "npz-missing-rgb": "local_lut_error_invalid_npz",
  "lut-mode-unsupported": "local_lut_error_unsupported_mode",
  "lut-layer-count": "local_lut_error_invalid_lut",
  "lut-table-unsupported": "local_lut_error_invalid_lut",
  "lut-recipes-missing": "local_lut_error_invalid_lut",
  "lut-recipe-width": "local_lut_error_invalid_lut",
  "lut-recipe-member": "local_lut_error_invalid_lut",
  "lut-layer-order": "local_lut_error_invalid_lut",
  "lut-palette": "local_lut_error_invalid_lut",
  "lut-empty": "local_lut_error_invalid_lut",
  "lut-not-found": "local_lut_error_not_found",
  "storage-unavailable": "local_lut_error_storage",
  "storage-failed": "local_lut_error_storage",
  "quota-exceeded": "local_lut_error_storage",
};

export function localLutErrorCode(
  value: unknown,
  fallback: LocalLutErrorCode = "read-failed",
): LocalLutErrorCode {
  return typeof value === "string" && value in LOCAL_LUT_ERROR_KEYS
    ? (value as LocalLutErrorCode)
    : fallback;
}

export class LocalLutError extends Error {
  readonly code: LocalLutErrorCode;

  constructor(code: LocalLutErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    if (options?.cause !== undefined) this.cause = options.cause;
    this.name = "LocalLutError";
    this.code = code;
  }
}

export interface LocalLutPaletteEntry {
  color: string;
  material: string;
  hexColor: string | null;
  colorName: string | null;
}

export interface LocalLutMetadata {
  name: string;
  format: LocalLutFormat;
  colorMode: string;
  channelCount: number | null;
  colorCount: number;
  palette: LocalLutPaletteEntry[];
  swatches: string[];
  baseChannelIndex: number;
  rowCount: number;
  layerCount: number;
  droppedRows: number;
  channelRemap: number[];
  layerOrder: string;
  slotNames: string[];
  slotColors: string[];
  backingIndex: number;
}

export interface LocalLutRuntime extends LocalLutMetadata {
  fileName: string;
  /** Digest of the raw bytes and filename; keys the worker's matcher cache. */
  handle: string;
  /** Flat row-major RGB triples, N * 3 bytes. */
  rgb: Uint8Array;
  /** Flat row-major Top2Bottom recipes, N * layerCount int32 values. */
  stacks: Int32Array;
}

/** Material channels for a color mode, or null when the mode is not discrete. */
export function localLutChannelCount(colorMode: string): number | null {
  const mode = colorMode.trim();
  if (mode.startsWith("BW")) return 2;
  if (mode.startsWith("4-Color")) return 4;
  if (mode.startsWith("5-Color")) return 5;
  if (mode.startsWith("6-Color")) return 6;
  if (mode.startsWith("8-Color")) return 8;
  return null;
}

/** Color layers a supported local LUT mode prints. */
export function localLutColorLayers(colorMode: string): number {
  return colorMode.trim().startsWith("5-Color")
    ? LOCAL_FIVE_COLOR_LAYERS
    : LOCAL_LUT_COLOR_LAYERS;
}

/** True when the local LUT mesh path can apply this color mode. */
export function localLutSupportsColorMode(colorMode: string): boolean {
  const count = localLutChannelCount(colorMode);
  return count === 4 || count === 5 || count === 6 || count === 8;
}
