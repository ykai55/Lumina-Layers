import { beforeEach, describe, expect, it, vi } from "vitest";

const mockListLocalLutCatalog = vi.fn();
const mockFetchLocalLutDetails = vi.fn();
const mockApiFetchLutDetailsCatalog = vi.fn();
const mockApiFetchLutDetails = vi.fn();

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../wasmLocal/localLutCatalog", () => ({
  listLocalLutCatalog: (...args: unknown[]) => mockListLocalLutCatalog(...args),
  localLutDetailsCatalog: (
    entries: Array<{
      entry: { id: string; colorMode: string };
      displayName: string;
    }>,
  ) => [
    {
      manufacturer: "Local",
      items: entries.map((entry) => ({
        name: entry.displayName,
        path: entry.entry.id,
        color_mode: entry.entry.colorMode,
        source_kind: "legacy_lookup",
        manufacturer: "Local",
        material_type: "",
        manufacturer_source: "local-library",
        material_source: "local-library",
        search_tokens: [entry.displayName.toLowerCase()],
      })),
    },
  ],
}));
vi.mock("../wasmLocal/localLutOperations", () => ({
  fetchLocalLutDetails: (...args: unknown[]) => mockFetchLocalLutDetails(...args),
}));
vi.mock("../api/lut", () => ({
  fetchLutDetailsCatalog: (...args: unknown[]) =>
    mockApiFetchLutDetailsCatalog(...args),
  fetchLutDetails: (...args: unknown[]) => mockApiFetchLutDetails(...args),
}));

import { useLutDetailsStore } from "../stores/lutDetailsStore";

const ENTRIES = [
  {
    entry: {
      id: "id-local",
      name: "local-six",
      fileName: "local-six.npy",
      colorMode: "6-Color (CMYWGK 1296)",
    },
    displayName: "local-six",
  },
];

const DETAIL = {
  name: "local-six",
  path: "local-six",
  manufacturer: "Local",
  manufacturer_source: "local-library",
  material_type: "",
  material_source: "local-library",
  color_mode: "6-Color (CMYWGK 1296)",
  color_count: 1296,
  source_kind: "legacy_lookup",
  schema_version: "1.0",
  capabilities: ["legacy_lookup"],
  supported_modes: [],
  raw_metadata: {},
  palette: [],
  coverage_stats: {
    entry_count: 1296,
    plotted_point_count: 1296,
    l_range: { min: 0, max: 100 },
    a_range: { min: -40, max: 70 },
    b_range: { min: -43, max: 83 },
    r_range: { min: 0, max: 255 },
    g_range: { min: 0, max: 255 },
    b_rgb_range: { min: 0, max: 255 },
  },
  lab_points: [],
  lab_points_3d: [],
  lab_hull: [],
  rgb_points: [],
  max_color_layers: 5,
  layer_height_mm: 0.08,
  line_width_mm: 0.42,
  base_layers: 10,
  base_channel_idx: 0,
  layer_order: "Top2Bottom",
};

describe("useLutDetailsStore in LOCAL_ONLY", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListLocalLutCatalog.mockResolvedValue(ENTRIES);
    mockFetchLocalLutDetails.mockResolvedValue(DETAIL);
    useLutDetailsStore.setState({
      catalog: [],
      catalogLoading: false,
      selectedManufacturer: "",
      selectedLutName: "",
      loadedLutName: "",
      query: "",
      detail: null,
      detailLoading: false,
      error: null,
      errorKind: null,
      hasLoadedDetail: false,
      isSelectionDirty: false,
      canLoadSelectedLut: false,
    });
  });

  it("builds the local catalog and loads details through the bridge", async () => {
    await useLutDetailsStore.getState().fetchCatalog();

    const state = useLutDetailsStore.getState();
    expect(state.catalog).toHaveLength(1);
    expect(state.catalog[0]?.manufacturer).toBe("Local");
    expect(state.selectedLutName).toBe("local-six");
    expect(mockApiFetchLutDetailsCatalog).not.toHaveBeenCalled();

    await useLutDetailsStore.getState().loadSelectedLut();

    expect(mockFetchLocalLutDetails).toHaveBeenCalledWith("id-local", "local-six");
    expect(useLutDetailsStore.getState().detail?.color_count).toBe(1296);
    expect(useLutDetailsStore.getState().loadedLutName).toBe("local-six");
    expect(mockApiFetchLutDetails).not.toHaveBeenCalled();
  });

  it("reports local detail failures with the local error", async () => {
    mockFetchLocalLutDetails.mockRejectedValueOnce(new Error("local details broke"));
    await useLutDetailsStore.getState().fetchCatalog();
    await useLutDetailsStore.getState().loadSelectedLut();

    expect(useLutDetailsStore.getState().error).toBe("local details broke");
    expect(useLutDetailsStore.getState().errorKind).toBe("detail");
    expect(mockApiFetchLutDetails).not.toHaveBeenCalled();
  });
});
