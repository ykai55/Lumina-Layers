import { ColorMode } from "../api/types";

/**
 * Material counts the browser-local Production path currently validates.
 * 8-color is intentionally absent: it stays selectable so the UI can explain
 * why generation is unavailable, but no 8-color file may be produced yet.
 */
export const LOCAL_MATERIAL_COUNTS = [4, 6] as const;

/**
 * Highest fixed colour-layer count validated for each supported material
 * count. The exact catalog budget allows 6x7, but only 6x5 has been verified
 * end to end; 6x6-7 layers is the next phase after 3MF validation. 4x10 is the
 * existing baseline ceiling.
 */
export const LOCAL_MAX_COLOR_LAYERS: Record<number, number> = {
  4: 10,
  6: 5,
};

/** The picker accepts up to 8 so the 8-color capability message is reachable. */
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
  return null;
}
