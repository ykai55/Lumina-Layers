import { create } from "zustand";
import type { LocalWasmResult } from "./localExport";

export interface SavedLocalWasmResult {
  result: LocalWasmResult;
  /** Identifies the image, project resources and plan this result belongs to. */
  planKey: string;
}

interface LocalWasmUiState {
  open: boolean;
  /** Start generation as soon as the dialog has a ready runtime and plan. */
  autoStart: boolean;
  /** Last completed local export; bytes stay in memory until the plan changes. */
  lastResult: SavedLocalWasmResult | null;
  setOpen: (open: boolean) => void;
  openDialog: (autoStart?: boolean) => void;
  closeDialog: () => void;
  setLastResult: (saved: SavedLocalWasmResult | null) => void;
}

/**
 * Shared opening state for the browser-local export dialog. The action bar
 * opens it; the dialog itself is mounted at the app root.
 */
export const useLocalWasmUi = create<LocalWasmUiState>((set) => ({
  open: false,
  autoStart: false,
  lastResult: null,
  setOpen: (open) => set({ open }),
  openDialog: (autoStart = false) => set({ open: true, autoStart }),
  closeDialog: () => set({ open: false, autoStart: false }),
  setLastResult: (lastResult) => set({ lastResult }),
}));

export function openLocalWasmDialog(autoStart = false): void {
  useLocalWasmUi.getState().openDialog(autoStart);
}

export function closeLocalWasmDialog(): void {
  useLocalWasmUi.getState().closeDialog();
}
