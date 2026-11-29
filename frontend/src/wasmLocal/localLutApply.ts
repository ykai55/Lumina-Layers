/*
 * Browser-local LUT apply preparation.
 *
 * The local mesh pipeline needs the complete legacy contract: an RGB row per
 * printable colour plus the material recipe stack for that row. Legacy NPY
 * fixtures carry only RGB, so this module rebuilds the same recipe stacks the
 * backend `load_lut` branches build. Four-color tables use their 4^5 index
 * stacks, including the backend's channel remap and blue outlier filter.
 * Six- and eight-color tables use the bundled Smart 1296/2738 stack assets in
 * the same Top2Bottom order. NPZ/keyed JSON LUTs must bring their own usable
 * recipes; any unsupported shape fails with a typed error instead of an
 * approximation.
 */

import {
  LocalLutError,
  parseLocalLutBytes,
  parseNpzMetadata,
  readLocalLutTable,
  readNpyHeader,
  readNpyNumber,
  shapeElementCount,
  type LocalLutFormat,
  type LocalLutPaletteEntry,
  type LocalLutTableData,
} from "./localLutParser";
import {
  LOCAL_LUT_COLOR_LAYERS,
  localLutColorSystem,
  type LocalLutColorSystem,
} from "./localLutColorSystems";
import { localLegacyStacks } from "./localLegacyStacks";

export type LocalLutApplyCode =
  | "lut-mode-unsupported"
  | "lut-layer-count"
  | "lut-table-unsupported"
  | "lut-recipes-missing"
  | "lut-recipe-width"
  | "lut-recipe-member"
  | "lut-layer-order"
  | "lut-palette"
  | "lut-empty";

export class LocalLutApplyError extends Error {
  readonly code: LocalLutApplyCode;

  constructor(code: LocalLutApplyCode, message: string) {
    super(message);
    this.name = "LocalLutApplyError";
    this.code = code;
  }
}

const LEGACY_BLUE_LIKE_RGB = [30, 100, 200] as const;
const CHANNEL_REMAP_MAX_DISTANCE = 80;
const CHANNEL_REMAP_MIN_MARGIN = 120;
const BLUE_OUTLIER_MAX_DISTANCE = 60;

export interface LocalLutRuntime {
  name: string;
  fileName: string;
  format: LocalLutFormat;
  colorMode: string;
  rowCount: number;
  layerCount: number;
  /** Flat row-major RGB rows, N * 3. */
  rgb: number[];
  /** Flat row-major Top2Bottom recipes, N * layerCount. */
  stacks: number[];
  slotNames: string[];
  slotColors: string[];
  backingIndex: number;
  droppedRows: number;
  channelRemap: number[];
  layerOrder: "Top2Bottom";
}

function colorSystem(colorMode: string): LocalLutColorSystem {
  const system = localLutColorSystem(colorMode);
  if (!system) {
    throw new LocalLutApplyError(
      "lut-mode-unsupported",
      `Local LUT generation supports 4-, 6- and 8-color lookup tables; ${colorMode || "unknown"} is not supported yet`,
    );
  }
  return system;
}

function rgbAt(rgb: Uint8Array, index: number): [number, number, number] {
  const offset = index * 3;
  return [rgb[offset], rgb[offset + 1], rgb[offset + 2]];
}

