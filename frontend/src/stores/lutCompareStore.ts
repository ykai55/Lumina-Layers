import { includeProjectLuts } from "../project/workflowRuntime";
import { create } from "zustand";
import type { CompareResponse, LutInfo, LutInfoResponse } from "../api/types";
import { compareLuts, fetchLutInfo } from "../api/lut";
import { fetchLutList as apiFetchLutList } from "../api/converter";
import { lutErrorToVisibleMessage } from "./lutErrorMessages";
import { LOCAL_ONLY } from "../wasmLocal/localMode";
import {
  listLocalLutCatalog,
  localLutInfo,
} from "../wasmLocal/localLutCatalog";
import {
  compareLocalLuts,
  fetchLocalLutInfo,
} from "../wasmLocal/localLutOperations";

export interface LutCompareState {
  lutList: LutInfo[];
  lutListLoading: boolean;
  lutAName: string;
  lutBName: string;
  lutAInfo: LutInfoResponse | null;
  lutBInfo: LutInfoResponse | null;
  lutAInfoLoading: boolean;
  lutBInfoLoading: boolean;
  comparing: boolean;
  compareResult: CompareResponse | null;
  error: string | null;
}

export interface LutCompareActions {
  fetchLutList: () => Promise<void>;
  selectLutA: (name: string) => Promise<void>;
  selectLutB: (name: string) => Promise<void>;
  executeCompare: () => Promise<void>;
  clearError: () => void;
}

const DEFAULT_STATE: LutCompareState = {
  lutList: [],
  lutListLoading: false,
  lutAName: "",
  lutBName: "",
  lutAInfo: null,
  lutBInfo: null,
  lutAInfoLoading: false,
  lutBInfoLoading: false,
  comparing: false,
  compareResult: null,
  error: null,
};

export const useLutCompareStore = create<LutCompareState & LutCompareActions>(
  (set, get) => ({
    ...DEFAULT_STATE,

    fetchLutList: async () => {
      set({ lutListLoading: true, error: null });
      try {
        if (LOCAL_ONLY) {
          const catalog = await listLocalLutCatalog();
          set({
            lutList: catalog.map(localLutInfo),
            lutListLoading: false,
            error: null,
          });
          return;
        }
        const response = await apiFetchLutList();
        set({ lutList: includeProjectLuts("lut-compare", response.luts, get().lutList), lutListLoading: false, error: null });
      } catch (err) {
        set({
          lutListLoading: false,
          error: lutErrorToVisibleMessage(err),
        });
      }
    },

    selectLutA: async (name: string) => {
      set({
        lutAName: name,
        lutAInfo: null,
        lutAInfoLoading: Boolean(name),
        compareResult: null,
        error: null,
      });

      if (!name) {
        return;
      }

      try {
        const entryId = get().lutList.find((lut) => lut.name === name)?.path;
        if (LOCAL_ONLY && !entryId) {
          throw new Error("The selected local LUT is no longer in the library");
        }
        const info = LOCAL_ONLY && entryId
          ? await fetchLocalLutInfo(entryId)
          : await fetchLutInfo(name, "lut-compare");
        if (get().lutAName !== name) {
          return;
        }
        set({
          lutAInfo: info,
          lutAInfoLoading: false,
        });
      } catch (err) {
        if (get().lutAName !== name) {
          return;
        }
        set({
          lutAInfoLoading: false,
          error: lutErrorToVisibleMessage(err),
        });
      }
    },

    selectLutB: async (name: string) => {
      set({
        lutBName: name,
        lutBInfo: null,
        lutBInfoLoading: Boolean(name),
        compareResult: null,
        error: null,
      });

      if (!name) {
        return;
      }

      try {
        const entryId = get().lutList.find((lut) => lut.name === name)?.path;
        if (LOCAL_ONLY && !entryId) {
          throw new Error("The selected local LUT is no longer in the library");
        }
        const info = LOCAL_ONLY && entryId
          ? await fetchLocalLutInfo(entryId)
          : await fetchLutInfo(name, "lut-compare");
        if (get().lutBName !== name) {
          return;
        }
        set({
          lutBInfo: info,
          lutBInfoLoading: false,
        });
      } catch (err) {
        if (get().lutBName !== name) {
          return;
        }
        set({
          lutBInfoLoading: false,
          error: lutErrorToVisibleMessage(err),
        });
      }
    },

    executeCompare: async () => {
      const { lutAName, lutBName } = get();
      if (!lutAName || !lutBName) {
        return;
      }

      set({
        comparing: true,
        compareResult: null,
        error: null,
      });

      try {
        if (LOCAL_ONLY) {
          const { lutList } = get();
          const idA = lutList.find((lut) => lut.name === lutAName)?.path;
          const idB = lutList.find((lut) => lut.name === lutBName)?.path;
          if (!idA || !idB) {
            throw new Error("The selected local LUTs are no longer in the library");
          }
          const result = await compareLocalLuts({
            idA,
            idB,
            nameA: lutAName,
            nameB: lutBName,
            topN: 10,
          });
          set({
            compareResult: result,
            comparing: false,
          });
          return;
        }
        const result = await compareLuts({
          lut_a_name: lutAName,
          lut_b_name: lutBName,
          top_n: 10,
        });
        set({
          compareResult: result,
          comparing: false,
        });
      } catch (err) {
        set({
          comparing: false,
          error: lutErrorToVisibleMessage(err),
        });
      }
    },

    clearError: () => set({ error: null }),
  })
);
