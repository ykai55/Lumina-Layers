import { ColorMode } from "../api/types";

/**
 * Material counts the browser-local Production path validates. Other counts
 * stay selectable so the UI can explain why generation is unavailable.
 */
export const LOCAL_MATERIAL_COUNTS = [4, 6, 8] as const;

/**
 * Highest fixed colour-layer count validated for each supported material
 * count. 4x10 is the existing baseline ceiling; 6x5 and 8x5 are the verified
 * end-to-end slices. Larger exact catalogs (6x6, 8x6) fit the candidate
 * budget but are not enabled until they are validated.
 */
export const LOCAL_MAX_COLOR_LAYERS: Record<number, number> = {
  4: 10,
  6: 5,
  8: 5,
};

/** The picker accepts up to 8 so every supported palette is reachable. */
export const LOCAL_MAX_SELECTABLE_MATERIALS = 8;

export function localSupportsMaterialCount(count: number): boolean {
  return (LOCAL_MATERIAL_COUNTS as readonly number[]).includes(count);
}

export function localMaxColorLayers(count: number): number | null {
  return localSupportsMaterialCount(count) ? LOCAL_MAX_COLOR_LAYERS[count] ?? null : null;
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
