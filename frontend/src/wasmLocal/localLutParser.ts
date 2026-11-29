/*
 * Parse LUT files entirely in the browser.
 *
 * The local library keeps the original bytes in IndexedDB. This module only
 * derives the metadata the library needs to list and inspect an import:
 * color mode, material channel count, color count, palette and a few swatches.
 * LUT apply lives in `localLutApply`; five-color lookup is not part of this
 * slice.
 */

import { unzipSync } from "fflate";

export type LocalLutFormat = "json" | "npy" | "npz";

export type LocalLutErrorCode =
  | "unsupported-format"
  | "msgpack-unsupported"
  | "file-too-large"
  | "read-failed"
  | "invalid-json"
  | "invalid-json-entries"
  | "invalid-npy"
  | "npy-order"
  | "npy-dtype"
  | "invalid-npz"
  | "npz-missing-rgb"
  | "storage-unavailable"
  | "storage-failed"
  | "quota-exceeded";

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

export interface ParsedLocalLut {
  name: string;
  format: LocalLutFormat;
  colorMode: string;
  channelCount: number | null;
  colorCount: number;
  palette: LocalLutPaletteEntry[];
  swatches: string[];
}

export const MAX_LOCAL_LUT_BYTES = 64 * 1024 * 1024;
const MAX_SWATCHES = 12;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fileExtension = (fileName: string): string => {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot).toLowerCase();
};

const fileStem = (fileName: string): string => {
  const dot = fileName.lastIndexOf(".");
  const stem = dot < 0 ? fileName : fileName.slice(0, dot);
  return stem.trim() || "local-lut";
};

function normalizeHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const raw = match[1].toLowerCase();
  const expanded =
    raw.length === 3
      ? raw
          .split("")
          .map((part) => part + part)
          .join("")
      : raw;
  return `#${expanded}`;
}

