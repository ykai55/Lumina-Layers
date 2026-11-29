import { ColorMode } from "../api/types";

/**
 * Material counts the browser-local Production path validates. Other counts
 * stay selectable so the UI can explain why generation is unavailable.
 */
export const LOCAL_MATERIAL_COUNTS = [4, 6, 8] as const;

/**
 * Highest fixed colour-layer count validated for each supported material
 * count. 4x10 is the existing baseline ceiling; the exact catalogue envelope
 * is 6x7 and 8x6. The next step, 6x8 and 8x7, exceeds the current 1,048,576
 * per-layer candidate budget and stays rejected until that budget is raised.
 */
export const LOCAL_MAX_COLOR_LAYERS: Record<number, number> = {
  4: 10,
  6: 7,
  8: 6,
};

/** The picker accepts up to 8 so every supported palette is reachable. */
export const LOCAL_MAX_SELECTABLE_MATERIALS = 8;

/**
 * Quantized colour counts the browser-local K-Means palette supports. The
 * pipeline worker accepts 1..255; the local UI keeps the product's 8-colour
 * floor and its 255-colour ceiling, so a count the worker would silently clamp
 * never reaches the mesh recipe mapping.
 */
export const LOCAL_QUANTIZE_MIN = 8;
export const LOCAL_QUANTIZE_MAX = 255;
export const LOCAL_DEFAULT_QUANTIZE_COLORS = 48;

/** Mirrors the converter's backing-infill slider and store clamp. */
export const LOCAL_BACKING_INFILL_MIN_PERCENT = 5;
export const LOCAL_BACKING_INFILL_MAX_PERCENT = 100;
export const LOCAL_BACKING_INFILL_DEFAULT_PERCENT = 100;

/** Backing output modes implemented by the browser-local export. */
export type LocalBackingOutput = "same_project" | "separate_project";

export function normalizeLocalBackingOutput(value: unknown): LocalBackingOutput {
  return value === "separate_project" ? "separate_project" : "same_project";
}

/**
 * Pick a coarse backing layer height that ends exactly at the backing/colour
 * boundary, mirroring the backend's `_resolve_compatible_base_layer_height_mm`.
 * A standalone backing project starts at the build plate, so its first 0.08 mm
 * layer is fixed and the remaining height must divide into equal layers.
 */
const LAYER_HEIGHT_GRID_MM = 0.02;
const MAX_LAYER_HEIGHT_NOZZLE_RATIO = 0.7;

export function localCoarseBackingLayerHeightMm(
  backingHeightMm: number,
  firstLayerHeightMm: number,
  nozzleMm: number,
): number | null {
  const base = Number(backingHeightMm);
  const first = Number(firstLayerHeightMm);
  const nozzle = Number(nozzleMm);
  if (![base, first, nozzle].every(Number.isFinite) || base <= 0 || nozzle <= 0) {
    return null;
  }
  if (first < 0 || first >= base) return null;
  const baseTicks = Math.round(base / LAYER_HEIGHT_GRID_MM);
  const firstTicks = Math.round(first / LAYER_HEIGHT_GRID_MM);
  if (Math.abs(base - baseTicks * LAYER_HEIGHT_GRID_MM) > 1e-9) return null;
  if (Math.abs(first - firstTicks * LAYER_HEIGHT_GRID_MM) > 1e-9) return null;
  const adjustableTicks = baseTicks - firstTicks;
  const minimumLayers = firstTicks > 0 ? 1 : 2;
  const upperBound = nozzle * MAX_LAYER_HEIGHT_NOZZLE_RATIO;
  if (upperBound <= first) return null;
  const nominalTicks = (nozzle * 0.5) / LAYER_HEIGHT_GRID_MM;
  let selected: number | null = null;
  for (let candidateTicks = 1; candidateTicks <= adjustableTicks; candidateTicks += 1) {
    if (adjustableTicks % candidateTicks !== 0) continue;
    if (adjustableTicks / candidateTicks < minimumLayers) continue;
    const candidate = candidateTicks * LAYER_HEIGHT_GRID_MM;
    if (candidate <= first + 1e-9 || candidate > upperBound + 1e-9) continue;
    if (
      selected === null ||
      Math.abs(candidateTicks - nominalTicks) < Math.abs(selected - nominalTicks) ||
      (Math.abs(candidateTicks - nominalTicks) === Math.abs(selected - nominalTicks) &&
        candidateTicks < selected)
    ) {
      selected = candidateTicks;
    }
  }
  return selected === null ? null : selected * LAYER_HEIGHT_GRID_MM;
}

export function localSupportsMaterialCount(count: number): boolean {
  return (LOCAL_MATERIAL_COUNTS as readonly number[]).includes(count);
}

export function localSupportsQuantizeColors(count: number): boolean {
  return Number.isInteger(count) && count >= LOCAL_QUANTIZE_MIN && count <= LOCAL_QUANTIZE_MAX;
}

/** Clamp a persisted or imported count into the local range. */
export function clampLocalQuantizeColors(count: number): number {
  const rounded = Number.isFinite(count) ? Math.round(count) : LOCAL_DEFAULT_QUANTIZE_COLORS;
  return Math.min(LOCAL_QUANTIZE_MAX, Math.max(LOCAL_QUANTIZE_MIN, rounded));
}

export function localMaxColorLayers(count: number): number | null {
  return localSupportsMaterialCount(count) ? LOCAL_MAX_COLOR_LAYERS[count] ?? null : null;
}

/**
 * Normalize a requested backing-infill percentage to the converter's safe
 * integer range. The store and recipe importer already clamp, so this mainly
 * protects direct worker input and older project files.
 */
export function normalizeLocalBackingInfillDensityPercent(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return LOCAL_BACKING_INFILL_DEFAULT_PERCENT;
  return Math.min(
    LOCAL_BACKING_INFILL_MAX_PERCENT,
    Math.max(LOCAL_BACKING_INFILL_MIN_PERCENT, Math.round(numeric)),
  );
}

/**
 * Project/UI metadata label for a material count. The local catalog supplies
 * the real recipe stack; the mode only names the palette size.
 */
export function localColorModeForMaterialCount(count: number): ColorMode | null {
  if (count === 4) return ColorMode.FOUR_COLOR_RYBW;
  if (count === 6) return ColorMode.SIX_COLOR;
  if (count === 8) return ColorMode.EIGHT_COLOR;
  return null;
}
