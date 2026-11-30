import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../api/fiveColor", () => ({
  fetchBaseColors: vi.fn(),
  queryFiveColor: vi.fn(),
  matchFiveColorByHex: vi.fn(),
  generateRecipeSwatch: vi.fn(),
}));
vi.mock("../wasmLocal/localFiveColor", () => ({
  fetchLocalBaseColors: vi.fn(),
  queryLocalFiveColor: vi.fn(),
  matchLocalFiveColorByHex: vi.fn(),
  generateLocalRecipeSwatch: vi.fn(),
}));

import { fetchBaseColors, generateRecipeSwatch, matchFiveColorByHex, queryFiveColor } from "../api/fiveColor";
import {
  fetchLocalBaseColors,
  generateLocalRecipeSwatch,
  matchLocalFiveColorByHex,
  queryLocalFiveColor,
} from "../wasmLocal/localFiveColor";
import { useFiveColorStore } from "../stores/fiveColorStore";
import { useSettingsStore, DEFAULT_SETTINGS } from "../stores/settingsStore";
import type { BaseColorsResponse, FiveColorCardCoordinate } from "../api/types";
import { tRuntime } from "../i18n/runtime";
import { LocalLutError } from "../wasmLocal/localLutTypes";

const mockFetchBaseColors = vi.mocked(fetchBaseColors);
const mockQueryFiveColor = vi.mocked(queryFiveColor);
const mockMatchFiveColorByHex = vi.mocked(matchFiveColorByHex);
const mockGenerateRecipeSwatch = vi.mocked(generateRecipeSwatch);
const mockFetchLocalBaseColors = vi.mocked(fetchLocalBaseColors);
const mockQueryLocalFiveColor = vi.mocked(queryLocalFiveColor);
const mockMatchLocalFiveColorByHex = vi.mocked(matchLocalFiveColorByHex);
const mockGenerateLocalRecipeSwatch = vi.mocked(generateLocalRecipeSwatch);

const BASE: BaseColorsResponse = {
  lut_name: "local-8c",
  color_count: 8,
  colors: [
    { index: 0, rgb: [255, 255, 255], name: "白", hex: "#FFFFFF" },
    { index: 1, rgb: [0, 151, 218], name: "青", hex: "#0097DA" },
    { index: 2, rgb: [223, 96, 163], name: "品红", hex: "#DF60A3" },
    { index: 3, rgb: [243, 239, 47], name: "黄", hex: "#F3EF2F" },
    { index: 4, rgb: [54, 54, 54], name: "黑", hex: "#363636" },
    { index: 5, rgb: [224, 85, 79], name: "红", hex: "#E0554F" },
    { index: 6, rgb: [60, 89, 209], name: "蓝", hex: "#3C59D1" },
    { index: 7, rgb: [110, 202, 98], name: "绿", hex: "#6ECA62" },
  ],
  combinations: [[0, 0, 0, 1, 3]],
};

function cardCoordinate(): FiveColorCardCoordinate {
  return {
    card_index: 0,
    card_label: "A",
    page_index: 0,
    page_label: "A",
    grid_size: 37,
    data_rows: 37,
    data_cols: 37,
    row: 3,
    col: 12,
    data_row: 3,
    data_col: 12,
    display_row: 4,
    display_col: 13,
    physical_row: 4,
    physical_col: 13,
    row_index: 123,
  };
}

function resetStore() {
  useFiveColorStore.setState({
    lutName: "",
    baseColors: [],
    combinations: null,
    selectedIndices: [],
    manualSelectedIndices: [],
    selectionSource: "manual",
    queryResult: null,
    isLoading: false,
    error: null,
    collectedRecipes: [],
    swatchBlockSize: 15,
    swatchGap: 2,
    swatchCols: 0,
    swatchStructureMode: "Single-sided",
    isGeneratingSwatch: false,
    swatchDownloadUrl: null,
    swatchPreviewUrl: null,
  });
}