function hexFromRgb(rgb: readonly number[]): string {
  const channel = (value: number): string =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(rgb[0])}${channel(rgb[1])}${channel(rgb[2])}`;
}

function rgbFromEntry(entry: unknown): [number, number, number] | null {
  if (!isRecord(entry)) return null;
  const rgb = entry.rgb;
  if (Array.isArray(rgb) && rgb.length >= 3) {
    const values = rgb.slice(0, 3).map((value) =>
      typeof value === "number" && Number.isFinite(value) ? value : null,
    );
    if (values.every((value): value is number => value !== null)) {
      return values as [number, number, number];
    }
  }
  const hex = normalizeHex(entry.hex);
  if (hex) {
    return [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ];
  }
  return null;
}

function hasUsableLab(entry: unknown): boolean {
  if (!isRecord(entry) || !Array.isArray(entry.lab) || entry.lab.length < 3) {
    return false;
  }
  return entry.lab
    .slice(0, 3)
    .every(
      (value) => typeof value === "number" && Number.isFinite(value),
    );
}

function isUsableColorEntry(entry: unknown): boolean {
  return rgbFromEntry(entry) !== null || hasUsableLab(entry);
}

function parsePalette(raw: unknown): LocalLutPaletteEntry[] {
  const entries: LocalLutPaletteEntry[] = [];
  const add = (
    color: unknown,
    material: unknown,
    hexColor: unknown,
    colorName: unknown,
  ): void => {
    if (typeof color !== "string" || !color.trim()) return;
    entries.push({
      color: color.trim(),
      material:
        typeof material === "string" && material.trim()
          ? material.trim()
          : "PLA Basic",
      hexColor: normalizeHex(hexColor),
      colorName:
        typeof colorName === "string" && colorName.trim()
          ? colorName.trim()
          : null,
    });
  };

  if (isRecord(raw)) {
    for (const [color, value] of Object.entries(raw)) {
      const props = isRecord(value) ? value : {};
      add(color, props.material, props.hex_color, props.color_name);
    }
  } else if (Array.isArray(raw)) {
    for (const value of raw) {
      if (!isRecord(value)) continue;
      add(value.color, value.material, value.hex_color, value.color_name);
    }
  }
  return entries;
}

function colorNames(palette: LocalLutPaletteEntry[]): string[] {
  return palette.map((entry) => entry.color.toLowerCase());
}

function detectVariant(palette: LocalLutPaletteEntry[]): "RYBW" | "CMYW" | null {
  const names = colorNames(palette);
  if (names.some((name) => name.includes("red") || name.includes("blue"))) {
    return "RYBW";
  }
  if (names.some((name) => name.includes("cyan") || name.includes("magenta"))) {
    return "CMYW";
  }
  return null;
}

/** Match the backend's stored color-mode aliases, including palette variants. */
function canonicalizeStoredMode(
  value: string,
  palette: LocalLutPaletteEntry[],
): string {
  const trimmed = value.trim();
  const key = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!key) return trimmed;
  if (key === "cmyw") return "4-Color (CMYW)";
  if (key === "rybw") return "4-Color (RYBW)";
  if (key === "bw" || key.startsWith("bw")) return "BW (Black & White)";
  if (key === "merged") return "Merged";
  if (key === "rybwgk") return "6-Color (RYBWGK 1296)";
  if (key === "cmywgk") return "6-Color (CMYWGK 1296)";

  if (key.includes("4color")) {
    if (key.includes("cmyw")) return "4-Color (CMYW)";
    if (key.includes("rybw")) return "4-Color (RYBW)";
    return detectVariant(palette) === "RYBW" ? "4-Color (RYBW)" : "4-Color (CMYW)";
  }
  if (key.includes("6color")) {
    if (key.includes("rybw")) return "6-Color (RYBWGK 1296)";
    if (key.includes("cmyw")) return "6-Color (CMYWGK 1296)";
    return detectVariant(palette) === "RYBW"
      ? "6-Color (RYBWGK 1296)"
      : "6-Color (CMYWGK 1296)";
  }
  if (key.includes("5color") && key.includes("extended")) {
    return "5-Color Extended";
  }
  if (key.includes("8color")) return "8-Color Max";
  return trimmed;
}

export function channelCountForMode(mode: string): number | null {
  if (mode.startsWith("BW")) return 2;
  if (mode.startsWith("4-Color")) return 4;
  if (mode.startsWith("5-Color")) return 5;
  if (mode.startsWith("6-Color")) return 6;
  if (mode.startsWith("8-Color")) return 8;
  return null;
}

function variantFromName(fileName: string): "RYBW" | "CMYW" | null {
  const name = fileName.toUpperCase();
  if (name.includes("RYBW") || name.includes("红黄蓝")) return "RYBW";
  if (name.includes("CMYW") || name.includes("青品黄")) return "CMYW";
  return null;
}

function modeFromName(fileName: string): string | null {
  const name = fileName.toUpperCase();
  if (name.includes("8色") || name.includes("8-COLOR") || name.includes("8COLOR")) {
    return "8-Color Max";
  }
  if (name.includes("6色") || name.includes("6-COLOR") || name.includes("6COLOR")) {
    return variantFromName(fileName) === "RYBW"
      ? "6-Color (RYBWGK 1296)"
      : "6-Color (CMYWGK 1296)";
  }
  if (name.includes("5色") || name.includes("5-COLOR") || name.includes("5COLOR")) {
    return "5-Color Extended";
  }
  if (name.includes("CMYW") || name.includes("青品黄")) return "4-Color (CMYW)";
  if (name.includes("RYBW") || name.includes("红黄蓝")) return "4-Color (RYBW)";
  if (name.includes("4色") || name.includes("4-COLOR") || name.includes("4COLOR")) {
    return "4-Color (CMYW)";
  }
  if (
    name.includes("黑白") ||
    name.includes("B&W") ||
    /(?<![A-Z])BW(?![A-Z])/.test(name)
  ) {
    return "BW (Black & White)";
  }
  return null;
}

function modeFromCount(
  count: number,
  palette: LocalLutPaletteEntry[],
  fileName: string,
): string {
  if (count === 1024) {
    return detectVariant(palette) === "RYBW" || variantFromName(fileName) === "RYBW"
      ? "4-Color (RYBW)"
      : "4-Color (CMYW)";
  }
  if (count === 1296) {
    return detectVariant(palette) === "RYBW" || variantFromName(fileName) === "RYBW"
      ? "6-Color (RYBWGK 1296)"
      : "6-Color (CMYWGK 1296)";
  }
  if (count === 32) return "BW (Black & White)";
  if (count === 2468) return "5-Color Extended";
  if (count === 2738) return "8-Color Max";
  if (count >= 30 && count <= 36) return "BW (Black & White)";
  return "Merged";
}

function swatchesFromPalette(palette: LocalLutPaletteEntry[]): string[] {
  return palette
    .map((entry) => entry.hexColor)
    .filter((value): value is string => value !== null);
}

function appendSwatches(
  swatches: string[],
  candidates: string[],
): string[] {
  const result = [...swatches];
  const seen = new Set(result);
  for (const candidate of candidates) {
    if (result.length >= MAX_SWATCHES) break;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    result.push(candidate);
  }
  return result;
}

function sampledEntrySwatches(entries: unknown[]): string[] {
  const result: string[] = [];
  const limit = Math.min(MAX_SWATCHES, entries.length);
  for (let slot = 0; slot < limit; slot += 1) {
    const index =
      limit === 1 ? 0 : Math.floor((slot * (entries.length - 1)) / (limit - 1));
    const rgb = rgbFromEntry(entries[index]);
    if (rgb) result.push(hexFromRgb(rgb));
  }
  return result;
}

function parseJsonLut(fileName: string, bytes: Uint8Array): ParsedLocalLut {
  let payload: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    payload = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new LocalLutError("invalid-json", "LUT JSON could not be parsed", {
      cause: error,
    });
  }

  let entries: unknown;
  let storedMode: string | null = null;
  let palette: LocalLutPaletteEntry[] = [];
  let metadataName: string | null = null;

  if (Array.isArray(payload)) {
    entries = payload;
  } else if (isRecord(payload)) {
    entries = payload.entries;
    palette = parsePalette(payload.palette);
    if (typeof payload.color_mode === "string") storedMode = payload.color_mode;
    if (typeof payload.name === "string" && payload.name.trim()) {
      metadataName = payload.name.trim();
    }
  } else {
    throw new LocalLutError(
      "invalid-json-entries",
      "LUT JSON must be an entries object or a flat entry list",
    );
  }

  if (!Array.isArray(entries) || entries.length === 0) {
    throw new LocalLutError(
      "invalid-json-entries",
      "LUT JSON contains no color entries",
    );
  }
  const usableEntries = entries.filter(isUsableColorEntry);
  if (usableEntries.length === 0) {
    throw new LocalLutError(
      "invalid-json-entries",
      "LUT JSON contains no usable color entries",
    );
  }

  const colorMode = storedMode
    ? canonicalizeStoredMode(storedMode, palette)
    : modeFromCount(usableEntries.length, palette, fileName);
  const swatches = appendSwatches(
    swatchesFromPalette(palette),
    sampledEntrySwatches(usableEntries),
  );

  return {
    name: metadataName ?? fileStem(fileName),
    format: "json",
    colorMode,
    channelCount: channelCountForMode(colorMode),
    colorCount: usableEntries.length,
    palette,
    swatches,
  };
}

export interface NpyHeader {
  kind: string;
  itemsize: number;
  littleEndian: boolean;
  fortranOrder: boolean;
  shape: number[];
  dataOffset: number;
}

function dataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function readNpyHeader(bytes: Uint8Array, errorCode: LocalLutErrorCode): NpyHeader {
  const view = dataView(bytes);
  if (
    bytes.length < 10 ||
    bytes[0] !== 0x93 ||
    bytes[1] !== 0x4e ||
    bytes[2] !== 0x55 ||
    bytes[3] !== 0x4d ||
    bytes[4] !== 0x50 ||
    bytes[5] !== 0x59
  ) {
    throw new LocalLutError(errorCode, "Missing NPY magic header");
  }

  const major = bytes[6];
  if (major !== 1 && major !== 2 && major !== 3) {
    throw new LocalLutError(errorCode, `Unsupported NPY version ${major}`);
  }
  const headerLength =
    major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const headerStart = major === 1 ? 10 : 12;
  const headerEnd = headerStart + headerLength;
  if (headerEnd > bytes.length) {
    throw new LocalLutError(errorCode, "Truncated NPY header");
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(headerStart, headerEnd),
    );
  } catch (error) {
    throw new LocalLutError(errorCode, "NPY header is not valid text", {
      cause: error,
    });
  }

  const descr = /['"]descr['"]\s*:\s*['"]([^'"]+)['"]/.exec(text)?.[1];
  const fortranText = /['"]fortran_order['"]\s*:\s*(True|False)/.exec(text)?.[1];
  const shapeText = /['"]shape['"]\s*:\s*\(([^)]*)\)/.exec(text)?.[1];
  if (!descr || !fortranText || shapeText === undefined) {
    throw new LocalLutError(errorCode, "NPY header is missing required fields");
  }

  const dtypeMatch = /^([<>|=])([A-Za-z])(\d+)$/.exec(descr);
  if (!dtypeMatch) {
    throw new LocalLutError("npy-dtype", `Unsupported NPY dtype ${descr}`);
  }
  const kind = dtypeMatch[2];
  const rawItemsize = Number(dtypeMatch[3]);
  // NumPy prints U dtypes as a character count; the stored item is UTF-32.
  const itemsize = kind === "U" ? rawItemsize * 4 : rawItemsize;
  const supported =
    kind === "b"
      ? itemsize === 1
      : kind === "u" || kind === "i"
        ? itemsize === 1 || itemsize === 2 || itemsize === 4
        : kind === "f"
          ? itemsize === 4 || itemsize === 8
          : kind === "U" || kind === "S";
  if (!supported) {
    throw new LocalLutError("npy-dtype", `Unsupported NPY dtype ${descr}`);
  }

  const shape =
    shapeText.trim() === ""
      ? []
      : shapeText
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean)
          .map((part) => Number(part));
  if (
    shape.some(
      (dimension) =>
        !Number.isSafeInteger(dimension) || dimension < 0,
    )
  ) {
    throw new LocalLutError(errorCode, "NPY shape is invalid");
  }

  return {
    kind,
    itemsize,
    littleEndian: dtypeMatch[1] !== ">",
    fortranOrder: fortranText === "True",
    shape,
    dataOffset: headerEnd,
  };
}

export function shapeElementCount(shape: number[]): number {
  return shape.reduce((total, dimension) => total * dimension, 1);
}

export function readNpyNumber(
  view: DataView,
  header: NpyHeader,
  elementIndex: number,
): number {
  const offset = header.dataOffset + elementIndex * header.itemsize;
  if (header.kind === "b") return view.getUint8(offset) === 0 ? 0 : 255;
  if (header.kind === "u") {
    if (header.itemsize === 1) return view.getUint8(offset);
    if (header.itemsize === 2) return view.getUint16(offset, header.littleEndian);
    return view.getUint32(offset, header.littleEndian);
  }
  if (header.kind === "i") {
    if (header.itemsize === 1) return view.getInt8(offset);
    if (header.itemsize === 2) return view.getInt16(offset, header.littleEndian);
    return view.getInt32(offset, header.littleEndian);
  }
  if (header.itemsize === 4) return view.getFloat32(offset, header.littleEndian);
  return view.getFloat64(offset, header.littleEndian);
}

function npyRgbInfo(
  bytes: Uint8Array,
  errorCode: LocalLutErrorCode,
): { colorCount: number; swatches: string[] } {
  const header = readNpyHeader(bytes, errorCode);
  if (header.fortranOrder) {
    throw new LocalLutError("npy-order", "Fortran-order NPY LUTs are not supported");
  }
  if (header.kind !== "b" && header.kind !== "u" && header.kind !== "i" && header.kind !== "f") {
    throw new LocalLutError("npy-dtype", `NPY dtype ${header.kind} is not an RGB array`);
  }

  const total = shapeElementCount(header.shape);
  if (total === 0 || total % 3 !== 0) {
    throw new LocalLutError(
      errorCode,
      "NPY RGB data must contain a whole number of RGB triples",
    );
  }
  const view = dataView(bytes);
  const expectedBytes = total * header.itemsize;
  if (header.dataOffset + expectedBytes > bytes.length) {
    throw new LocalLutError(errorCode, "NPY data is truncated");
  }

  const colorCount = total / 3;
  const limit = Math.min(MAX_SWATCHES, colorCount);
  const swatches: string[] = [];
  const seen = new Set<string>();
  for (let slot = 0; slot < limit; slot += 1) {
    const index =
      limit === 1 ? 0 : Math.floor((slot * (colorCount - 1)) / (limit - 1));
    const base = index * 3;
    const rgb = [
      readNpyNumber(view, header, base),
      readNpyNumber(view, header, base + 1),
      readNpyNumber(view, header, base + 2),
    ].map((value) => (Number.isFinite(value) ? value : 0));
    const hex = hexFromRgb(rgb);
    if (!seen.has(hex)) {
      seen.add(hex);
      swatches.push(hex);
    }
  }

  return { colorCount, swatches };
}

function parseNpyLut(fileName: string, bytes: Uint8Array): ParsedLocalLut {
  const { colorCount, swatches } = npyRgbInfo(bytes, "invalid-npy");
  const countedMode = modeFromCount(colorCount, [], fileName);
  const colorMode =
    countedMode === "Merged" ? modeFromName(fileName) ?? "Merged" : countedMode;

  return {
    name: fileStem(fileName),
    format: "npy",
    colorMode,
    channelCount: channelCountForMode(colorMode),
    colorCount,
    palette: [],
    swatches,
  };
}

function readNpyString(bytes: Uint8Array): string {
  const header = readNpyHeader(bytes, "invalid-npz");
  if (header.fortranOrder) {
    throw new LocalLutError("npy-order", "Fortran-order NPY metadata is not supported");
  }
  if (shapeElementCount(header.shape) !== 1) {
    throw new LocalLutError("invalid-npz", "NPY metadata must be scalar");
  }
  const view = dataView(bytes);
  if (header.dataOffset + header.itemsize > bytes.length) {
    throw new LocalLutError("invalid-npz", "NPY metadata is truncated");
  }
  if (header.kind === "S") {
    const raw = bytes.subarray(
      header.dataOffset,
      header.dataOffset + header.itemsize,
    );
    const end = raw.indexOf(0);
    return new TextDecoder("utf-8").decode(end < 0 ? raw : raw.subarray(0, end));
  }
  if (header.kind === "U") {
    let text = "";
    for (let offset = 0; offset < header.itemsize; offset += 4) {
      const codePoint = view.getUint32(
        header.dataOffset + offset,
        header.littleEndian,
      );
      if (codePoint === 0) break;
      text += String.fromCodePoint(codePoint);
    }
    return text;
  }
  throw new LocalLutError("npy-dtype", "NPY metadata must be a string array");
}

export function parseNpzMetadata(raw: Uint8Array | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const text = readNpyString(raw);
    const payload: unknown = JSON.parse(text);
    return isRecord(payload) ? payload : null;
  } catch {
    return null;
  }
}

function parseNpzLut(fileName: string, bytes: Uint8Array): ParsedLocalLut {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch (error) {
    throw new LocalLutError("invalid-npz", "NPZ LUT archive could not be read", {
      cause: error,
    });
  }

  const rgbBytes = files["rgb.npy"] ?? files["rgb"];
  if (!rgbBytes) {
    throw new LocalLutError(
      "npz-missing-rgb",
      "NPZ LUT does not contain an rgb array",
    );
  }

  let rgb: { colorCount: number; swatches: string[] };
  try {
    rgb = npyRgbInfo(rgbBytes, "invalid-npz");
  } catch (error) {
    if (error instanceof LocalLutError) {
      throw new LocalLutError("invalid-npz", error.message, { cause: error });
    }
    throw error;
  }

  const metadata = parseNpzMetadata(
    files["metadata_json.npy"] ?? files["metadata_json"],
  );
  const palette = parsePalette(metadata?.palette);
  const storedMode =
    typeof metadata?.color_mode === "string" ? metadata.color_mode : null;
  const metadataName =
    typeof metadata?.name === "string" && metadata.name.trim()
      ? metadata.name.trim()
      : null;
  const countedMode = modeFromCount(rgb.colorCount, palette, fileName);
  const colorMode = storedMode
    ? canonicalizeStoredMode(storedMode, palette)
    : countedMode === "Merged"
      ? modeFromName(fileName) ?? "Merged"
      : countedMode;

  return {
    name: metadataName ?? fileStem(fileName),
    format: "npz",
    colorMode,
    channelCount: channelCountForMode(colorMode),
    colorCount: rgb.colorCount,
    palette,
    swatches: appendSwatches(
      swatchesFromPalette(palette),
      rgb.swatches,
    ),
  };
}

export interface LocalLutTableData {
  format: LocalLutFormat;
  /** Flat row-major RGB triples, N * 3 bytes. */
  rgb: Uint8Array;
  rows: number;
  /** JSON payload or usable JSON entries, for recipe extraction. */
  jsonPayload?: unknown;
  jsonEntries?: unknown[];
  /** NPZ members, for explicit stacks and metadata. */
  npzFiles?: Record<string, Uint8Array>;
}

function appendRgb(
  target: Uint8Array,
  offset: number,
  rgb: readonly number[],
): void {
  for (let channel = 0; channel < 3; channel += 1) {
    const value = Number(rgb[channel]);
    target[offset + channel] = Number.isFinite(value)
      ? Math.max(0, Math.min(255, Math.round(value)))
      : 0;
  }
}

/**
 * Read the full RGB table from the same bytes the library stored. Metadata
 * parsing intentionally stays separate: listing an import must not decode a
 * large table, while applying a LUT needs every row.
 */
export function readLocalLutTable(
  fileName: string,
  input: ArrayBuffer | Uint8Array,
): LocalLutTableData {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0) {
    throw new LocalLutError("invalid-json-entries", "LUT file is empty");
  }
  if (bytes.byteLength > MAX_LOCAL_LUT_BYTES) {
    throw new LocalLutError(
      "file-too-large",
      `LUT file exceeds the ${MAX_LOCAL_LUT_BYTES} byte local limit`,
    );
  }
  const extension = fileExtension(fileName);

  if (extension === ".json") {
    let payload: unknown;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      payload = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (error) {
      throw new LocalLutError("invalid-json", "LUT JSON could not be parsed", {
        cause: error,
      });
    }
    let entries: unknown;
    if (Array.isArray(payload)) {
      entries = payload;
    } else if (isRecord(payload)) {
      entries = payload.entries;
    } else {
      throw new LocalLutError(
        "invalid-json-entries",
        "LUT JSON must be an entries object or a flat entry list",
      );
    }
    if (!Array.isArray(entries)) {
      throw new LocalLutError(
        "invalid-json-entries",
        "LUT JSON contains no color entries",
      );
    }
    const usable = entries.filter(isUsableColorEntry);
    if (usable.length === 0) {
      throw new LocalLutError(
        "invalid-json-entries",
        "LUT JSON contains no usable color entries",
      );
    }
    const rgb = new Uint8Array(usable.length * 3);
    for (let row = 0; row < usable.length; row += 1) {
      const value = rgbFromEntry(usable[row]);
      if (!value) {
        throw new LocalLutError(
          "invalid-json-entries",
          "LUT JSON rows need an RGB or hex value for local generation",
        );
      }
      appendRgb(rgb, row * 3, value);
    }
    return {
      format: "json",
      rgb,
      rows: usable.length,
      jsonPayload: payload,
      jsonEntries: usable,
    };
  }

  if (extension === ".npy") {
    const header = readNpyHeader(bytes, "invalid-npy");
    if (header.fortranOrder) {
      throw new LocalLutError("npy-order", "Fortran-order NPY LUTs are not supported");
    }
    if (
      header.kind !== "b" &&
      header.kind !== "u" &&
      header.kind !== "i" &&
      header.kind !== "f"
    ) {
      throw new LocalLutError("npy-dtype", `NPY dtype ${header.kind} is not an RGB array`);
    }
    const total = shapeElementCount(header.shape);
    if (total === 0 || total % 3 !== 0) {
      throw new LocalLutError(
        "invalid-npy",
        "NPY RGB data must contain a whole number of RGB triples",
      );
    }
    if (header.dataOffset + total * header.itemsize > bytes.length) {
      throw new LocalLutError("invalid-npy", "NPY data is truncated");
    }
    const view = dataView(bytes);
    const rgb = new Uint8Array(total);
    for (let index = 0; index < total; index += 1) {
      const value = readNpyNumber(view, header, index);
      rgb[index] = Number.isFinite(value)
        ? Math.max(0, Math.min(255, Math.round(value)))
        : 0;
    }
    return { format: "npy", rgb, rows: total / 3 };
  }

  if (extension === ".npz") {
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(bytes);
    } catch (error) {
      throw new LocalLutError("invalid-npz", "NPZ LUT archive could not be read", {
        cause: error,
      });
    }
    const rgbBytes = files["rgb.npy"] ?? files["rgb"];
    if (!rgbBytes) {
      throw new LocalLutError(
        "npz-missing-rgb",
        "NPZ LUT does not contain an rgb array",
      );
    }
    try {
      const table = readLocalLutTable("rgb.npy", rgbBytes);
      return {
        format: "npz",
        rgb: table.rgb,
        rows: table.rows,
        npzFiles: files,
      };
    } catch (error) {
      if (error instanceof LocalLutError) {
        throw new LocalLutError("invalid-npz", error.message, { cause: error });
      }
      throw error;
    }
  }

  if (extension === ".msgpack") {
    throw new LocalLutError(
      "msgpack-unsupported",
      "MSG pack LUTs are not supported by the browser-local library yet",
    );
  }
  throw new LocalLutError(
    "unsupported-format",
    `Unsupported LUT extension ${extension || "(none)"}`,
  );
}

/**
 * Parse one LUT file from its original bytes. Unsupported or corrupt inputs
 * throw a `LocalLutError` with a stable code and a human-readable message.
 */
export function parseLocalLutBytes(
  fileName: string,
  input: ArrayBuffer | Uint8Array,
): ParsedLocalLut {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0) {
    throw new LocalLutError("invalid-json-entries", "LUT file is empty");
  }
  if (bytes.byteLength > MAX_LOCAL_LUT_BYTES) {
    throw new LocalLutError(
      "file-too-large",
      `LUT file exceeds the ${MAX_LOCAL_LUT_BYTES} byte local limit`,
    );
  }
  const extension = fileExtension(fileName);
  if (extension === ".json") return parseJsonLut(fileName, bytes);
  if (extension === ".npy") return parseNpyLut(fileName, bytes);
  if (extension === ".npz") return parseNpzLut(fileName, bytes);
  if (extension === ".msgpack") {
    throw new LocalLutError(
      "msgpack-unsupported",
      "MSG pack LUTs are not supported by the browser-local library yet",
    );
  }
  throw new LocalLutError(
    "unsupported-format",
    `Unsupported LUT extension ${extension || "(none)"}`,
  );
}
