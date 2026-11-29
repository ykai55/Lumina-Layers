import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { translations } from "../../i18n/translations";
import { useConverterStore } from "../../stores/converter";
import { useSettingsStore } from "../../stores/settingsStore";
import type { LocalWasmPreview, LocalWasmResult } from "../localExport";
import LocalPreviewPanel from "../LocalPreviewPanel";
import { inspectLocalWasm } from "../prepareLocalExport";
import { useLocalWasmUi } from "../uiStore";
import { localWasmPlanKey } from "../useLocalWasmPlan";

const zh = (key: keyof typeof translations): string => translations[key].zh;

const MATERIAL_DIRS = [
  "brand/white",
  "brand/red",
  "brand/yellow",
  "brand/blue",
  "brand/green",
  "brand/black",
  "brand/cyan",
  "brand/magenta",
];

function makePreview(rgb: readonly [number, number, number]): LocalWasmPreview {
  return {
    width: 2,
    height: 2,
    rgba: new Uint8ClampedArray([
      ...rgb, 255,
      ...rgb, 255,
      ...rgb, 255,
      ...rgb, 255,
    ]),
  };
}

function makeResult(layerCount = 5): LocalWasmResult {
  const layerPreviews = Array.from({ length: layerCount }, (_, index) => ({
    layer: index + 1,
    ...makePreview([20 + index * 20, 40, 80] as const),
  }));
  return {
    bytes: new Uint8Array(1024),
    sha256: "abc123",
    filename: "art-local-production.3mf",
    preview: layerPreviews[layerPreviews.length - 1],
    layerPreviews,
    warnings: [],
    stats: {
      production: true,
      writer: "neroued",
      writerError: null,
      archiveBytes: 2 * 1024 * 1024,
      vertices: 100,
      triangles: 200,
      volume: 12.5,
      allWatertight: true,
      bbox: null,
      widthPx: 120,
      heightPx: 150,
      pixelScaleMm: 0.4,
      layers: layerCount,
      quantizeColors: 48,
      cleanup: null,
      catalogRows: 48,
      catalogCacheHit: false,
      fatcat: null,
    },
    timings: {
      totalMs: 1000,
      pipelineMs: null,
      catalogMs: null,
      meshMs: null,
      writeMs: null,
      fatcatLoadMs: null,
      fatcatComposeMs: null,
    },
  };
}

function setConverterForPanel(materialCount = 4, colorLayers = 5): void {
  useConverterStore.setState({
    imageFile: null,
    imagePreviewUrl: null,
    selectedMaterialDirNames: MATERIAL_DIRS.slice(0, materialCount),
    target_width_mm: 48,
    target_height_mm: 60,
    materialLayerCount: colorLayers,
    materialLayerHeightMm: 0.08,
    materialBackingMaterialDirName: null,
    materialDynamicLayerCountEnabled: false,
    source_version: "material",
    quantize_colors: 48,
    enable_cleanup: true,
    spacer_thick: 1.2,
  });
}

function currentPlanKey(): string {
  return localWasmPlanKey(
    useConverterStore.getState(),
    inspectLocalWasm(
      useConverterStore.getState(),
      useSettingsStore.getState(),
      0.4,
    ),
  );
}

function storeResultForCurrentPlan(layerCount = 5): LocalWasmResult {
  const result = makeResult(layerCount);
  useLocalWasmUi.setState({
    lastResult: { result, planKey: currentPlanKey() },
  });
  return result;
}

