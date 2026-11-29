/*
 * Thin main-thread bridge to the Pyodide LUT loader.
 *
 * The worker only transports bytes and typed arrays. Parsing, color-mode
 * canonicalization and recipe reconstruction all run in the shared Python
 * `LUTManager`; this module translates the metadata into the library's UI
 * contract and validates the returned table sizes.
 */

import { requestLocalLutBridge } from "./localExport";
import {
  LocalLutError,
  type LocalLutErrorCode,
  type LocalLutFormat,
  type LocalLutMetadata,
  type LocalLutPaletteEntry,
  type LocalLutRuntime,
} from "./localLutTypes";

export interface LocalLutBridgeOptions {
  requireRuntime?: boolean;
  expectedColorMode?: string;
}

interface RawPaletteEntry {
  color?: unknown;
  material?: unknown;
  hexColor?: unknown;
  colorName?: unknown;
}

interface RawLocalLutResult {
  ok?: unknown;
  code?: unknown;
  message?: unknown;
  name?: unknown;
  format?: unknown;
  color_mode?: unknown;
  channel_count?: unknown;
  color_count?: unknown;
  row_count?: unknown;
  layer_count?: unknown;
  palette?: unknown;
  swatches?: unknown;
  base_channel_index?: unknown;
  slot_names?: unknown;
  slot_colors?: unknown;
  backing_index?: unknown;
  dropped_rows?: unknown;
  channel_remap?: unknown;
  layer_order?: unknown;
  handle?: unknown;
  rgb?: unknown;
  stacks?: unknown;
}

type LocalLutBridgeRunner = (
  fileName: string,
  bytes: ArrayBuffer,
  requireRuntime: boolean,
) => Promise<RawLocalLutResult>;

const defaultRunner: LocalLutBridgeRunner = (fileName, bytes, requireRuntime) =>
  requestLocalLutBridge(fileName, bytes, requireRuntime);

let runner: LocalLutBridgeRunner = defaultRunner;

/** Test seam: replace the worker-backed runner with a Python fixture runner. */
export function setLocalLutBridgeRunnerForTests(
  next: LocalLutBridgeRunner | null,
): void {
  runner = next ?? defaultRunner;
}

function errorCode(value: unknown): LocalLutErrorCode {
  const code = typeof value === "string" ? value : "";
  if (
    code === "unsupported-format" ||
    code === "file-too-large" ||
    code === "read-failed" ||
    code === "invalid-json" ||
    code === "invalid-json-entries" ||
    code === "invalid-npy" ||
    code === "npy-order" ||
    code === "npy-dtype" ||
    code === "invalid-npz" ||
    code === "npz-missing-rgb" ||
    code === "lut-mode-unsupported" ||
    code === "lut-layer-count" ||
    code === "lut-table-unsupported" ||
    code === "lut-recipes-missing" ||
    code === "lut-recipe-width" ||
    code === "lut-recipe-member" ||
    code === "lut-layer-order" ||
    code === "lut-palette" ||
    code === "lut-empty"
  ) {
    return code;
  }
  return "read-failed";
}

function formatOf(value: unknown, fileName: string): LocalLutFormat {
  if (value === "json" || value === "npy" || value === "npz" || value === "msgpack") {
    return value;
  }
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "json" || extension === "npy" || extension === "npz" || extension === "msgpack") {
    return extension;
  }
  return "npy";
}

function paletteOf(value: unknown): LocalLutPaletteEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: LocalLutPaletteEntry[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const entry = raw as RawPaletteEntry;
    if (typeof entry.color !== "string" || !entry.color.trim()) continue;
    entries.push({
      color: entry.color.trim(),
      material:
        typeof entry.material === "string" && entry.material.trim()
          ? entry.material.trim()
          : "PLA Basic",
      hexColor: typeof entry.hexColor === "string" ? entry.hexColor : null,
      colorName:
        typeof entry.colorName === "string" && entry.colorName.trim()
          ? entry.colorName.trim()
          : null,
    });
  }
  return entries;
}

function stringsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function numbersOf(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item));
}

