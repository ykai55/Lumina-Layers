import { beforeEach, describe, expect, it, vi } from "vitest";

const mockListLocalLutCatalog = vi.fn();
const mockFetchLocalLutInfo = vi.fn();
const mockCompareLocalLuts = vi.fn();
const mockApiFetchLutList = vi.fn();
const mockApiFetchLutInfo = vi.fn();
const mockApiCompareLuts = vi.fn();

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
  compareLocalLuts: (...args: unknown[]) => mockCompareLocalLuts(...args),
}));
vi.mock("../api/lut", () => ({
  fetchLutInfo: (...args: unknown[]) => mockApiFetchLutInfo(...args),
  compareLuts: (...args: unknown[]) => mockApiCompareLuts(...args),
}));
vi.mock("../api/converter", () => ({
  fetchLutList: (...args: unknown[]) => mockApiFetchLutList(...args),
}));

import { useLutCompareStore } from "../stores/lutCompareStore";

const ENTRIES = [
  {
    entry: {
      id: "id-two",
      name: "two",
      fileName: "two.npy",
      colorMode: "6-Color (CMYWGK 1296)",
    },
    displayName: "two",
  },
  {
    entry: {
      id: "id-three",
      name: "three",
      fileName: "three.npy",
      colorMode: "6-Color (RYBWGK 1296)",
    },
    displayName: "three",
  },
];

const COMPARE_RESULT = {
  status: "success",
  message: "Compared 127 shared recipes between two and three",
  lut_a_name: "two",
  lut_b_name: "three",
  lut_a_mode: "6-Color",
  lut_b_mode: "6-Color",
  stats: {
    matched_recipe_count: 127,
    recipe_coverage_a: 0.1,
    recipe_coverage_b: 0.1,
    mean_delta_e00: 9.7,
    median_delta_e00: 9.5,
    p95_delta_e00: 16.9,
    max_delta_e00: 19.2,
    identical_rgb_count: 2,
    recipes_only_in_a: 1169,
    recipes_only_in_b: 1169,
  },
  warnings: [],
  worst_diffs: [],
};

describe("useLutCompareStore in LOCAL_ONLY", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListLocalLutCatalog.mockResolvedValue(ENTRIES);
    mockFetchLocalLutInfo.mockImplementation((id: string) =>
      Promise.resolve({
        name: id === "id-two" ? "two" : "three",
        color_mode:
          id === "id-two"
            ? "6-Color (CMYWGK 1296)"
            : "6-Color (RYBWGK 1296)",
        color_count: 1296,
      }),
    );
    mockCompareLocalLuts.mockResolvedValue(COMPARE_RESULT);
    useLutCompareStore.setState({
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
    });
  });

  it("lists, selects and compares local LUTs without /api", async () => {
    await useLutCompareStore.getState().fetchLutList();
    expect(useLutCompareStore.getState().lutList.map((lut) => lut.path)).toEqual([
      "id-two",
      "id-three",
    ]);

    await useLutCompareStore.getState().selectLutA("two");
    await useLutCompareStore.getState().selectLutB("three");
    expect(mockFetchLocalLutInfo).toHaveBeenNthCalledWith(1, "id-two");
    expect(mockFetchLocalLutInfo).toHaveBeenNthCalledWith(2, "id-three");
    expect(useLutCompareStore.getState().lutAInfo?.color_mode).toBe(
      "6-Color (CMYWGK 1296)",
    );

    await useLutCompareStore.getState().executeCompare();
    expect(mockCompareLocalLuts).toHaveBeenCalledWith({
      idA: "id-two",
      idB: "id-three",
      nameA: "two",
      nameB: "three",
      topN: 10,
    });
    expect(useLutCompareStore.getState().compareResult?.stats.matched_recipe_count).toBe(
      127,
    );
    expect(mockApiFetchLutList).not.toHaveBeenCalled();
    expect(mockApiFetchLutInfo).not.toHaveBeenCalled();
    expect(mockApiCompareLuts).not.toHaveBeenCalled();
  });

  it("reports local operation failures without falling back to /api", async () => {
    mockCompareLocalLuts.mockRejectedValueOnce(new Error("local compare broke"));
    await useLutCompareStore.getState().fetchLutList();
    useLutCompareStore.setState({ lutAName: "two", lutBName: "three" });

    await useLutCompareStore.getState().executeCompare();

    expect(useLutCompareStore.getState().error).toBe("local compare broke");
    expect(mockApiCompareLuts).not.toHaveBeenCalled();
  });
});
