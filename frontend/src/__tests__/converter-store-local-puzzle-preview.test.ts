import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  convertPreview: vi.fn(),
  convertGeneratePuzzle: vi.fn(),
  fetchExportMaterialSelection: vi.fn(),
  fetchGradientGroups: vi.fn(),
  fetchSessionLutInfo: vi.fn(),
  resolveLocalBridgePreviewResources: vi.fn(),
}));

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../wasmLocal/localBridgeResources", () => ({
  resolveLocalBridgePreviewResources: mocks.resolveLocalBridgePreviewResources,
}));
vi.mock("../api/converter", async () => ({
  ...await vi.importActual<typeof import("../api/converter")>("../api/converter"),
  convertPreview: mocks.convertPreview,
  convertGeneratePuzzle: mocks.convertGeneratePuzzle,
  fetchExportMaterialSelection: mocks.fetchExportMaterialSelection,
  fetchGradientGroups: mocks.fetchGradientGroups,
}));
vi.mock("../api/lut", async () => ({
  ...await vi.importActual<typeof import("../api/lut")>("../api/lut"),
  fetchSessionLutInfo: mocks.fetchSessionLutInfo,
}));

const readyMaterialSelection = {
  ready: true,
  slicer_id: "BambuStudio",
  machine_uid: "bbl:bambu-lab-h2d",
  nozzle_uid: "nozzle:0.4mm",
  device_profile_id: "BambuStudio:bbl:bambu-lab-h2d:0.4",
  machine_profile_id: "bbl:bambu-lab-h2d",
  build_plate_uid: "plate:textured-pei",
  materials: [],
  build_plates: [],
  issues: [],
};

function seedLocalPuzzleState() {
  return {
    imageFile: new File([new Uint8Array([137, 80, 78, 71])], "puzzle.png", {
      type: "image/png",
    }),
    imagePreviewUrl: "blob:puzzle-source",
    source_version: "legacy" as const,
    localLutId: "lut-1",
    lut_name: "Local four color",
    lut_names: ["Local four color"],
    target_width_mm: 60,
    target_height_mm: 40,
    aspectRatio: 1.5,
    sessionId: null,
    puzzleEnabled: true,
    puzzleStyle: "regular" as const,
    puzzleSizingMode: "grid" as const,
    puzzleRows: 2,
    puzzleCols: 2,
    batchMode: false,
    largeFormatEnabled: false,
    modelSurfaceEnabled: false,
    enable_relief: false,
    enable_outline: false,
    enable_cloisonne: false,
    enable_coating: false,
    replacePreviewLoading: false,
    contentCommitStatus: "idle" as const,
    contentCommitOperationId: null,
    selectionDocument: null,
    replacement_regions: [],
    recipe_overrides: [],
    free_color_set: new Set<string>(),
    colorRemapMap: {},
    error: null,
    isLoading: false,
    isGenerating: false,
    downloadUrl: null,
    threemfDiskPath: null,
  };
}

describe("local puzzle generation through the generic preview session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveLocalBridgePreviewResources.mockResolvedValue({
      lut: new File([new Uint8Array([1, 2, 3])], "local-lut.npz", {
        type: "application/octet-stream",
      }),
      materials: null,
    });
    mocks.convertPreview.mockResolvedValue({
      status: "ok",
      message: "Preview",
      session_id: "bridge-puzzle-session",
      preview_url: "/api/files/puzzle-preview.png",
      preview_glb_url: null,
      palette: [],
      dimensions: { width: 60, height: 40 },
      warnings: [],
    });
    mocks.convertGeneratePuzzle.mockResolvedValue({
      status: "ok",
      message: "Puzzle generated",
      download_url: "/api/files/puzzle.3mf",
      warnings: [],
      grid_rows: 2,
      grid_cols: 2,
      piece_count: 4,
    });
    mocks.fetchExportMaterialSelection.mockResolvedValue(readyMaterialSelection);
    mocks.fetchGradientGroups.mockResolvedValue({ groups: [] });
    mocks.fetchSessionLutInfo.mockResolvedValue(null);
  });

  it("creates the existing bridge preview session before calling generate-puzzle", async () => {
    const { useConverterStore } = await import("../stores/converter");
    useConverterStore.setState(seedLocalPuzzleState() as never);

    const result = await useConverterStore.getState().submitFullPipeline();

    expect(result).toBeNull();
    expect(mocks.resolveLocalBridgePreviewResources).toHaveBeenCalledOnce();
    expect(mocks.convertPreview).toHaveBeenCalledOnce();
    const resources = mocks.convertPreview.mock.calls[0][3];
    expect(resources.lut).toMatchObject({ name: "local-lut.npz" });
    expect(mocks.convertGeneratePuzzle).toHaveBeenCalledOnce();
    expect(mocks.convertGeneratePuzzle.mock.calls[0][0]).toBe("bridge-puzzle-session");
    expect(useConverterStore.getState().downloadUrl).toBe("/api/files/puzzle.3mf");
    expect(useConverterStore.getState().isGenerating).toBe(false);
  });
});
