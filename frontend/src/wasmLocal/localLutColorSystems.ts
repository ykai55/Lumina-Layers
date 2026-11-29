/*
 * Color systems the browser-local LUT path can print exactly.
 *
 * Slot order and swatches mirror `config.ColorSystem` in the backend, because a
 * legacy LUT's RGB rows and recipe indices are interpreted in that order.
 * Five-color extended recipes include Air padding and a generated 6-layer
 * stack, so it is intentionally absent.
 */

export const LOCAL_LUT_COLOR_LAYERS = 5;

export interface LocalLutColorSystem {
  colorMode: string;
  slots: string[];
  colors: string[];
  /** Rows in the canonical legacy RGB table for this system. */
  rowCount: number;
  /** Material index base; legacy NPY recipes are base^5 combinations. */
  base: number;
}

const CMYW = {
  slots: ["White", "Cyan", "Magenta", "Yellow"],
  colors: ["#ffffff", "#0086d6", "#ec008c", "#f4ee2a"],
};

const RYBW = {
  slots: ["White", "Red", "Yellow", "Blue"],
  colors: ["#ffffff", "#dc143c", "#ffe600", "#0064f0"],
};

const SIX_COLOR_CMYW = {
  slots: ["White", "Cyan", "Magenta", "Green", "Yellow", "Black"],
  colors: ["#ffffff", "#0086d6", "#ec008c", "#00ae42", "#f4ee2a", "#000000"],
};

const SIX_COLOR_RYBW = {
  slots: ["White", "Red", "Yellow", "Blue", "Green", "Black"],
  colors: ["#ffffff", "#dc143c", "#ffe600", "#0064f0", "#00ae42", "#000000"],
};

const EIGHT_COLOR = {
  slots: [
    "Slot 1 (White)",
    "Slot 2 (Cyan)",
    "Slot 3 (Magenta)",
    "Slot 4 (Yellow)",
    "Slot 5 (Black)",
    "Slot 6 (Red)",
    "Slot 7 (Deep Blue)",
    "Slot 8 (Green)",
  ],
  colors: [
    "#ffffff",
    "#0086d6",
    "#ec008c",
    "#f4ee2a",
    "#000000",
    "#c12e1f",
    "#0a2989",
    "#00ae42",
  ],
};

export const LOCAL_LUT_COLOR_SYSTEMS: Record<string, LocalLutColorSystem> = {
  "4-Color (CMYW)": { colorMode: "4-Color (CMYW)", ...CMYW, rowCount: 1024, base: 4 },
  "4-Color (RYBW)": { colorMode: "4-Color (RYBW)", ...RYBW, rowCount: 1024, base: 4 },
  "6-Color (CMYWGK 1296)": {
    colorMode: "6-Color (CMYWGK 1296)",
    ...SIX_COLOR_CMYW,
    rowCount: 1296,
    base: 6,
  },
  "6-Color (RYBWGK 1296)": {
    colorMode: "6-Color (RYBWGK 1296)",
    ...SIX_COLOR_RYBW,
    rowCount: 1296,
    base: 6,
  },
  "8-Color Max": {
    colorMode: "8-Color Max",
    ...EIGHT_COLOR,
    rowCount: 2738,
    base: 8,
  },
};

/** Resolve an exact supported mode, including the short aliases the parser stores. */
export function localLutColorSystem(colorMode: string): LocalLutColorSystem | null {
  return LOCAL_LUT_COLOR_SYSTEMS[colorMode.trim()] ?? null;
}

/** True when the local LUT mesh path can apply this color mode. */
export function localLutSupportsColorMode(colorMode: string): boolean {
  return localLutColorSystem(colorMode) !== null;
}

/** Plan-time slot names for a supported mode, without decoding LUT bytes. */
export function localLutPlanSlots(colorMode: string): string[] | null {
  return localLutColorSystem(colorMode)?.slots ?? null;
}
