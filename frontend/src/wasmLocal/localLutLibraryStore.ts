/*
 * UI state for the browser-local LUT library. The store only talks to
 * IndexedDB through `localLutStorage`; it never calls the conversion backend.
 */

import { create } from "zustand";
import { useConverterStore } from "../stores/converter";
import {
  deleteLocalLut,
  importLocalLutFile,
  listLocalLuts,
  type LocalLutEntry,
} from "./localLutStorage";
import type { LocalLutErrorCode } from "./localLutParser";

export interface LocalLutUiError {
  code: LocalLutErrorCode;
  detail?: string;
}

interface LocalLutLibraryState {
  items: LocalLutEntry[];
  loading: boolean;
  loaded: boolean;
  importing: boolean;
  deletingId: string | null;
  error: LocalLutUiError | null;
  lastImportedName: string | null;
}

interface LocalLutLibraryActions {
  load: () => Promise<void>;
  importFile: (file: File) => Promise<void>;
  remove: (id: string) => Promise<void>;
  clearError: () => void;
  clearLastImported: () => void;
}

const DEFAULT_STATE: LocalLutLibraryState = {
  items: [],
  loading: false,
  loaded: false,
  importing: false,
  deletingId: null,
  error: null,
  lastImportedName: null,
};

function sortEntries(entries: LocalLutEntry[]): LocalLutEntry[] {
  return [...entries].sort((left, right) =>
    right.importedAt.localeCompare(left.importedAt) ||
    left.name.localeCompare(right.name),
  );
}

function toUiError(error: unknown): LocalLutUiError {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    const record = error as { code: LocalLutErrorCode; message?: unknown };
    return {
      code: record.code,
      detail: typeof record.message === "string" ? record.message : undefined,
    };
  }
  return {
    code: "storage-failed",
    detail: error instanceof Error ? error.message : String(error),
  };
}

export const useLocalLutLibraryStore = create<
  LocalLutLibraryState & LocalLutLibraryActions
>((set, get) => ({
  ...DEFAULT_STATE,

  load: async () => {
    if (get().loading) return;
    set({ loading: true, error: null });
    try {
      const items = await listLocalLuts();
      set({ items, loading: false, loaded: true });
    } catch (error) {
      set({ loading: false, error: toUiError(error) });
    }
  },

  importFile: async (file: File) => {
    set({ importing: true, error: null, lastImportedName: null });
    try {
      const entry = await importLocalLutFile(file);
      set((state) => ({
        items: sortEntries([entry, ...state.items]),
        importing: false,
        loaded: true,
        lastImportedName: entry.name,
      }));
    } catch (error) {
      set({ importing: false, error: toUiError(error) });
    }
  },

  remove: async (id: string) => {
    set({ deletingId: id, error: null });
    try {
      await deleteLocalLut(id);
      if (useConverterStore.getState().localLutId === id) {
        useConverterStore.getState().setLocalLutSelection(null);
      }
      set((state) => ({
        items: state.items.filter((item) => item.id !== id),
        deletingId: null,
      }));
    } catch (error) {
      set({ deletingId: null, error: toUiError(error) });
    }
  },

  clearError: () => set({ error: null }),
  clearLastImported: () => set({ lastImportedName: null }),
}));

/** Test helper: reset in-memory state without touching IndexedDB. */
export function resetLocalLutLibraryStore(): void {
  useLocalLutLibraryStore.setState({ ...DEFAULT_STATE });
}
