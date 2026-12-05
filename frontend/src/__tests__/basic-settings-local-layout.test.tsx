/** BasicSettings keeps the upstream cards; local sources are adapters inside them. */

import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { translations } from "../i18n/translations";

vi.mock("../wasmLocal/localMode", () => ({ LOCAL_ONLY: true }));
vi.mock("../api/extractor", async () => {
  const actual = await vi.importActual<typeof import("../api/extractor")>("../api/extractor");
  return {
    ...actual,
    listGradientCardMaterials: vi.fn(async () => ({ status: "success", message: "ok", materials: [] })),
    installExtractedLut: vi.fn(),
  };
});
vi.mock("../api/materialGamut", () => ({
  fetchMaterialCacheOverview: vi.fn(() => new Promise(() => {})),
}));

import BasicSettings from "../components/sections/BasicSettings";
import { DEFAULT_STATE, useConverterStore } from "../stores/converter";
import { DEFAULT_SETTINGS, useSettingsStore } from "../stores/settingsStore";

beforeEach(() => {
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, language: "zh" });
  useConverterStore.setState({
    ...DEFAULT_STATE,
    imageFile: new File(["png"], "art.png", { type: "image/png" }),
    imagePreviewUrl: "blob:preview",
    source_version: "material",
    selectedMaterialDirNames: ["brand/white", "brand/red", "brand/yellow", "brand/black"],
    materialLayerCount: 5,
    batchMode: false,
    batchFiles: [],
    error: null,
    isLoading: false,
  } as never);
});

describe("browser-local BasicSettings layout", () => {
  it("keeps the shared card structure with the material picker in place", async () => {
    render(<BasicSettings />);

    expect(screen.getByText(translations.basic_group_input.zh)).toBeInTheDocument();
    expect(screen.getByText(translations.basic_group_color_source.zh)).toBeInTheDocument();
    expect(screen.getByText(translations.basic_block_size_and_base_plate.zh)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("material-picker-trigger")).toBeInTheDocument());
    expect(screen.getByText(translations.local_source_material.zh)).toBeInTheDocument();
  });

  it("uses the shared LUT source card with the local LUT library adapter", async () => {
    render(<BasicSettings />);

    fireEvent.click(screen.getByText(translations.local_source_lut.zh));

    await waitFor(() => expect(screen.getByTestId("local-lut-open")).toBeInTheDocument());
    expect(screen.getByTestId("local-lut-selected-summary")).toBeInTheDocument();
  });
});
