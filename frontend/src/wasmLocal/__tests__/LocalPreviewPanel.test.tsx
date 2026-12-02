import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { translations } from "../../i18n/translations";
import { buildLayerImagesSourceKey, useConverterStore } from "../../stores/converter";
import { useSettingsStore } from "../../stores/settingsStore";
import type {
  LocalWasmPreview,
  LocalWasmPreviewResult,
  LocalWasmResult,
} from "../localExport";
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
    package: "3mf",
    mimeType: "model/3mf",
    projects: [],
    viewerMeshes: [],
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

function makePreviewResult(layerCount = 5): LocalWasmPreviewResult {
  const result = makeResult(layerCount);
  return {
    preview: result.preview,
    layerPreviews: result.layerPreviews,
    warnings: [],
    stats: {
      widthPx: result.stats.widthPx,
      heightPx: result.stats.heightPx,
      layers: layerCount,
      quantizeColors: 48,
      cleanup: null,
      catalogRows: 48,
      catalogCacheHit: false,
    },
    timings: {
      totalMs: 500,
      pipelineMs: 400,
      catalogMs: 300,
    },
  };
}

function setConverterForPanel(materialCount = 4, colorLayers = 5): void {
  useConverterStore.setState({
    imageFile: null,
    imagePreviewUrl: null,
    sessionId: null,
    previewImageUrl: null,
    previewBaseImageUrl: null,
    previewGlbUrl: null,
    previewGlbError: null,
    layerImages: [],
    layerImagesSourceKey: null,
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

function storeBridgePreview({
  glbUrl = null,
  glbError = null,
  layerCount = 5,
}: {
  glbUrl?: string | null;
  glbError?: string | null;
  layerCount?: number;
} = {}): void {
  const layerImages = Array.from({ length: layerCount }, (_, index) => ({
    layer_index: index,
    name: `Material ${index + 1}`,
    url: `blob:bridge-layer-${index + 1}`,
  }));
  useConverterStore.setState({
    imageFile: new File(["image"], "art.png", { type: "image/png" }),
    imagePreviewUrl: "blob:art-preview",
    sessionId: "bridge-session",
    previewImageUrl: "blob:bridge-preview",
    previewBaseImageUrl: "blob:bridge-base",
    previewGlbUrl: glbUrl,
    previewGlbError: glbError,
    layerImages,
  });
  useConverterStore.setState({
    layerImagesSourceKey: buildLayerImagesSourceKey(
      useConverterStore.getState(),
    ),
  });
}

function currentPlanKey(): string {
  return localWasmPlanKey(
    useConverterStore.getState(),
    inspectLocalWasm(
      useConverterStore.getState(),
      useSettingsStore.getState(),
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

function storePreviewForCurrentPlan(layerCount = 5): LocalWasmPreviewResult {
  const result = makePreviewResult(layerCount);
  useLocalWasmUi.setState({
    preview: { result, planKey: currentPlanKey() },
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
      lastResult: null,
      preview: null,
      previewRun: {
        running: false,
        planKey: null,
        progress: [],
        error: null,
      },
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

  it("defaults a ready bridge preview to the 3D viewer", () => {
    storeBridgePreview({ glbUrl: "blob:preview.glb" });

    render(<LocalPreviewPanel />);

    expect(screen.getByTestId("local-preview-bridge")).toBeInTheDocument();
    expect(screen.getByTestId("local-preview-bridge-mode-3d")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("local-preview-3d")).toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-bridge-base")).not.toBeInTheDocument();
  });

  it("switches from the pending 2D preview to 3D when the GLB becomes ready", async () => {
    storeBridgePreview();

    render(<LocalPreviewPanel />);

    expect(screen.getByTestId("local-preview-bridge-base")).toHaveAttribute(
      "src",
      "blob:bridge-base",
    );
    expect(screen.getByTestId("local-preview-3d-pending")).toHaveTextContent(
      zh("local_preview_3d_loading"),
    );

    act(() => {
      useConverterStore.setState({ previewGlbUrl: "blob:preview.glb" });
    });

    await waitFor(() => {
      expect(screen.getByTestId("local-preview-3d")).toBeInTheDocument();
    });
    expect(screen.getByTestId("local-preview-bridge-mode-3d")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("keeps the real 2D preview and shows the GLB build error", () => {
    storeBridgePreview({ glbError: "GLB mesh build failed: kernel" });

    render(<LocalPreviewPanel />);

    expect(screen.getByTestId("local-preview-bridge-base")).toHaveAttribute(
      "src",
      "blob:bridge-base",
    );
    const error = screen.getByTestId("local-preview-3d-error");
    expect(error).toHaveTextContent(zh("local_preview_3d_failed"));
    expect(error).toHaveTextContent("GLB mesh build failed: kernel");
    expect(screen.queryByTestId("local-preview-3d")).not.toBeInTheDocument();
  });

  it("shows the bridge layer strip and switches the 2D preview by layer", () => {
    storeBridgePreview({ glbUrl: "blob:preview.glb" });

    render(<LocalPreviewPanel />);

    const strip = screen.getByTestId("local-preview-layer-strip");
    expect(within(strip).getAllByRole("button")).toHaveLength(5);
    expect(screen.getByTestId("local-preview-layer-5")).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    fireEvent.click(screen.getByTestId("local-preview-bridge-mode-2d"));
    fireEvent.click(screen.getByTestId("local-preview-layer-2"));

    expect(screen.getByTestId("local-preview-bridge-mode-2d")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("local-preview-layer-2")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("local-preview-bridge-base")).toHaveAttribute(
      "src",
      "blob:bridge-layer-2",
    );
    expect(screen.queryByTestId("local-preview-3d")).not.toBeInTheDocument();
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

  it("clears a retained result when the quantize palette changes", async () => {
    storeResultForCurrentPlan();
    render(<LocalPreviewPanel />);
    expect(screen.getByText(zh("local_preview_top_layer"))).toBeInTheDocument();

    act(() => {
      useConverterStore.setState({ quantize_colors: 64 });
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

  it("shows a preview-only result without a 3MF, 3D toggle or result action", () => {
    storePreviewForCurrentPlan();

    render(<LocalPreviewPanel />);

    expect(screen.getByTestId("local-preview-run")).toBeInTheDocument();
    expect(screen.getByText(zh("local_preview_preview_title"))).toBeInTheDocument();
    expect(screen.getByText(zh("local_preview_top_layer"))).toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-mode-2d")).not.toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-mode-3d")).not.toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-view-result")).not.toBeInTheDocument();
    const strip = screen.getByTestId("local-preview-layer-strip");
    expect(within(strip).getAllByRole("button")).toHaveLength(5);
    const metadata = screen.getByTestId("local-preview-preview-metadata");
    expect(metadata).toHaveTextContent("120 × 150 像素");
    expect(metadata).toHaveTextContent("色层: 5");
    expect(metadata).toHaveTextContent("耗材: white · red · yellow · blue");
    expect(metadata).toHaveTextContent(`${zh("local_wasm_quantize")}: 48`);
    expect(screen.queryByText(new RegExp(zh("local_preview_file_size")))).not.toBeInTheDocument();
    expect(useLocalWasmUi.getState().lastResult).toBeNull();
  });

  it.each([
    { materials: 4, colorLayers: 5 },
    { materials: 6, colorLayers: 7 },
    { materials: 8, colorLayers: 6 },
  ])(
    "shows one preview thumbnail per color layer for a $materials-color preview",
    ({ materials, colorLayers }) => {
      setConverterForPanel(materials, colorLayers);
      storePreviewForCurrentPlan(colorLayers);

      render(<LocalPreviewPanel />);

      const strip = screen.getByTestId("local-preview-layer-strip");
      expect(within(strip).getAllByRole("button")).toHaveLength(colorLayers);
      expect(screen.getByTestId(`local-preview-layer-${colorLayers}`)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    },
  );

  it("keeps a generated result ahead of an older preview", () => {
    storePreviewForCurrentPlan();
    storeResultForCurrentPlan();

    render(<LocalPreviewPanel />);

    expect(screen.getByTestId("local-preview-metadata")).toHaveTextContent(
      zh("local_preview_file_size"),
    );
    expect(screen.queryByTestId("local-preview-preview-metadata")).not.toBeInTheDocument();
    expect(screen.queryByTestId("local-preview-run")).not.toBeInTheDocument();
    expect(useLocalWasmUi.getState().lastResult).not.toBeNull();
    expect(useLocalWasmUi.getState().preview).not.toBeNull();
  });

  it("clears the preview when the plan changes", async () => {
    storePreviewForCurrentPlan();
    render(<LocalPreviewPanel />);
    expect(screen.getByTestId("local-preview-run")).toBeInTheDocument();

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
      expect(useLocalWasmUi.getState().preview).toBeNull();
    });
    expect(screen.queryByTestId("local-preview-run")).not.toBeInTheDocument();
    expect(useLocalWasmUi.getState().lastResult).toBeNull();
  });

  it("shows preview progress and lets the user cancel it", () => {
    useConverterStore.setState({
      imageFile: new File(["image"], "art.png", { type: "image/png" }),
      imagePreviewUrl: "blob:art-preview",
    });
    useLocalWasmUi.setState({
      previewRun: {
        running: true,
        planKey: currentPlanKey(),
        progress: [{ text: "catalog: building project catalog", phase: "catalog" }],
        error: null,
      },
    });

    render(<LocalPreviewPanel />);

    expect(screen.getByTestId("local-preview-image")).toHaveAttribute(
      "src",
      "blob:art-preview",
    );
    const status = screen.getByTestId("local-preview-run-status");
    expect(status).toHaveTextContent(zh("local_preview_running"));
    expect(status).toHaveTextContent("catalog: building project catalog");

    fireEvent.click(screen.getByTestId("local-preview-cancel"));
    expect(useLocalWasmUi.getState().previewRun.running).toBe(false);
    expect(screen.queryByTestId("local-preview-run-status")).not.toBeInTheDocument();
  });

  it("shows a translated preview error", () => {
    useLocalWasmUi.setState({
      previewRun: {
        running: false,
        planKey: currentPlanKey(),
        progress: [],
        error: "local_wasm_issue_unavailable",
      },
    });

    render(<LocalPreviewPanel />);

    const alert = screen.getByTestId("local-preview-error");
    expect(alert).toHaveTextContent(zh("local_preview_failed"));
    expect(alert).toHaveTextContent(zh("local_wasm_issue_unavailable"));
    expect(screen.getByTestId("local-preview-retry")).toBeInTheDocument();
  });
});