function distance(
  left: readonly number[],
  right: readonly number[],
): number {
  const dr = left[0] - right[0];
  const dg = left[1] - right[1];
  const db = left[2] - right[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function permutations(values: number[]): number[][] {
  if (values.length <= 1) return [values];
  const result: number[][] = [];
  for (let index = 0; index < values.length; index += 1) {
    const rest = [...values.slice(0, index), ...values.slice(index + 1)];
    for (const tail of permutations(rest)) result.push([values[index], ...tail]);
  }
  return result;
}

function rgbFromHex(hex: string): [number, number, number] | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = match[1];
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
}

function canonicalSlotIndex(system: LocalLutColorSystem, color: string): number {
  const lowered = color.trim().toLowerCase();
  const exact = system.slots.findIndex((slot) => slot.toLowerCase() === lowered);
  if (exact >= 0) return exact;
  const parenthetical = /\(([^()]*)\)/.exec(lowered)?.[1]?.trim();
  if (parenthetical) {
    const byParenthetical = system.slots.findIndex(
      (slot) => slot.toLowerCase() === parenthetical,
    );
    if (byParenthetical >= 0) return byParenthetical;
  }
  return system.slots.findIndex((slot) => slot.toLowerCase().includes(lowered));
}

function slotDefinition(
  colorMode: string,
  palette: LocalLutPaletteEntry[],
): { slotNames: string[]; slotColors: string[]; backingIndex: number } {
  const system = colorSystem(colorMode);
  if (palette.length === 0) {
    return {
      slotNames: system.slots,
      slotColors: system.colors,
      backingIndex: 0,
    };
  }
  if (palette.length !== system.slots.length) {
    throw new LocalLutApplyError(
      "lut-palette",
      `Local LUT generation needs exactly ${system.slots.length} palette entries for ${colorMode}; this LUT has ${palette.length}`,
    );
  }
  const slotNames = palette.map((entry) => entry.color);
  const slotColors = palette.map((entry, index) => {
    if (entry.hexColor) return entry.hexColor;
    const canonicalIndex = canonicalSlotIndex(system, entry.color);
    return system.colors[canonicalIndex >= 0 ? canonicalIndex : index] ?? "#ffffff";
  });
  const backingIndex = Math.max(
    0,
    slotNames.findIndex((name) => name.trim().toLowerCase().includes("white")),
  );
  return { slotNames, slotColors, backingIndex };
}

function reconstruct4ColorStacks(
  rgb: Uint8Array,
  rowCount: number,
  colorMode: string,
): {
  stacks: number[];
  droppedRows: number;
  channelRemap: number[];
  keptRgb: number[];
} {
  if (rowCount !== 1024) {
    throw new LocalLutApplyError(
      "lut-table-unsupported",
      `A 4-color NPY LUT must contain 1024 rows; this LUT has ${rowCount}`,
    );
  }
  const system = colorSystem(colorMode);
  const canonicalRgb = system.colors.map((hex) => rgbFromHex(hex) ?? [255, 255, 255]);
  const base = system.base;
  const pureRowIndex = (channel: number): number =>
    channel * (1 + base + base ** 2 + base ** 3 + base ** 4);

  // Match the backend's raw-channel inference: compare the all-one-channel
  // measured rows against the canonical color-system slots.
  const permutationScores: Array<{ score: number; permutation: number[] }> = [];
  for (const permutation of permutations([0, 1, 2, 3])) {
    let score = 0;
    for (let raw = 0; raw < base; raw += 1) {
      score += distance(rgbAt(rgb, pureRowIndex(raw)), canonicalRgb[permutation[raw]]);
    }
    permutationScores.push({ score, permutation });
  }
  permutationScores.sort((left, right) => left.score - right.score);
  let channelRemap = [0, 1, 2, 3];
  const best = permutationScores[0];
  const second = permutationScores[1];
  if (best && second) {
    const maxMatchedDistance = Math.max(
      ...best.permutation.map((slot, raw) =>
        distance(rgbAt(rgb, pureRowIndex(raw)), canonicalRgb[slot]),
      ),
    );
    if (
      maxMatchedDistance <= CHANNEL_REMAP_MAX_DISTANCE &&
      second.score - best.score >= CHANNEL_REMAP_MIN_MARGIN
    ) {
      channelRemap = best.permutation;
    }
  }

  const blueLikeSlots = new Set(
    system.slots
      .map((slot, index) => ({ slot: slot.trim().toLowerCase(), index }))
      .filter(({ slot }) => slot === "blue" || slot === "cyan" || slot === "deep blue")
      .map(({ index }) => index),
  );
  const blueLikeRaw = new Set(
    channelRemap
      .map((slot, raw) => (blueLikeSlots.has(slot) ? raw : -1))
      .filter((raw) => raw >= 0),
  );
  if (blueLikeRaw.size === 0) blueLikeRaw.add(3);

  const stacks: number[] = [];
  const keptRgb: number[] = [];
  let droppedRows = 0;
  for (let row = 0; row < rowCount; row += 1) {
    let value = row;
    const bottomUp: number[] = [];
    for (let layer = 0; layer < LOCAL_LUT_COLOR_LAYERS; layer += 1) {
      bottomUp.push(value % base);
      value = Math.floor(value / base);
    }
    const topDown = [...bottomUp].reverse();
    const measured = rgbAt(rgb, row);
    if (
      distance(measured, LEGACY_BLUE_LIKE_RGB) < BLUE_OUTLIER_MAX_DISTANCE &&
      !topDown.some((channel) => blueLikeRaw.has(channel))
    ) {
      droppedRows += 1;
      continue;
    }
    for (const channel of topDown) stacks.push(channelRemap[channel]);
    keptRgb.push(measured[0], measured[1], measured[2]);
  }
  if (stacks.length === 0) {
    throw new LocalLutApplyError(
      "lut-empty",
      "The 4-color LUT has no usable rows after legacy filtering",
    );
  }
  return { stacks, droppedRows, channelRemap, keptRgb };
}

/**
 * Rebuild the 6/8-color legacy stack table from the same assets the backend
 * uses, reversing every bottom-to-top row to the pipeline's Top2Bottom order.
 */
function reconstructSmartStacks(
  system: LocalLutColorSystem,
  rowCount: number,
): number[] {  if (system.base !== 6 && system.base !== 8) {
    throw new LocalLutApplyError(
      "lut-recipes-missing",
      `No bundled legacy recipes exist for ${system.colorMode}`,
    );
  }
  if (rowCount !== system.rowCount) {
    throw new LocalLutApplyError(
      "lut-table-unsupported",
      `A ${system.slots.length}-color NPY LUT must contain ${system.rowCount} rows; this LUT has ${rowCount}`,
    );
  }
  const legacy = localLegacyStacks(system.base);
  if (
    legacy.rowCount !== system.rowCount ||
    legacy.columnCount !== LOCAL_LUT_COLOR_LAYERS
  ) {
    throw new LocalLutApplyError(
      "lut-recipes-missing",
      `Bundled ${system.slots.length}-color recipes are ${legacy.rowCount}x${legacy.columnCount}, expected ${system.rowCount}x${LOCAL_LUT_COLOR_LAYERS}`,
    );
  }
  const stacks = new Array<number>(legacy.rowCount * legacy.columnCount);
  for (let row = 0; row < legacy.rowCount; row += 1) {
    for (let layer = 0; layer < legacy.columnCount; layer += 1) {
      const value = legacy.values[row * legacy.columnCount + (legacy.columnCount - 1 - layer)];
      if (!Number.isInteger(value) || value < 0 || value >= system.slots.length) {
        throw new LocalLutApplyError(
          "lut-recipe-member",
          `Bundled recipe member ${value} is outside the ${system.slots.length}-slot palette`,
        );
      }
      stacks[row * legacy.columnCount + layer] = value;
    }
  }
  return stacks;
}

interface NpyMatrix {
  rows: number;
  columns: number;
  values: number[];
}

function readNpyMatrix(bytes: Uint8Array, label: string): NpyMatrix {
  const header = readNpyHeader(bytes, "invalid-npz");
  if (header.fortranOrder) {
    throw new LocalLutApplyError(
      "lut-table-unsupported",
      `Fortran-order ${label} arrays are not supported`,
    );
  }
  if (header.kind !== "u" && header.kind !== "i" && header.kind !== "f") {
    throw new LocalLutApplyError(
      "lut-table-unsupported",
      `${label} must be a numeric array`,
    );
  }
  if (header.shape.length !== 2) {
    throw new LocalLutApplyError(
      "lut-table-unsupported",
      `${label} must be a 2D array`,
    );
  }
  const [rows, columns] = header.shape;
  const total = shapeElementCount(header.shape);
  if (header.dataOffset + total * header.itemsize > bytes.length) {
    throw new LocalLutApplyError(
      "lut-table-unsupported",
      `${label} data is truncated`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const values = new Array<number>(total);
  for (let index = 0; index < total; index += 1) {
    values[index] = readNpyNumber(view, header, index);
  }
  return { rows, columns, values };
}

function stacksFromMatrix(
  matrix: NpyMatrix,
  slotCount: number,
): { stacks: number[]; layerCount: number } {
  if (matrix.columns !== LOCAL_LUT_COLOR_LAYERS) {
    throw new LocalLutApplyError(
      "lut-layer-count",
      `Local LUT generation needs ${LOCAL_LUT_COLOR_LAYERS}-layer recipes; this LUT has ${matrix.columns}`,
    );
  }
  const stacks = new Array<number>(matrix.rows * matrix.columns);
  for (let index = 0; index < matrix.values.length; index += 1) {
    const value = matrix.values[index];
    if (!Number.isInteger(value) || value < 0 || value >= slotCount) {
      throw new LocalLutApplyError(
        "lut-recipe-member",
        `Recipe member ${value} is outside the ${slotCount}-slot palette`,
      );
    }
    stacks[index] = value;
  }
  return { stacks, layerCount: matrix.columns };
}

function jsonLayerOrder(payload: unknown): string {
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    typeof (payload as Record<string, unknown>).layer_order === "string"
  ) {
    return String((payload as Record<string, unknown>).layer_order);
  }
  return "Top2Bottom";
}

function jsonRecipes(
  table: LocalLutTableData,
  palette: LocalLutPaletteEntry[],
  slotCount: number,
): { stacks: number[]; layerCount: number } {
  const entries = table.jsonEntries ?? [];
  if (entries.length !== table.rows) {
    throw new LocalLutApplyError(
      "lut-recipes-missing",
      "LUT entry rows and RGB rows disagree",
    );
  }
  const nameToIndex = new Map(
    palette.map((entry, index) => [entry.color, index] as const),
  );
  const stacks: number[] = [];
  for (const rawEntry of entries) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      throw new LocalLutApplyError(
        "lut-recipes-missing",
        "LUT JSON entries must include a recipe",
      );
    }
    const recipe = (rawEntry as Record<string, unknown>).recipe;
    if (!Array.isArray(recipe)) {
      throw new LocalLutApplyError(
        "lut-recipes-missing",
        "LUT JSON entries must include a recipe array",
      );
    }
    if (recipe.length !== LOCAL_LUT_COLOR_LAYERS) {
      throw new LocalLutApplyError(
        "lut-recipe-width",
        `Local LUT generation needs ${LOCAL_LUT_COLOR_LAYERS}-layer recipes; this entry has ${recipe.length}`,
      );
    }
    for (const member of recipe) {
      let index: number | null = null;
      if (typeof member === "number" && Number.isInteger(member)) {
        index = member;
      } else if (typeof member === "string") {
        if (member === "Air") {
          throw new LocalLutApplyError(
            "lut-recipe-member",
            "Air recipes cannot be printed by the local mesh path",
          );
        }
        index = nameToIndex.get(member) ?? null;
      }
      if (index == null || index < 0 || index >= slotCount) {
        throw new LocalLutApplyError(
          "lut-recipe-member",
          `Recipe member ${String(member)} is not one of the ${slotCount} palette entries`,
        );
      }
      stacks.push(index);
    }
  }
  return { stacks, layerCount: LOCAL_LUT_COLOR_LAYERS };
}

