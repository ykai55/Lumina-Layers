import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";

import BedPlatform from "../components/BedPlatform";
import { useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";

const bed = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  getModelUrl: vi.fn(() => "/native-bed.stl"),
  loadGeometry: vi.fn(),
}));

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("@react-three/fiber", () => ({
  useThree: (select: (state: Record<string, unknown>) => unknown) => select(bed.state),
}));
vi.mock("../api/system", () => ({
  getMachineBedModelUrl: bed.getModelUrl,
}));
vi.mock("../integrations/electron", () => ({
  electronAPI: { getNativeBedModel: vi.fn() },
}));
vi.mock("../utils/slicerBranding", () => ({
  getSlicerLogoSource: () => "/slicer.png",
}));
vi.mock("../components/bedPlatformGeometry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/bedPlatformGeometry")>()),
  loadNativeBedGeometrySource: (...args: unknown[]) => bed.loadGeometry(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ ...DEFAULT_SETTINGS });
  useConverterStore.setState({
    projectSettings: null,
    bed_label: "A1",
    bedSizes: [{ label: "A1", width_mm: 256, height_mm: 256, is_default: true }],
    modelUrl: null,
    previewGlbUrl: null,
    batchPreviewItems: [],
  });
  bed.state = {
    camera: new THREE.PerspectiveCamera(),
    controls: { target: new THREE.Vector3(), update: vi.fn() },
    invalidate: vi.fn(),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("browser-local bed boundary", () => {
  it("does not request the installed slicer's native bed model", async () => {
    render(<BedPlatform nativeGeometryEnabled />);
    await act(async () => undefined);

    expect(bed.getModelUrl).not.toHaveBeenCalled();
    expect(bed.loadGeometry).not.toHaveBeenCalled();
  });
});
