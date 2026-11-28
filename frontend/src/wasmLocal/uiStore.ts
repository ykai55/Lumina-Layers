import { create } from "zustand";
import type { LocalWasmResult } from "./localExport";

const HIGH_FIDELITY_STORAGE_KEY = "lumina_localWasmHighFidelity";

function readHighFidelity(): boolean {
  try {
    return localStorage.getItem(HIGH_FIDELITY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function persistHighFidelity(highFidelity: boolean): void {
  try {
    localStorage.setItem(HIGH_FIDELITY_STORAGE_KEY, highFidelity ? "1" : "0");
  } catch {
    // localStorage is best-effort.
  }
}

export interface SavedLocalWasmResult {
  result: LocalWasmResult;
  /** Identifies the image, project resources and plan this result belongs to. */
  planKey: string;
}

interface LocalWasmUiState {
  open: boolean;
  /** Start generation as soon as the dialog has a ready runtime and plan. */
  autoStart: boolean;
  /** Pixel scale choice shared by the dialog and the center preview panel. */
  highFidelity: boolean;
  /** Last completed local export; bytes stay in memory until the plan changes. */
  lastResult: SavedLocalWasmResult | null;
  setOpen: (open: boolean) => void;
  openDialog: (autoStart?: boolean) => void;
  closeDialog: () => void;
  setHighFidelity: (highFidelity: boolean) => void;
  setLastResult: (saved: SavedLocalWasmResult | null) => void;
}

/**
 * Shared opening state for the browser-local export dialog. The action bar
 * opens it; the dialog itself is mounted at the app root.
 */
export const useLocalWasmUi = create<LocalWasmUiState>((set) => ({
  open: false,
  autoStart: false,
  highFidelity: readHighFidelity(),
  lastResult: null,
  setOpen: (open) => set({ open }),
  openDialog: (autoStart = false) => set({ open: true, autoStart }),
  closeDialog: () => set({ open: false, autoStart: false }),
  setHighFidelity: (highFidelity) => {
    persistHighFidelity(highFidelity);
    set({ highFidelity });
  },
  setLastResult: (lastResult) => set({ lastResult }),
}));

export function openLocalWasmDialog(autoStart = false): void {
  useLocalWasmUi.getState().openDialog(autoStart);
}

export function closeLocalWasmDialog(): void {
  useLocalWasmUi.getState().closeDialog();
}
