import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LocalWasmInput, LocalWasmPreviewResult } from "../localExport";

const PALETTE = [
  { directory_name: "brand/white", name: "white", estimated_rgb: [255, 255, 255] },
  { directory_name: "brand/red", name: "red", estimated_rgb: [254, 61, 54] },
  { directory_name: "brand/yellow", name: "yellow", estimated_rgb: [244, 238, 42] },
  { directory_name: "brand/blue", name: "blue", estimated_rgb: [35, 73, 177] },
  { directory_name: "brand/green", name: "green", estimated_rgb: [15, 171, 90] },
  { directory_name: "brand/black", name: "black", estimated_rgb: [65, 63, 63] },
];

const WIDTH = 4;
const HEIGHT = 5;
const COLOR_LAYERS = 6;
const QUANTIZE = 8;

class FakeWorker {
  static instances: FakeWorker[] = [];

  url: string;
  messages: Array<{ data: Record<string, unknown>; transfer?: Transferable[] }> = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  constructor(url: string | URL) {
    this.url = String(url);
    FakeWorker.instances.push(this);
  }

  postMessage(data: Record<string, unknown>, transfer?: Transferable[]): void {
    this.messages.push({ data, transfer });
  }

  terminate(): void {}

  emit(data: Record<string, unknown>): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

function input(): LocalWasmInput {
  return {
    title: "art",
    image: new File([new Uint8Array([137, 80, 78, 71])], "art.png", { type: "image/png" }),
    source: "material",
    localLut: null,
    materialsBytes: new Uint8Array([1, 2, 3, 4]),
    materialsFilename: "lumina_materials_6.zip",
    materialTypes: PALETTE.map(() => "PLA"),
    materialDirectories: PALETTE.map((entry) => entry.directory_name),
    backingIndex: 0,
    targetWidthMm: 48,
    targetHeightMm: 60,
    layerHeightMm: 0.08,
    colorLayers: COLOR_LAYERS,
    backingLayers: 15,
    colorMode: "6-Color (CMYWGK 1296)",
    quantizeColors: QUANTIZE,
    enableCleanup: true,
    autoDynamicRange: false,
    useLutConstrained: false,
    hueEnabled: false,
    hueWeight: 0,
    chromaGate: 0,
    backingInfillDensityPercent: 100,
    separateBacking: false,
    backingOutput: "same_project",
    nozzleSizeMm: 0.4,
    slicerId: "BambuStudio",
    printerId: "bambu-lab-x2d",
    deviceProfileId: "BambuStudio:bbl:bambu-lab-x2d:0.4",
    buildPlateId: "textured-pei-plate",
    machineUid: "bambu-lab:x2d",
    nozzleUid: "nozzle:0.4mm",
    buildPlateUid: "plate:textured-pei",
    custom3mfTemplateId: null,
    custom3mfTemplate: null,
  };
}

function pipelineResult(runId: string): Record<string, unknown> {
  const labels = new Uint8Array(WIDTH * HEIGHT);
  for (let index = 0; index < labels.length; index += 1) labels[index] = index % 2;
  const recipes = new Int32Array(QUANTIZE * COLOR_LAYERS);
  for (let target = 0; target < QUANTIZE; target += 1) {
    for (let layer = 0; layer < COLOR_LAYERS; layer += 1) {
      recipes[target * COLOR_LAYERS + layer] = (target + layer) % PALETTE.length;
    }
  }
  return {
    type: "result",
    runId,
    paletteSource: "browser",
    meshShape: { width: WIDTH, height: HEIGHT },
    meshLabels: labels,
    meshRecipes: recipes,
    settings: {
      quantizeColors: QUANTIZE,
      minCap: COLOR_LAYERS,
      maxCap: COLOR_LAYERS,
      capCount: 1,
      enableCleanup: true,
    },
    cleanup: {
      enabled: true,
      isolated: 2,
      replaced: 2,
      previewIsolated: 1,
      previewReplaced: 1,
      durationMs: 4,
    },
    catalog: {
      source: "project",
      rows: 321,
      cache_hit: false,
      material_palette: PALETTE,
    },
    backingMaterial: 0,
    stage: { worker_total_ms: 1234 },
  };
}

async function waitForRunMessage(worker: FakeWorker, minimum = 1) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const runs = worker.messages.filter((item) => item.data.type === "run");
    if (runs.length >= minimum) return runs[runs.length - 1];
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("pipeline worker did not receive a run message");
}

