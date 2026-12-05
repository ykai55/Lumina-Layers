/** The local converter uses the shared ActionBar flow, not a parallel bar. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { translations } from "../i18n/translations";

const mocks = vi.hoisted(() => ({
  convertPreview: vi.fn(),
  convertGenerate: vi.fn(),
  convertGenerateLargeFormat: vi.fn(),
  convertGeneratePuzzle: vi.fn(),
  fetchExportMaterialSelection: vi.fn(),
  assertResourceDownloadAvailable: vi.fn(),
  detectSlicers: vi.fn(),
  launchSlicer: vi.fn(),
}));

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../api/converter", async () => {
  const actual = await vi.importActual<typeof import("../api/converter")>("../api/converter");
  return {
    ...actual,
    convertPreview: mocks.convertPreview,
    convertGenerate: mocks.convertGenerate,
    convertGenerateLargeFormat: mocks.convertGenerateLargeFormat,
    convertGeneratePuzzle: mocks.convertGeneratePuzzle,
    fetchExportMaterialSelection: mocks.fetchExportMaterialSelection,
  };
});
vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, assertResourceDownloadAvailable: mocks.assertResourceDownloadAvailable };
});
vi.mock("../api/slicer", async () => {
  const actual = await vi.importActual<typeof import("../api/slicer")>("../api/slicer");
  return { ...actual, detectSlicers: mocks.detectSlicers, launchSlicer: mocks.launchSlicer };
});
vi.mock("../components/ui/CanvasPreviewSurface", () => ({ default: () => null }));

import ActionBar from "../components/sections/ActionBar";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { useSlicerStore } from "../stores/slicerStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:mock") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
  useSlicerStore.setState({ slicers: [], selectedSlicerId: null, isDetecting: false, isLaunching: false, error: null });
  useConverterStore.setState({
    ...DEFAULT_STATE,
    imageFile: new File(["png"], "art.png", { type: "image/png" }),
    source_version: "legacy",
    lut_name: "local-test-lut",
    batchMode: false,
    batchFiles: [],
    puzzleEnabled: false,
    enable_fridge_magnet: false,
    enable_relief: false,
    largeFormatEnabled: false,
    modelSurfaceEnabled: false,
    sessionId: null,
    isLoading: false,
    isGenerating: false,
    error: null,
    contentCommitStatus: "idle",
    downloadUrl: null,
    threemfDiskPath: null,
  } as never);
  mocks.detectSlicers.mockResolvedValue({ slicers: [] });
  mocks.convertPreview.mockResolvedValue({
    session_id: "local-layout-session",
    status: "ok",
    message: "ok",
    preview_url: "/api/files/preview.png",
    preview_glb_url: null,
    palette: [],
    contours: {},
  });
  mocks.fetchExportMaterialSelection.mockResolvedValue({
    ready: true,
    slicer_id: "BambuStudio",
    machine_uid: "machine",
    nozzle_uid: "nozzle",
    device_profile_id: "device",
    machine_profile_id: "machine",
    build_plate_uid: "plate",
    materials: [],
    build_plates: [],
    issues: [],
  });
  mocks.convertGenerate.mockResolvedValue({
    status: "ok",
    message: "ok",
    download_url: "/api/files/model.3mf",
  });
  mocks.assertResourceDownloadAvailable.mockResolvedValue(undefined);
});

describe("browser-local ActionBar", () => {
  it("renders the shared preview and output controls with local data adapters", () => {
    render(<ActionBar />);

    expect(screen.getByRole("button", { name: translations.action_preview.zh })).toBeEnabled();
    expect(screen.getByTestId("local-device-picker")).toBeInTheDocument();
    expect(screen.getByTestId("local-data-source")).toBeInTheDocument();
    expect(screen.queryByTestId("local-wasm-preview")).not.toBeInTheDocument();
    expect(screen.queryByText(translations.local_only_action_hint.zh)).not.toBeInTheDocument();
    expect(mocks.detectSlicers).not.toHaveBeenCalled();
  });

  it("generates through the bridge from the shared browser-download control", async () => {
    render(<ActionBar />);

    const generate = screen.getByRole("button", {
      name: translations.slicer_generate_download.zh,
    });
    await act(async () => {
      fireEvent.click(generate);
    });

    await waitFor(() => expect(mocks.convertGenerate).toHaveBeenCalledTimes(1));
    expect(mocks.convertPreview).toHaveBeenCalledTimes(1);
    expect(mocks.detectSlicers).not.toHaveBeenCalled();
    expect(mocks.launchSlicer).not.toHaveBeenCalled();
  });
});