function metadataOf(
  raw: RawLocalLutResult,
  fileName: string,
): LocalLutMetadata {
  const channelCount =
    typeof raw.channel_count === "number" && Number.isFinite(raw.channel_count)
      ? raw.channel_count
      : null;
  return {
    name:
      typeof raw.name === "string" && raw.name.trim()
        ? raw.name.trim()
        : fileName.replace(/\.[^.]+$/, "") || "local-lut",
    format: formatOf(raw.format, fileName),
    colorMode: typeof raw.color_mode === "string" ? raw.color_mode : "",
    channelCount,
    colorCount: Math.max(0, Number(raw.color_count) || 0),
    palette: paletteOf(raw.palette),
    swatches: stringsOf(raw.swatches),
    baseChannelIndex: Math.max(0, Number(raw.base_channel_index) || 0),
    rowCount: Math.max(0, Number(raw.row_count) || 0),
    layerCount: Math.max(0, Number(raw.layer_count) || 0),
    droppedRows: Math.max(0, Number(raw.dropped_rows) || 0),
    channelRemap: numbersOf(raw.channel_remap),
    layerOrder:
      typeof raw.layer_order === "string" && raw.layer_order
        ? raw.layer_order
        : "Top2Bottom",
    slotNames: stringsOf(raw.slot_names),
    slotColors: stringsOf(raw.slot_colors),
    backingIndex: Math.max(0, Number(raw.backing_index) || 0),
  };
}

async function loadRaw(
  fileName: string,
  input: ArrayBuffer | Uint8Array,
  requireRuntime: boolean,
): Promise<{ metadata: LocalLutMetadata; raw: RawLocalLutResult }> {
  const bytes =
    input instanceof Uint8Array
      ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
      : input.slice(0);
  const raw = await runner(fileName, bytes, requireRuntime);
  if (!raw || raw.ok !== true) {
    throw new LocalLutError(
      errorCode(raw?.code),
      typeof raw?.message === "string" ? raw.message : "LUT could not be loaded",
    );
  }
  return { metadata: metadataOf(raw, fileName), raw };
}

/** Read library metadata without requiring printable recipes. */
export async function loadLocalLutMetadata(
  fileName: string,
  input: ArrayBuffer | Uint8Array,
): Promise<LocalLutMetadata> {
  const { metadata } = await loadRaw(fileName, input, false);
  return metadata;
}

/** Read the complete runtime contract used by local generation. */
export async function loadLocalLutRuntime(
  fileName: string,
  input: ArrayBuffer | Uint8Array,
  options: LocalLutBridgeOptions = {},
): Promise<LocalLutRuntime> {
  const { metadata, raw } = await loadRaw(fileName, input, true);
  if (
    options.expectedColorMode &&
    metadata.colorMode !== options.expectedColorMode
  ) {
    throw new LocalLutError(
      "lut-table-unsupported",
      `LUT bytes report ${metadata.colorMode}, but the selected source expects ${options.expectedColorMode}`,
    );
  }
  if (typeof raw.handle !== "string" || !raw.handle.trim()) {
    throw new LocalLutError(
      "lut-table-unsupported",
      "The LUT bridge returned no matcher handle",
    );
  }
  if (!(raw.rgb instanceof Uint8Array) || !(raw.stacks instanceof Int32Array)) {
    throw new LocalLutError(
      "lut-table-unsupported",
      "The LUT bridge returned no RGB or recipe table",
    );
  }
  if (
    raw.rgb.byteLength !== metadata.rowCount * 3 ||
    raw.stacks.length !== metadata.rowCount * metadata.layerCount
  ) {
    throw new LocalLutError(
      "lut-table-unsupported",
      "The LUT bridge returned inconsistent RGB or recipe lengths",
    );
  }
  if (metadata.slotNames.length !== metadata.slotColors.length) {
    throw new LocalLutError(
      "lut-palette",
      "The LUT bridge returned mismatched slot names and colors",
    );
  }
  return {
    ...metadata,
    fileName,
    handle: raw.handle.trim(),
    rgb: raw.rgb,
    stacks: raw.stacks,
  };
}