describe("LocalPreviewPanel", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      function getContext() {
        return {
          createImageData: (width: number, height: number) => ({
            data: new Uint8ClampedArray(width * height * 4),
          }),
          putImageData: vi.fn(),
        } as unknown as CanvasRenderingContext2D;
      } as unknown as typeof HTMLCanvasElement.prototype.getContext,
    );
    useLocalWasmUi.setState({
      open: false,
      autoStart: false,
      highFidelity: false,
      lastResult: null,
    });
    setConverterForPanel();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the upload hint when there is no image", () => {
    render(<LocalPreviewPanel />);

    expect(screen.getByText(zh("local_only_action_hint"))).toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-image")).not.toBeInTheDocument();
  });

  it("shows the uploaded image and a local-only hint before generation", () => {
    const file = new File(["image"], "art.png", { type: "image/png" });
    useConverterStore.setState({
      imageFile: file,
      imagePreviewUrl: "blob:art-preview",
    });

    render(<LocalPreviewPanel />);

    expect(screen.getByTestId("local-preview-image")).toHaveAttribute(
      "src",
      "blob:art-preview",
    );
    expect(screen.getByText(zh("local_preview_image_hint"))).toBeInTheDocument();
  });

  it("shows the top-layer preview, metadata and a view-result action", () => {
    storeResultForCurrentPlan();

    render(<LocalPreviewPanel />);

    expect(screen.getByText(zh("local_preview_top_layer"))).toBeInTheDocument();
    expect(screen.getByTestId("local-preview-mode-2d")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("local-preview-mode-3d")).toHaveAttribute("aria-pressed", "false");
    const strip = screen.getByTestId("local-preview-layer-strip");
    expect(within(strip).getAllByRole("button")).toHaveLength(5);
    expect(screen.getByTestId("local-preview-layer-5")).toHaveAttribute("aria-pressed", "true");
    const metadata = screen.getByTestId("local-preview-metadata");
    expect(metadata).toHaveTextContent("120 × 150 像素");
    expect(metadata).toHaveTextContent("色层: 5");
    expect(metadata).toHaveTextContent("耗材: white · red · yellow · blue");
    expect(metadata).toHaveTextContent("3MF 大小: 2.00 MiB");

    fireEvent.click(screen.getByTestId("local-preview-view-result"));
    expect(useLocalWasmUi.getState().open).toBe(true);
    expect(useLocalWasmUi.getState().autoStart).toBe(false);
  });

  it.each([
    { materials: 4, colorLayers: 5 },
    { materials: 6, colorLayers: 7 },
    { materials: 8, colorLayers: 6 },
  ])(
    "shows one labeled thumbnail per color layer for a $materials-color, $colorLayers-layer result",
    ({ materials, colorLayers }) => {
      setConverterForPanel(materials, colorLayers);
      storeResultForCurrentPlan(colorLayers);

      render(<LocalPreviewPanel />);

      const strip = screen.getByTestId("local-preview-layer-strip");
      const thumbnails = within(strip).getAllByRole("button");
      expect(thumbnails).toHaveLength(colorLayers);
      for (let layer = 1; layer <= colorLayers; layer += 1) {
        expect(screen.getByTestId(`local-preview-layer-${layer}`)).toHaveTextContent(
          `${layer}/${colorLayers}`,
        );
      }
      expect(screen.getByTestId(`local-preview-layer-${colorLayers}`)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    },
  );

  it("switches the large 2D preview to a selected color layer", () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);

    fireEvent.click(screen.getByTestId("local-preview-layer-2"));

    expect(screen.getByTestId("local-preview-layer-2")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("local-preview-layer-5")).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("img", {
        name: `${zh("local_preview_layer_preview")} · 2/5`,
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("img", { name: zh("local_preview_top_layer") }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: zh("local_preview_layer_strip") })).toBeInTheDocument();
  });

  it("returns from the 3D view to the selected layer's 2D preview", () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);

    fireEvent.click(screen.getByTestId("local-preview-mode-3d"));
    expect(screen.getByTestId("local-preview-3d")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("local-preview-layer-3"));

    expect(screen.getByTestId("local-preview-mode-2d")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("local-preview-3d")).not.toBeInTheDocument();
    expect(
      screen.getByRole("img", {
        name: `${zh("local_preview_layer_preview")} · 3/5`,
      }),
    ).toBeInTheDocument();
  });

  it("resets the selected layer to the top when a new result arrives", () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);
    fireEvent.click(screen.getByTestId("local-preview-layer-2"));
    expect(screen.getByTestId("local-preview-layer-2")).toHaveAttribute("aria-pressed", "true");

    act(() => {
      storeResultForCurrentPlan();
    });

    expect(screen.getByTestId("local-preview-layer-5")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("local-preview-layer-2")).toHaveAttribute("aria-pressed", "false");
  });
  it("switches to the local 3D view and falls back to 2D when WebGL is unavailable", async () => {
    storeResultForCurrentPlan();

    render(<LocalPreviewPanel />);

    fireEvent.click(screen.getByTestId("local-preview-mode-3d"));

    expect(screen.getByTestId("local-preview-mode-3d")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("local-preview-3d")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("local-preview-3d-status")).toHaveTextContent(
        zh("local_preview_3d_unavailable"),
      );
    });
    expect(screen.getByText(zh("local_preview_3d_model"))).toBeInTheDocument();
    expect(screen.getByTestId("local-preview-metadata")).toHaveTextContent("120 × 150 像素");

    fireEvent.click(screen.getByTestId("local-preview-mode-2d"));
    expect(screen.queryByTestId("local-preview-3d")).not.toBeInTheDocument();
    expect(screen.getByText(zh("local_preview_top_layer"))).toBeInTheDocument();
  });

  it("drops the 3D view and its toggle when the plan change clears the result", async () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);
    fireEvent.click(screen.getByTestId("local-preview-mode-3d"));
    expect(screen.getByTestId("local-preview-3d")).toBeInTheDocument();

    act(() => {
      useConverterStore.setState({
        selectedMaterialDirNames: [
          "brand/white",
          "brand/red",
          "brand/yellow",
          "brand/green",
        ],
      });
    });

    await waitFor(() => {
      expect(useLocalWasmUi.getState().lastResult).toBeNull();
    });
    expect(screen.queryByTestId("local-preview-3d")).not.toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-mode-3d")).not.toBeInTheDocument();
  });

  it("clears a retained result when the selected materials change", async () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);
    expect(screen.getByText(zh("local_preview_top_layer"))).toBeInTheDocument();
    expect(screen.getByTestId("local-preview-layer-strip")).toBeInTheDocument();

    act(() => {
      useConverterStore.setState({
        selectedMaterialDirNames: [
          "brand/white",
          "brand/red",
          "brand/yellow",
          "brand/green",
        ],
      });
    });

    await waitFor(() => {
      expect(useLocalWasmUi.getState().lastResult).toBeNull();
    });
    expect(screen.queryByText(zh("local_preview_top_layer"))).not.toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-layer-strip")).not.toBeInTheDocument();
  });

  it("clears a retained result when the backing or target size changes", async () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);

    act(() => {
      useConverterStore.setState({ materialBackingMaterialDirName: "brand/white" });
    });
    await waitFor(() => {
      expect(useLocalWasmUi.getState().lastResult).toBeNull();
    });

    act(() => {
      storeResultForCurrentPlan();
    });
    act(() => {
      useConverterStore.setState({ target_width_mm: 60 });
    });
    await waitFor(() => {
      expect(useLocalWasmUi.getState().lastResult).toBeNull();
    });
  });

  it("clears a retained result when the pixel scale changes", async () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);
    expect(screen.getByText(zh("local_preview_top_layer"))).toBeInTheDocument();

    act(() => {
      useLocalWasmUi.setState({ highFidelity: true });
    });

    await waitFor(() => {
      expect(useLocalWasmUi.getState().lastResult).toBeNull();
    });
  });

  it("clears a retained result when isolated pixel cleanup changes", async () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);
    expect(screen.getByText(zh("local_preview_top_layer"))).toBeInTheDocument();

    act(() => {
      useConverterStore.setState({ enable_cleanup: false });
    });

    await waitFor(() => {
      expect(useLocalWasmUi.getState().lastResult).toBeNull();
    });
  });
});
