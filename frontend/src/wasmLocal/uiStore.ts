import { create } from "zustand";
import type {
  LocalWasmPreviewResult,
  LocalWasmProgress,
  LocalWasmResult,
} from "./localExport";

const HIGH_FIDELITY_STORAGE_KEY = "lumina_localWasmHighFidelity";
const PREVIEW_PROGRESS_LIMIT = 8;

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

export interface SavedLocalWasmPreview {
  result: LocalWasmPreviewResult;
  /** Identifies the image, project resources and plan this preview belongs to. */
  planKey: string;
}

export interface LocalWasmPreviewRunState {
  running: boolean;
  /** Plan the run was started for; a plan change invalidates the run. */
  planKey: string | null;
  progress: LocalWasmProgress[];
  error: string | null;
}

const IDLE_PREVIEW_RUN: LocalWasmPreviewRunState = {
  running: false,
  planKey: null,
  progress: [],
  error: null,
};

interface LocalWasmUiState {
  open: boolean;
  /** Start generation as soon as the dialog has a ready runtime and plan. */
  autoStart: boolean;
  /** Pixel scale choice shared by the dialog and the center preview panel. */
  highFidelity: boolean;
  /** Last completed local export; bytes stay in memory until the plan changes. */
  lastResult: SavedLocalWasmResult | null;
  /** Last completed preview-only run; it never carries a 3MF. */
  preview: SavedLocalWasmPreview | null;
  previewRun: LocalWasmPreviewRunState;
  setOpen: (open: boolean) => void;
  openDialog: (autoStart?: boolean) => void;
  closeDialog: () => void;
  setHighFidelity: (highFidelity: boolean) => void;
  setLastResult: (saved: SavedLocalWasmResult | null) => void;
  beginPreviewRun: (planKey: string) => void;
  pushPreviewProgress: (event: LocalWasmProgress) => void;
  setPreviewResult: (saved: SavedLocalWasmPreview) => void;
  setPreviewError: (error: string) => void;
  resetPreview: () => void;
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
  preview: null,
  previewRun: IDLE_PREVIEW_RUN,
  setOpen: (open) => set({ open }),
  openDialog: (autoStart = false) => set({ open: true, autoStart }),
  closeDialog: () => set({ open: false, autoStart: false }),
  setHighFidelity: (highFidelity) => {
    persistHighFidelity(highFidelity);
    set({ highFidelity });
  },
  setLastResult: (lastResult) => set({ lastResult }),
  beginPreviewRun: (planKey) => set({
    preview: null,
    previewRun: {
      running: true,
      planKey,
      progress: [],
      error: null,
    },
  }),
  pushPreviewProgress: (event) => set((state) => {
    const progress = [...state.previewRun.progress, event];
    return {
      previewRun: {
        ...state.previewRun,
        progress: progress.length > PREVIEW_PROGRESS_LIMIT
          ? progress.slice(-PREVIEW_PROGRESS_LIMIT)
          : progress,
      },
    };
  }),
  setPreviewResult: (preview) => set({
    preview,
    previewRun: {
      running: false,
      planKey: preview.planKey,
      progress: [],
      error: null,
    },
  }),
  setPreviewError: (error) => set((state) => ({
    previewRun: {
      ...state.previewRun,
      running: false,
      error,
    },
  })),
  resetPreview: () => set({ preview: null, previewRun: IDLE_PREVIEW_RUN }),
}));

export function openLocalWasmDialog(autoStart = false): void {
  useLocalWasmUi.getState().openDialog(autoStart);
}

export function closeLocalWasmDialog(): void {
  useLocalWasmUi.getState().closeDialog();
}