describe("fiveColorStore in LOCAL_ONLY", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    resetStore();
    useSettingsStore.setState({ ...DEFAULT_SETTINGS });
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:local-five-color-swatch"),
      revokeObjectURL: vi.fn(),
    });
  });

  it("loads base colors from the local IndexedDB-backed bridge", async () => {
    mockFetchLocalBaseColors.mockResolvedValueOnce(BASE);

    await useFiveColorStore.getState().loadBaseColors("local-8c");

    expect(mockFetchLocalBaseColors).toHaveBeenCalledWith("local-8c");
    expect(mockFetchBaseColors).not.toHaveBeenCalled();
    expect(useFiveColorStore.getState().baseColors).toEqual(BASE.colors);
    expect(useFiveColorStore.getState().combinations).toEqual(BASE.combinations);
    expect(useFiveColorStore.getState().isLoading).toBe(false);
  });

  it("queries and matches through the local engine", async () => {
    mockFetchLocalBaseColors.mockResolvedValueOnce(BASE);
    await useFiveColorStore.getState().loadBaseColors("local-8c");
    useFiveColorStore.setState({
      selectedIndices: [0, 0, 0, 1, 3],
      manualSelectedIndices: [0, 0, 0, 1, 3],
    });
    mockQueryLocalFiveColor.mockResolvedValueOnce({
      found: true,
      selected_indices: [0, 0, 0, 1, 3],
      result_rgb: [167, 225, 137],
      result_hex: "#A7E189",
      row_index: 3,
      message: "找到匹配！行索引: 3",
      source: "",
    });
    mockMatchLocalFiveColorByHex.mockResolvedValueOnce({
      found: true,
      selected_indices: [0, 0, 2, 3, 2],
      result_rgb: [167, 225, 137],
      result_hex: "#A7E189",
      row_index: 123,
      message: "找到最近匹配！行索引: 123",
      source: "",
      target_rgb: [245, 68, 104],
      target_hex: "#F54468",
      matched_rgb: [245, 68, 104],
      matched_hex: "#F54468",
      delta_e: 0,
      coordinate: cardCoordinate(),
      neighborhood: [],
    });

    await useFiveColorStore.getState().submitQuery();
    await useFiveColorStore.getState().matchColorByHex("#F54468");

    expect(mockQueryLocalFiveColor).toHaveBeenCalledWith({
      lut_name: "local-8c",
      selected_indices: [0, 0, 0, 1, 3],
    });
    expect(mockMatchLocalFiveColorByHex).toHaveBeenCalledWith({
      lut_name: "local-8c",
      target_hex: "#F54468",
      neighborhood_radius: 2,
    });
    expect(mockQueryFiveColor).not.toHaveBeenCalled();
    expect(mockMatchFiveColorByHex).not.toHaveBeenCalled();
    const state = useFiveColorStore.getState();
    expect(state.queryResult?.result_hex).toBe("#A7E189");
    expect(state.selectedIndices).toEqual([0, 0, 2, 3, 2]);
    expect(state.selectionSource).toBe("target-match");
  });

  it("generates a local swatch blob and preview without the swatch API", async () => {
    useFiveColorStore.setState({
      lutName: "local-8c",
      collectedRecipes: [
        {
          id: "recipe-1",
          selectedIndices: [0, 0, 2, 3, 2],
          resultHex: "#A7E189",
          baseColorNames: BASE.colors.map((color) => color.name),
          baseColorHexes: BASE.colors.map((color) => color.hex),
          label: "白 → 白 → 品红 → 黄 → 品红",
        },
      ],
    });
    mockGenerateLocalRecipeSwatch.mockResolvedValueOnce({
      bytes: new Uint8Array([80, 75, 3, 4]),
      previewUrl: "data:image/png;base64,cHNldWRv",
      recipeCount: 1,
      message: "Generated 1 recipe swatch(es)",
    });

    await useFiveColorStore.getState().generateSwatch();

    expect(mockGenerateLocalRecipeSwatch).toHaveBeenCalledOnce();
    expect(mockGenerateRecipeSwatch).not.toHaveBeenCalled();
    expect(useFiveColorStore.getState().swatchDownloadUrl).toBe(
      "blob:local-five-color-swatch",
    );
    expect(useFiveColorStore.getState().swatchPreviewUrl).toBe(
      "data:image/png;base64,cHNldWRv",
    );
    expect(useFiveColorStore.getState().isGeneratingSwatch).toBe(false);
  });

  it("maps a missing local LUT to the localized library error", async () => {
    mockFetchLocalBaseColors.mockRejectedValueOnce(
      new LocalLutError("lut-not-found", "gone"),
    );

    await useFiveColorStore.getState().loadBaseColors("gone");

    expect(useFiveColorStore.getState().error).toBe(
      tRuntime("local_lut_error_not_found"),
    );
    expect(mockFetchBaseColors).not.toHaveBeenCalled();
  });
});
