import { beforeEach, describe, expect, it, vi } from "vitest";

const mockListLocalLutCatalog = vi.fn();
const mockFetchLocalLutInfo = vi.fn();
const mockMergeLocalLuts = vi.fn();
const mockImportLocalLutBytes = vi.fn();
const mockLoadLocalLibrary = vi.fn();
const mockSaveGeneratedFile = vi.fn();
const mockApiFetchLutList = vi.fn();
const mockApiFetchLutInfo = vi.fn();
const mockApiMergeLuts = vi.fn();

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../wasmLocal/localLutCatalog", () => ({
  listLocalLutCatalog: (...args: unknown[]) => mockListLocalLutCatalog(...args),
  localLutInfo: (entry: {
    entry: { id: string; colorMode: string };
    displayName: string;
  }) => ({
    name: entry.displayName,
    color_mode: entry.entry.colorMode,
    path: entry.entry.id,
  }),
}));
vi.mock("../wasmLocal/localLutOperations", () => ({
  fetchLocalLutInfo: (...args: unknown[]) => mockFetchLocalLutInfo(...args),
  mergeLocalLuts: (...args: unknown[]) => mockMergeLocalLuts(...args),
}));
vi.mock("../wasmLocal/localLutStorage", () => ({
  importLocalLutBytes: (...args: unknown[]) => mockImportLocalLutBytes(...args),
}));
vi.mock("../wasmLocal/localLutLibraryStore", () => ({
  useLocalLutLibraryStore: {
    getState: () => ({ load: mockLoadLocalLibrary }),
  },
}));
vi.mock("../utils/saveGeneratedFile", () => ({
  saveGeneratedFile: (...args: unknown[]) => mockSaveGeneratedFile(...args),
}));
vi.mock("../api/lut", () => ({
  fetchLutInfo: (...args: unknown[]) => mockApiFetchLutInfo(...args),
  mergeLuts: (...args: unknown[]) => mockApiMergeLuts(...args),
}));
vi.mock("../api/converter", () => ({
  fetchLutList: (...args: unknown[]) => mockApiFetchLutList(...args),
}));
vi.mock("../stores/converter", () => ({
  useConverterStore: {
    getState: () => ({
      fetchLutList: () => {
        throw new Error("converter backend list must not run in LOCAL_ONLY");
      },
    }),
  },
}));

import { useLutManagerStore } from "../stores/lutManagerStore";

const ENTRIES = [
  {
    entry: {
      id: "id-six-cmyw",
      name: "six-cmyw",
      fileName: "six-cmyw.npy",
      colorMode: "6-Color (CMYWGK 1296)",
    },
    displayName: "six-cmyw",
  },
  {
    entry: {
      id: "id-four",
      name: "four",
      fileName: "four.npy",
      colorMode: "4-Color (CMYW)",
    },
    displayName: "four",
  },
];

function infoFor(name: string, mode: string) {
  return {
    name,
    color_mode: mode,
    color_count: 1296,
    capabilities: ["legacy_lookup"],
  };
}

describe("useLutManagerStore in LOCAL_ONLY", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListLocalLutCatalog.mockResolvedValue(ENTRIES);
    mockFetchLocalLutInfo.mockImplementation((id: string) =>
      Promise.resolve(
        id === "id-six-cmyw"
          ? infoFor("six-cmyw", "6-Color (CMYWGK 1296)")
          : infoFor("four", "4-Color (CMYW)"),
      ),
    );
    mockMergeLocalLuts.mockResolvedValue({
      response: {
        status: "success",
        message: "Merged 2320 colors → 2290 colors",
        filename: "Merged_6-Color+4-Color_20261130_120000.npz",
        stats: {
          total_before: 2320,
          total_after: 2290,
          exact_dupes: 30,
          similar_removed: 0,
        },
      },
      bytes: new Uint8Array([1, 2, 3]),
      fileName: "Merged_6-Color+4-Color_20261130_120000.npz",
      format: "npz",
    });
    mockImportLocalLutBytes.mockResolvedValue({
      id: "merged-id",
      name: "Merged_6-Color+4-Color_20261130_120000",
    });
    useLutManagerStore.setState({
      lutList: [],
      lutListLoading: false,
      primaryName: "",
      primaryInfo: null,
      primaryLoading: false,
      secondaryNames: [],
      secondaryInfos: new Map(),
      filteredSecondaryOptions: [],
      dedupThreshold: 3.0,
      merging: false,
      mergeResult: null,
      mergeDownload: null,
      error: null,
    });
  });

  it("loads the local library and selects a secondary without /api", async () => {
    await useLutManagerStore.getState().fetchLutList();

    expect(useLutManagerStore.getState().lutList).toEqual([
      { name: "six-cmyw", color_mode: "6-Color (CMYWGK 1296)", path: "id-six-cmyw" },
      { name: "four", color_mode: "4-Color (CMYW)", path: "id-four" },
    ]);
    expect(mockApiFetchLutList).not.toHaveBeenCalled();

    await useLutManagerStore.getState().selectPrimary("six-cmyw");
    expect(mockFetchLocalLutInfo).toHaveBeenCalledWith("id-six-cmyw");
    expect(useLutManagerStore.getState().primaryInfo?.color_mode).toBe(
      "6-Color (CMYWGK 1296)",
    );
    expect(useLutManagerStore.getState().filteredSecondaryOptions).toEqual([
      "four",
    ]);

    useLutManagerStore.getState().setSecondaryNames(["four"]);
    await vi.waitFor(() =>
      expect(useLutManagerStore.getState().secondaryInfos.size).toBe(1),
    );
    expect(mockFetchLocalLutInfo).toHaveBeenCalledWith("id-four");
    expect(mockApiFetchLutInfo).not.toHaveBeenCalled();
  });

  it("merges locally, imports the merged file and exposes a download", async () => {
    await useLutManagerStore.getState().fetchLutList();
    await useLutManagerStore.getState().selectPrimary("six-cmyw");
    useLutManagerStore.getState().setSecondaryNames(["four"]);
    await useLutManagerStore.getState().executeMerge();

    expect(mockMergeLocalLuts).toHaveBeenCalledWith({
      primaryId: "id-six-cmyw",
      secondaryIds: ["id-four"],
      dedupThreshold: 3.0,
      sourceNames: ["six-cmyw", "four"],
    });
    expect(mockImportLocalLutBytes).toHaveBeenCalledWith(
      "Merged_6-Color+4-Color_20261130_120000.npz",
      new Uint8Array([1, 2, 3]),
    );
    expect(mockLoadLocalLibrary).toHaveBeenCalled();
    expect(mockApiMergeLuts).not.toHaveBeenCalled();

    const state = useLutManagerStore.getState();
    expect(state.mergeResult?.stats.total_after).toBe(2290);
    expect(state.mergeDownload).toEqual({
      bytes: new Uint8Array([1, 2, 3]),
      filename: "Merged_6-Color+4-Color_20261130_120000.npz",
    });

    await state.downloadMergeResult();
    expect(mockSaveGeneratedFile).toHaveBeenCalledWith(
      expect.any(Blob),
      "Merged_6-Color+4-Color_20261130_120000.npz",
      "project",
    );
  });
});
