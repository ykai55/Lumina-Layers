import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ColorMode, StructureMode } from "../../api/types";
import { useConverterStore } from "../../stores/converter";
import { converterSourceKey } from "../../stores/converter/project";
import type { ConverterState } from "../../stores/converter/types";
import { useSettingsStore } from "../../stores/settingsStore";
import { inspectLocalWasm } from "../prepareLocalExport";
import { startLocalPreviewRun } from "../localPreview";
import { useLocalWasmUi } from "../uiStore";
import { localWasmPlanKey, useLocalWasmPlan } from "../useLocalWasmPlan";

const MATERIALS = [
  "brand/white",
  "brand/red",
  "brand/yellow",
  "brand/blue",
  "brand/green",
  "brand/black",
];

const PALETTE = [
  { directory_name: "brand/white", name: "white", estimated_rgb: [255, 255, 255] },
  { directory_name: "brand/red", name: "red", estimated_rgb: [254, 61, 54] },
  { directory_name: "brand/yellow", name: "yellow", estimated_rgb: [244, 238, 42] },
  { directory_name: "brand/blue", name: "blue", estimated_rgb: [35, 73, 177] },
];

class FakeWorker {
  static instances: FakeWorker[] = [];

  url: string;
  messages: Array<{ data: Record<string, unknown> }> = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  constructor(url: string | URL) {
    this.url = String(url);
    FakeWorker.instances.push(this);
  }

  postMessage(data: Record<string, unknown>): void {
    this.messages.push({ data });
  }

  terminate(): void {}

  emit(data: Record<string, unknown>): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

function converterState(): ConverterState {
  const state = {
    source_version: "material",
    imageFile: new File([new Uint8Array([137, 80, 78, 71])], "art.png", { type: "image/png" }),
    imagePreviewUrl: "blob:art-preview",
    aspectRatio: 0.8,
    target_width_mm: 48,
    target_height_mm: 60,
    spacer_thick: 1.2,
    structure_mode: StructureMode.SINGLE_SIDED,
    color_mode: ColorMode.FOUR_COLOR_RYBW,
    materialLayerCount: 5,
    materialDynamicLayerCountEnabled: false,
    materialLayerHeightMm: 0.08,
    quantize_colors: 48,
    enable_cleanup: true,
    backing_infill_density_percent: 100,
    selectedMaterialDirNames: MATERIALS.slice(0, 4),
    materialBackingMaterialDirName: "brand/white",
    projectSettings: null,
    projectMaterialArchiveFile: new File(
      [new Uint8Array([1, 2, 3])],
      "materials.zip",
      { type: "application/zip" },
    ),
    projectLutFile: null,
    projectSourceKey: null,
    projectResourceSessionIds: [],
    separate_backing: false,
    backingOutput: "same_project",
    modelSurfaceEnabled: false,
    enable_relief: false,
    model_enable: false,
    enable_outline: false,
    enable_cloisonne: false,
    enable_coating: false,
    add_loop: false,
    enable_fridge_magnet: false,
    fridge_magnets: [],
    puzzleEnabled: false,
    largeFormatEnabled: false,
    batchMode: false,
    replacement_regions: [],
    recipe_overrides: [],
    free_color_set: new Set<string>(),
    colorRemapMap: {},
    isLoading: false,
    isGenerating: false,
  };
  const converter = state as unknown as ConverterState;
  converter.projectSourceKey = converterSourceKey(converter);
  return converter;
}

function currentPlanKey(): string {
  return localWasmPlanKey(
    useConverterStore.getState(),
    inspectLocalWasm(useConverterStore.getState(), useSettingsStore.getState(), 0.4),
  );
}

function pipelineResult(runId: string): Record<string, unknown> {
  const width = 4;
  const height = 5;
  const colorLayers = 5;
  const quantizeColors = 8;
  const labels = new Uint8Array(width * height);
  const recipes = new Int32Array(quantizeColors * colorLayers);
  for (let target = 0; target < quantizeColors; target += 1) {
    for (let layer = 0; layer < colorLayers; layer += 1) {
      recipes[target * colorLayers + layer] = (target + layer) % PALETTE.length;
    }
  }
  return {
    type: "result",
    runId,
    paletteSource: "browser",
    meshShape: { width, height },
    meshLabels: labels,
    meshRecipes: recipes,
    settings: {
      quantizeColors,
      minCap: colorLayers,
      maxCap: colorLayers,
      capCount: 1,
      enableCleanup: true,
    },
    cleanup: null,
    catalog: {
      source: "project",
      rows: 64,
      cache_hit: false,
      material_palette: PALETTE,
    },
    backingMaterial: 0,
    stage: { worker_total_ms: 900 },
  };
}

async function runPreview(): Promise<void> {
  const diagnosticPlan = inspectLocalWasm(
    useConverterStore.getState(),
    useSettingsStore.getState(),
    0.4,
  );
  if (!diagnosticPlan.available) {
    throw new Error(`plan unavailable: ${JSON.stringify(diagnosticPlan.issues)}`);
  }
  const before = FakeWorker.instances[0]?.messages.length ?? 0;
  const preview = startLocalPreviewRun();
  let worker = FakeWorker.instances[0];
  let run: { data: Record<string, unknown> } | null = null;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    worker = FakeWorker.instances[0];
    if (worker) {
      const runs = worker.messages.filter((message) => message.data.type === "run");
      if (runs.length > before) {
        run = runs[runs.length - 1];
        break;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (!worker || !run) {
    await preview;
    throw new Error(
      `preview did not start: ${useLocalWasmUi.getState().previewRun.error}`,
    );
  }
  worker.emit(pipelineResult(String(run.data.runId)));
  await preview;
}

describe("local preview run", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", FakeWorker);
    useConverterStore.setState({
      ...converterState(),
      selectedMaterialDirNames: MATERIALS.slice(0, 4),
    });
    useSettingsStore.setState({
      printerModel: "bambu-lab-x2d",
      slicerSoftware: "BambuStudio",
      nozzleSize: "0.4",
      buildPlateId: "textured-pei-plate",
    });
    useLocalWasmUi.setState({
      highFidelity: false,
      lastResult: null,
      preview: null,
      previewRun: {
        running: false,
        planKey: null,
        progress: [],
        error: null,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stores only the preview result and leaves lastResult empty", async () => {
    await runPreview();

    const state = useLocalWasmUi.getState();
    expect(state.preview).not.toBeNull();
    expect(state.preview?.planKey).toBe(currentPlanKey());
    expect(state.preview?.result.layerPreviews).toHaveLength(5);
    expect("bytes" in (state.preview?.result ?? {})).toBe(false);
    expect(state.lastResult).toBeNull();
    expect(state.previewRun.running).toBe(false);
    expect(state.previewRun.error).toBeNull();
  });

  it("drops the preview when the plan changes", async () => {
    await runPreview();
    const { result } = renderHook(() => useLocalWasmPlan());
    expect(result.current.preview).not.toBeNull();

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
    expect(result.current.preview).toBeNull();
    expect(useLocalWasmUi.getState().lastResult).toBeNull();
  });
});