function npzRecipes(
  table: LocalLutTableData,
  slotCount: number,
): { stacks: number[]; layerCount: number } {
  const stacksBytes = table.npzFiles?.["stacks.npy"] ?? table.npzFiles?.["stacks"];
  if (!stacksBytes) {
    throw new LocalLutApplyError(
      "lut-recipes-missing",
      "NPZ LUTs must include a stacks array for the local mesh path",
    );
  }
  const matrix = readNpyMatrix(stacksBytes, "stacks");
  if (matrix.rows !== table.rows) {
    throw new LocalLutApplyError(
      "lut-recipes-missing",
      `LUT has ${table.rows} RGB rows but ${matrix.rows} recipe rows`,
    );
  }
  return stacksFromMatrix(matrix, slotCount);
}

export interface BuildLocalLutRuntimeOptions {
  /** Expected identity from the library entry; metadata is re-read from bytes. */
  expectedName?: string;
  expectedColorMode?: string;
}

/**
 * Build the complete local runtime contract from the original LUT bytes. Any
 * mode or format the local mesh path cannot print exactly fails with a typed
 * error instead of falling back to an approximate recipe.
 */
export function buildLocalLutRuntime(
  fileName: string,
  input: ArrayBuffer | Uint8Array,
  options: BuildLocalLutRuntimeOptions = {},
): LocalLutRuntime {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let parsed;
  try {
    parsed = parseLocalLutBytes(fileName, bytes);
  } catch (error) {
    if (error instanceof LocalLutError) {
      throw new LocalLutApplyError("lut-table-unsupported", error.message);
    }
    throw error;
  }
  const system = colorSystem(parsed.colorMode);
  if (options.expectedColorMode && options.expectedColorMode !== parsed.colorMode) {
    throw new LocalLutApplyError(
      "lut-table-unsupported",
      `LUT bytes report ${parsed.colorMode}, but the selected source expects ${options.expectedColorMode}`,
    );
  }

  const table = readLocalLutTable(fileName, bytes);
  const slots = slotDefinition(parsed.colorMode, parsed.palette);
  let stacks: number[];
  let layerCount: number;
  let droppedRows = 0;
  let channelRemap = Array.from(
    { length: system.slots.length },
    (_value, index) => index,
  );
  let effectiveRgb = table.rgb;

  if (table.format === "npy") {
    if (system.base === 4) {
      const reconstructed = reconstruct4ColorStacks(
        table.rgb,
        table.rows,
        parsed.colorMode,
      );
      stacks = reconstructed.stacks;
      droppedRows = reconstructed.droppedRows;
      channelRemap = reconstructed.channelRemap;
      effectiveRgb = Uint8Array.from(reconstructed.keptRgb);
    } else {
      stacks = reconstructSmartStacks(system, table.rows);
    }
    layerCount = LOCAL_LUT_COLOR_LAYERS;
  } else if (table.format === "npz") {
    const metadata =
      parseNpzMetadata(
        table.npzFiles?.["metadata_json.npy"] ?? table.npzFiles?.["metadata_json"],
      ) ?? {};
    const layerOrder =
      typeof metadata.layer_order === "string"
        ? metadata.layer_order
        : "Top2Bottom";
    if (layerOrder !== "Top2Bottom") {
      throw new LocalLutApplyError(
        "lut-layer-order",
        `Local LUT generation supports Top2Bottom recipes only; this LUT declares ${layerOrder}`,
      );
    }
    const recipes = npzRecipes(table, slots.slotNames.length);
    stacks = recipes.stacks;
    layerCount = recipes.layerCount;
  } else {
    if (jsonLayerOrder(table.jsonPayload) !== "Top2Bottom") {
      throw new LocalLutApplyError(
        "lut-layer-order",
        `Local LUT generation supports Top2Bottom recipes only; this LUT declares ${jsonLayerOrder(table.jsonPayload)}`,
      );
    }
    const recipes = jsonRecipes(table, parsed.palette, slots.slotNames.length);
    stacks = recipes.stacks;
    layerCount = recipes.layerCount;
  }

  const effectiveRows = stacks.length / layerCount;
  if (!Number.isInteger(effectiveRows) || effectiveRows <= 0) {
    throw new LocalLutApplyError("lut-empty", "LUT has no printable recipe rows");
  }
  if (effectiveRows * 3 !== effectiveRgb.length) {
    throw new LocalLutApplyError(
      "lut-table-unsupported",
      "LUT RGB and recipe row counts disagree",
    );
  }

  return {
    name: parsed.name || options.expectedName || fileName,
    fileName,
    format: table.format,
    colorMode: parsed.colorMode,
    rowCount: effectiveRows,
    layerCount,
    rgb: Array.from(effectiveRgb),
    stacks,
    slotNames: slots.slotNames,
    slotColors: slots.slotColors,
    backingIndex: slots.backingIndex,
    droppedRows,
    channelRemap,
    layerOrder: "Top2Bottom",
  };
}

/** Short human-readable reason for UI and plan issues. */
export function localLutApplyErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