async function waitForMeshMessage(worker: FakeWorker) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const meshes = worker.messages.filter((item) => item.data.type === "mesh");
    if (meshes.length > 0) return meshes[meshes.length - 1];
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("mesh worker did not receive a mesh message");
}

describe("generateLocalPreview", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("returns top and per-layer maps without creating a mesh worker or a 3MF", async () => {
    const { generateLocalPreview } = await import("../localExport");
    const preview = generateLocalPreview(input());
    const worker = FakeWorker.instances[0];
    expect(worker.url).toBe("/wasm-local/pipeline-worker.js");
    const run = await waitForRunMessage(worker);
    worker.emit(pipelineResult(String(run.data.runId)));

    const result: LocalWasmPreviewResult = await preview;

    expect("bytes" in result).toBe(false);
    expect(result.stats).toMatchObject({
      widthPx: WIDTH,
      heightPx: HEIGHT,
      layers: COLOR_LAYERS,
      quantizeColors: QUANTIZE,
      catalogRows: 321,
      catalogCacheHit: false,
    });
    expect(result.timings.pipelineMs).toBe(1234);
    expect(result.layerPreviews.map((entry) => entry.layer)).toEqual(
      Array.from({ length: COLOR_LAYERS }, (_, index) => index + 1),
    );
    for (const layerPreview of result.layerPreviews) {
      const recipe = (layerPreview.layer - 1) % PALETTE.length;
      expect(Array.from(layerPreview.rgba.slice(0, 4))).toEqual([
        ...PALETTE[recipe].estimated_rgb,
        255,
      ]);
    }
    expect(result.preview).not.toBeNull();
    expect(result.preview?.width).toBe(WIDTH);
    expect(result.preview?.height).toBe(HEIGHT);
    expect(FakeWorker.instances.map((instance) => instance.url)).toEqual([
      "/wasm-local/pipeline-worker.js",
    ]);
    expect(worker.messages).toHaveLength(1);
    expect(run.data).toMatchObject({
      type: "run",
      mode: "lumina-local",
      config: expect.objectContaining({
        paletteSource: "browser",
        selectedMaterialDirectories: PALETTE.map((entry) => entry.directory_name),
        settings: expect.objectContaining({ autoDynamicRange: false }),
      }),
    });
    expect(worker.messages[0].data.config).toHaveProperty("imageBytes");
    expect(worker.messages[0].data.config).toHaveProperty("materialsBytes");
  });

  it("renders air labels as transparent in the top and layer previews", async () => {
    const { generateLocalPreview } = await import("../localExport");
    const preview = generateLocalPreview(input());
    const worker = FakeWorker.instances[0];
    const run = await waitForRunMessage(worker);
    const payload = pipelineResult(String(run.data.runId));
    const labels = new Int16Array(WIDTH * HEIGHT);
    labels[0] = -1;
    payload.meshLabels = labels;
    worker.emit(payload);

    const result = await preview;
    expect(result.preview).not.toBeNull();
    expect(Array.from(result.preview!.rgba.slice(0, 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(result.preview!.rgba.slice(4, 8))[3]).toBe(255);
    for (const layerPreview of result.layerPreviews) {
      expect(Array.from(layerPreview.rgba.slice(0, 4))).toEqual([0, 0, 0, 0]);
    }
  });

  it("lets a later generation reuse the preview's worker and image/material cache", async () => {
    const localExport = await import("../localExport");
    const previewInput = input();
    const preview = localExport.generateLocalPreview(previewInput);
    const pipelineWorker = FakeWorker.instances[0];
    const previewRun = await waitForRunMessage(pipelineWorker);
    pipelineWorker.emit(pipelineResult(String(previewRun.data.runId)));
    await preview;

    const generation = localExport.generateLocalProduction3mf(previewInput);
    const generationRun = await waitForRunMessage(pipelineWorker, 2);

    const config = generationRun.data.config as Record<string, unknown>;
    expect(config.imageKey).toBe(
      `${previewInput.image.name}:${previewInput.image.size}:${previewInput.image.lastModified}`,
    );
    expect(config.imageBytes).toBeUndefined();
    expect(config.materialsBytes).toBeUndefined();
    expect(FakeWorker.instances.map((instance) => instance.url)).toEqual([
      "/wasm-local/pipeline-worker.js",
      "/wasm-local/mesh-worker.js",
    ]);

    localExport.cancelLocalWasm();
    await expect(generation).rejects.toThrow("local_wasm_cancelled");
  });

  it("fails closed instead of dropping a custom template after FatCat errors", async () => {
    const { generateLocalProduction3mf } = await import("../localExport");
    const templateInput = {
      ...input(),
      custom3mfTemplateId: "local-template",
      custom3mfTemplate: {
        _lumina_template_slicer: "BambuStudio",
        printer_settings_id: "Bambu Lab X2D 0.4 nozzle",
      },
    };
    const generation = generateLocalProduction3mf(templateInput);
    const pipelineWorker = FakeWorker.instances[0];
    const meshWorker = FakeWorker.instances[1];
    const run = await waitForRunMessage(pipelineWorker);
    pipelineWorker.emit(pipelineResult(String(run.data.runId)));
    await waitForMeshMessage(meshWorker);

    meshWorker.emit({
      type: "production-request",
      runId: run.data.runId,
      facts: {
        assembly_id: 1,
        source_file: "art.3mf",
        materials: PALETTE.map((entry, index) => ({
          id: index,
          name: entry.name,
          color: `#${entry.estimated_rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`,
        })),
        objects: PALETTE.map((entry, index) => ({
          part_id: index + 1,
          material_index: index,
          name: entry.name,
          color: "#FFFFFF",
          bbox_min: [index, 0, 0],
          bbox_max: [index + 1, 1, 1],
          center: [index + 0.5, 0.5, 0.5],
          vertex_count: 8,
          triangle_count: 12,
          volume: 1,
        })),
        total_vertices: 48,
        total_triangles: 72,
        total_volume: 6,
        bbox_min: [0, 0, 0],
        bbox_max: [PALETTE.length, 1, 1],
        layer_ranges: {
          model_index: 1,
          ranges: [{ min_z: 0.4, max_z: 1.6, layer_height_mm: 0.2 }],
        },
      },
    });

    for (let attempt = 0; attempt < 500; attempt += 1) {
      if (pipelineWorker.messages.some((item) => item.data.type === "fatcat")) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const fatcatRequest = pipelineWorker.messages.find((item) => item.data.type === "fatcat");
    expect(fatcatRequest?.data.custom3mfTemplate).toEqual(templateInput.custom3mfTemplate);

    pipelineWorker.emit({
      type: "fatcat-error",
      runId: run.data.runId,
      requestKey: fatcatRequest?.data.requestKey,
      error: "This model needs 6 material slots, but the selected 3MF template has 2.",
    });

    await expect(generation).rejects.toThrow(
      "This model needs 6 material slots, but the selected 3MF template has 2.",
    );
    expect(meshWorker.messages.at(-1)?.data.type).toBe("production-skip");
  });

  it("keeps the mesh worker's viewer meshes on the generated result", async () => {
    const { generateLocalProduction3mf } = await import("../localExport");
    const generation = generateLocalProduction3mf(input());
    const pipelineWorker = FakeWorker.instances[0];
    const meshWorker = FakeWorker.instances[1];
    expect(meshWorker.url).toBe("/wasm-local/mesh-worker.js");

    const run = await waitForRunMessage(pipelineWorker);
    pipelineWorker.emit(pipelineResult(String(run.data.runId)));
    const meshMessage = await waitForMeshMessage(meshWorker);

    const archive = new Uint8Array([1, 2, 3, 4]);
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const indices = new Uint32Array([0, 1, 2]);
    meshWorker.emit({
      type: "mesh-result",
      runId: run.data.runId,
      archive,
      meshes: [{
        id: 0,
        name: "Basic 红色",
        color: "#FE3D36",
        role: "combined",
        positions,
        indices,
        bbox: { min: [0, 0, 0], max: [1, 1, 0] },
        vertexCount: 3,
        triangleCount: 1,
      }],
      stats: {
        title: "art",
        writer: "neroued",
        production: true,
        writer_error: null,
        writer_meta: null,
        width: WIDTH,
        height: HEIGHT,
        pixelScaleMm: 0.4,
        layerHeightMm: 0.08,
        layers: COLOR_LAYERS + 15,
        totalVertices: 3,
        totalTriangles: 1,
        totalVolume: 1,
        allWatertight: true,
        bbox: { min: [0, 0, 0], max: [1, 1, 1] },
        archiveBytes: archive.length,
        package: "3mf",
        projects: [],
      },
      stage: {},
    });

    const result = await generation;
    expect(result.viewerMeshes).toHaveLength(1);
    expect(result.viewerMeshes[0]).toMatchObject({
      name: "Basic 红色",
      role: "combined",
      vertexCount: 3,
      triangleCount: 1,
    });
    expect(meshMessage.data).toMatchObject({
      type: "mesh",
      colorLayers: COLOR_LAYERS,
      targetCount: QUANTIZE,
    });
  });
});
