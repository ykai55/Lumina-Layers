import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import CalibrationPanel from "../components/CalibrationPanel";
import TabNavBar from "../components/widget/TabNavBar";
import SubTabBar from "../components/widget/SubTabBar";
import GeneratedFileDirectorySetting from "../components/settings/GeneratedFileDirectorySetting";
import InterfaceScaleSetting from "../components/settings/InterfaceScaleSetting";
import { translations } from "../i18n/translations";
import { CalibrationColorMode } from "../api/types";
import { useCalibrationStore } from "../stores/calibrationStore";
import { useWidgetStore } from "../stores/widgetStore";

const slicerApi = vi.hoisted(() => ({
  detectSlicers: vi.fn(async () => ({ slicers: [] })),
  launchSlicer: vi.fn(),
  validateCustomSlicerPath: vi.fn(),
}));

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../api/slicer", () => slicerApi);
vi.mock("../integrations/electron", () => ({
  electronAPI: {
    platform: "win32",
    getNativeBedModel: vi.fn(),
    setInterfaceScale: vi.fn(),
    pickGeneratedFileDirectory: vi.fn(),
  },
  canChooseInterfaceScale: () => true,
  canPickGeneratedFileDirectory: () => true,
  INTERFACE_SCALE_PREFERENCES: ["100"],
  getInterfaceScale: vi.fn(async () => "100"),
  isInterfaceScalePreference: () => true,
  onInterfaceScaleChanged: () => () => undefined,
  setInterfaceScale: vi.fn(async () => "100"),
}));

beforeEach(() => {
  vi.clearAllMocks();
  useWidgetStore.setState({ activeTab: "converter" });
  useCalibrationStore.setState({
    workflow: "legacy",
    lastSubmittedWorkflow: "legacy",
    color_mode: CalibrationColorMode.FOUR_COLOR_RYBW,
    block_size: 5,
    gap: 0.84,
    backing_thickness: 1.2,
    eight_color_full_export: false,
    substrateId: "white",
    substrateDisplayName: "White",
    materialDefault: "PLA Basic",
    singleStageLayerHeightMm: 0.08,
    isLoading: false,
    error: null,
    downloadUrl: null,
    threemfDiskPath: null,
    previewImageUrl: null,
    modelUrl: null,
    statusMessage: null,
    warnings: [],
    manifestUrl: null,
    singleStageJobs: [],
  });
});

describe("browser-local desktop boundary", () => {
  it("offers a browser download on the local calibration tab without slicer detection", async () => {
    render(<CalibrationPanel />);
    await act(async () => undefined);

    expect(screen.getByTestId("local-calibration-output")).toBeInTheDocument();
    expect(slicerApi.detectSlicers).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", {
        name: translations["slicer_toggle_list"].zh,
      }),
    ).not.toBeInTheDocument();
  });

  it("keeps desktop-only interface scale and generated-file directory settings hidden", () => {
    render(
      <>
        <InterfaceScaleSetting />
        <GeneratedFileDirectorySetting />
      </>,
    );

    expect(
      screen.queryByTestId("settings-interface-scale-section"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("settings-generated-file-directory-section"),
    ).not.toBeInTheDocument();
  });

  it("keeps Workshop and Settings out of the browser-local primary navigation", () => {
    render(<TabNavBar activeTab="converter" onTabChange={() => undefined} />);

    expect(screen.queryByText(translations["tab.workshop"].zh)).not.toBeInTheDocument();
    expect(screen.queryByText(translations["tab.settings"].zh)).not.toBeInTheDocument();
    expect(screen.getByText(translations["tab.converter"].zh)).toBeInTheDocument();
    expect(screen.getByText(translations["tab.lutManagement"].zh)).toBeInTheDocument();
  });

  it("registers the local LUT pages in the shared secondary tab bar", () => {
    render(<SubTabBar activeTab="calibration" onTabChange={() => undefined} />);

    expect(screen.getByText(translations["tab.calibration"].zh)).toBeInTheDocument();
    expect(screen.getByText(translations["tab.lutManager"].zh)).toBeInTheDocument();
    expect(screen.queryByText(translations["tab.lutLibrary"].zh)).not.toBeInTheDocument();
    expect(screen.queryByText(translations["tab.lutCloudSync"].zh)).not.toBeInTheDocument();
  });
});
