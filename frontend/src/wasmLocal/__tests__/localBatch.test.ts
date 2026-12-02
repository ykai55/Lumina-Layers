import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";

import { ColorMode, StructureMode } from "../../api/types";
import type { ConverterState } from "../../stores/converter/types";
import type { SettingsState } from "../../stores/settingsStore";
import type { LocalWasmInput, LocalWasmResult } from "../localExport";
import {
  buildLocalBatchArchive,
  localBatchArchiveFilename,
  localBatchPlanSignature,
  planLocalBatch,
  runLocalBatchPlan,
  type LocalBatchFilePlan,
  type LocalBatchOutcome,
  type LocalBatchOutput,
} from "../localBatch";
import { inspectLocalWasm } from "../prepareLocalExport";

const MATERIALS = [
  "brand/dark",
  "brand/yellow",
  "brand/red",
  "brand/white",
  "brand/blue",
  "brand/green",
  "brand/black",
  "brand/cyan",
];

function png(name: string): File {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });
}

function state(overrides: Partial<Record<string, unknown>> = {}): ConverterState {
  return {
    source_version: "material",
    imageFile: null,
    batchFiles: [png("art.png"), png("art.png"), png("poster.png")],
    aspectRatio: null,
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
    projectMaterialArchiveFile: null,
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
    batchMode: true,
    replacement_regions: [],
    recipe_overrides: [],
    free_color_set: new Set<string>(),
    colorRemapMap: {},
    ...overrides,
  } as unknown as ConverterState;
}

function settings(overrides: Partial<Record<string, unknown>> = {}): SettingsState {
  return {
    printerModel: "bambu-lab-x2d",
    slicerSoftware: "BambuStudio",
    nozzleSize: "0.4",
    buildPlateId: "textured-pei-plate",
    ...overrides,
  } as unknown as SettingsState;
}

function output(
  filename: string,
  bytes = new Uint8Array([1, 2, 3]),
  overrides: Partial<LocalBatchOutput> = {},
): LocalBatchOutput {
  return {
    bytes,
    filename,
    sha256: "a".repeat(64),
    package: "3mf",
    production: true,
    projects: [],
    warnings: [],
    materialCount: 4,
    colorLayers: 5,
    separateBacking: false,
    backingOutput: "same_project",
    ...overrides,
  };
}

function outcome(
  file: LocalBatchFilePlan,
  status: LocalBatchOutcome["status"],
  overrides: Partial<LocalBatchOutcome> = {},
): LocalBatchOutcome {
  return { file, status, ...overrides };
}

function fakeInput(title: string): LocalWasmInput {
  return {
    title,
    image: png(`${title}.png`),
    source: "material",
    localLut: null,
    materialsBytes: new Uint8Array(),
    materialsFilename: "materials.zip",
    materialTypes: ["PLA", "PLA", "PLA", "PLA"],
    materialDirectories: MATERIALS.slice(0, 4),
    backingIndex: 3,
    targetWidthMm: 48,
    targetHeightMm: 60,
    layerHeightMm: 0.08,
    colorLayers: 5,
    backingLayers: 15,
    colorMode: "4-Color (RYBW)",
    quantizeColors: 48,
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

function fakeResult(filename: string): LocalWasmResult {
  return {
    bytes: new Uint8Array([9, 9, 9]),
    sha256: "b".repeat(64),
    filename,
    package: "3mf",
    mimeType: "model/3mf",
    projects: [],
    viewerMeshes: [],
    preview: null,
    layerPreviews: [],
    warnings: [],
    stats: {
      production: true,
      writer: "neroued",
      writerError: null,
      archiveBytes: 3,
      vertices: 1,
      triangles: 1,
      volume: 1,
      allWatertight: true,
      bbox: null,
      widthPx: 1,
      heightPx: 1,
      pixelScaleMm: 0.4,
      layers: 5,
      quantizeColors: 48,
      cleanup: null,
      catalogRows: 1,
      catalogCacheHit: false,
      fatcat: null,
    },
    timings: {
      totalMs: 1,
      pipelineMs: 1,
      catalogMs: 1,
      meshMs: 1,
      writeMs: 1,
      fatcatLoadMs: 1,
      fatcatComposeMs: 1,
    },
  };
}

describe("local batch planning", () => {
  it("accepts the existing batch state instead of rejecting batch mode", () => {
    const plan = inspectLocalWasm(state({ imageFile: png("art.png") }), settings());
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
  });

  it("plans every batch file with a unique safe title", () => {
    const plan = planLocalBatch(state(), settings());

    expect(plan.files).toHaveLength(3);
    expect(plan.availableCount).toBe(3);
    expect(plan.files.map((file) => file.title)).toEqual([
      "art-local",
      "art-local-2",
      "poster-local",
    ]);
    expect(plan.files.map((file) => file.plan.title)).toEqual(
      plan.files.map((file) => file.title),
    );
    expect(plan.files.map((file) => file.file.name)).toEqual([
      "art.png",
      "art.png",
      "poster.png",
    ]);
  });

  it("keeps eight-color jobs and the shared local settings in the manifest", () => {
    const plan = planLocalBatch(
      state({
        batchFiles: [png("art.png")],
        selectedMaterialDirNames: MATERIALS,
        materialLayerCount: 6,
        quantize_colors: 128,
        enable_cleanup: false,
        auto_dynamic_range: true,
        backing_infill_density_percent: 35,
        separate_backing: true,
        backingOutput: "separate_project",
      }),
      settings(),
    );
    const filePlan = plan.files[0].plan;

    expect(filePlan.available).toBe(true);
    expect(filePlan.materialCount).toBe(8);
    expect(filePlan.colorLayers).toBe(6);
    expect(filePlan.quantizeColors).toBe(128);
    expect(filePlan.enableCleanup).toBe(false);
    expect(filePlan.autoDynamicRange).toBe(true);
    expect(filePlan.backingInfillDensityPercent).toBe(35);
    expect(filePlan.separateBacking).toBe(true);
    expect(filePlan.backingOutput).toBe("separate_project");

    const archive = buildLocalBatchArchive({
      outcomes: [
        outcome(plan.files[0], "success", {
          output: output("art-local-separate-backing-production.zip", new Uint8Array([1]), {
            package: "zip",
            separateBacking: true,
            backingOutput: "separate_project",
            materialCount: 8,
            colorLayers: 6,
          }),
        }),
      ],
      createdAt: "2026-11-29T12:34:56.789Z",
    });

    expect(archive.manifest.settings).toMatchObject({
      material_count: 8,
      color_layers: 6,
      quantize_colors: 128,
      enable_cleanup: false,
      auto_dynamic_range: true,
      backing_infill_density_percent: 35,
      separate_backing: true,
      backing_output: "separate_project",
    });
  });

  it("records precise matching and hue settings for LUT batch jobs", () => {
    const lutState = state({
      source_version: "legacy",
      color_mode: ColorMode.FOUR_COLOR_CMYW,
      projectLutFile: png("tiny_4c.npz"),
      lut_name: "tiny_4c",
      lut_names: ["tiny_4c"],
      selectedMaterialDirNames: [],
      use_lut_constrained: true,
      hue_enable: true,
      chroma_gate: 25,
    });
    const plan = planLocalBatch(lutState, settings());
    expect(plan.files[0].plan.source).toBe("local-lut");
    expect(plan.files[0].plan.useLutConstrained).toBe(true);
    expect(plan.files[0].plan.hueEnabled).toBe(true);
    expect(plan.files[0].plan.hueWeight).toBe(0);
    expect(plan.files[0].plan.chromaGate).toBe(25);

    const archive = buildLocalBatchArchive({
      outcomes: [outcome(plan.files[0], "success", {
        output: output("art-local-production.3mf"),
      })],
      createdAt: "2026-11-29T12:34:56.789Z",
    });
    expect(archive.manifest.settings).toMatchObject({
      use_lut_constrained: true,
      hue_enable: true,
      hue_weight: 0,
      chroma_gate: 25,
    });
  });

  it("keeps an unsupported image in the plan as a reported skip", () => {
    const svg = new File([new Uint8Array([1])], "vector.svg", { type: "image/svg+xml" });
    const plan = planLocalBatch(
      state({ batchFiles: [png("art.png"), svg] }),
      settings(),
    );

    expect(plan.availableCount).toBe(1);
    expect(plan.files[0].available).toBe(true);
    expect(plan.files[1].available).toBe(false);
    expect(plan.files[1].issues).toContainEqual({ key: "local_wasm_issue_svg" });
  });

  it("keeps bridge-only geometry as a real per-file batch validation error", () => {
    const plan = planLocalBatch(
      state({
        batchFiles: [png("art.png")],
        enable_outline: true,
        add_loop: true,
        modelSurfaceEnabled: true,
        largeFormatEnabled: true,
      }),
      settings(),
    );

    expect(plan.availableCount).toBe(0);
    expect(plan.files[0].issues.map((item) => item.key)).toEqual(
      expect.arrayContaining([
        "local_wasm_issue_model_surface",
        "local_wasm_issue_outline",
        "local_wasm_issue_loop",
        "local_wasm_issue_large_format",
      ]),
    );
  });

  it("changes the batch signature when a file or shared setting changes", () => {
    const shared = state();
    const base = planLocalBatch(shared, settings());
    const same = planLocalBatch(shared, settings());
    const filesChanged = planLocalBatch(
      state({ batchFiles: [png("art.png")] }),
      settings(),
    );
    const layersChanged = planLocalBatch(
      state({ materialLayerCount: 6 }),
      settings(),
    );

    expect(localBatchPlanSignature(base)).toBe(localBatchPlanSignature(same));
    expect(localBatchPlanSignature(base)).not.toBe(localBatchPlanSignature(filesChanged));
    expect(localBatchPlanSignature(base)).not.toBe(localBatchPlanSignature(layersChanged));
  });
});

describe("local batch ZIP assembly", () => {
  it("writes one 3MF per success, de-duplicates names and records failures", () => {
    const plan = planLocalBatch(
      state({ batchFiles: [png("art.png"), png("art.png"), png("broken.png")] }),
      settings(),
    );
    const outcomes: LocalBatchOutcome[] = [
      outcome(plan.files[0], "success", {
        output: output("art-local-production.3mf", new Uint8Array([1])),
        durationMs: 10.4,
      }),
      outcome(plan.files[1], "success", {
        output: output("art-local-production.3mf", new Uint8Array([2])),
        durationMs: 20.6,
      }),
      outcome(plan.files[2], "failed", {
        error: "image decode failed",
        durationMs: 3.2,
      }),
    ];
    const archive = buildLocalBatchArchive({
      outcomes,
      createdAt: "2026-11-29T12:34:56.789Z",
    });
    const entries = unzipSync(archive.bytes);
    const manifest = JSON.parse(
      new TextDecoder().decode(entries["manifest.json"]),
    ) as Record<string, unknown>;

    expect(archive.filename).toBe("lumina-local-batch-20261129-123456.zip");
    expect(archive.entryNames).toEqual([
      "art-local-production.3mf",
      "art-local-production-2.3mf",
      "manifest.json",
    ]);
    expect(entries["art-local-production.3mf"]).toEqual(new Uint8Array([1]));
    expect(entries["art-local-production-2.3mf"]).toEqual(new Uint8Array([2]));
    expect(manifest).toMatchObject({
      schema: "lumina-local-batch-v1",
      created_at: "2026-11-29T12:34:56.789Z",
      summary: { total: 3, succeeded: 2, failed: 1, skipped: 0, cancelled: 0 },
      settings: {
        material_count: 4,
        color_layers: 5,
        quantize_colors: 48,
        separate_backing: false,
        backing_output: "same_project",
      },
    });
    const files = manifest.files as Array<Record<string, unknown>>;
    expect(files[0]).toMatchObject({
      source: "art.png",
      title: "art-local",
      status: "success",
      output: "art-local-production.3mf",
      production: true,
      bytes: 1,
      duration_ms: 10,
    });
    expect(files[2]).toMatchObject({
      source: "broken.png",
      status: "failed",
      output: null,
      error: "image decode failed",
      duration_ms: 3,
    });
  });

  it("keeps a separate-backing result as one nested ZIP entry", () => {
    const plan = planLocalBatch(
      state({
        batchFiles: [png("art.png")],
        separate_backing: true,
        backingOutput: "separate_project",
      }),
      settings(),
    );
    const nested = new Uint8Array([4, 5, 6]);
    const archive = buildLocalBatchArchive({
      outcomes: [
        outcome(plan.files[0], "success", {
          output: output("art-local-separate-backing-production.zip", nested, {
            package: "zip",
            separateBacking: true,
            backingOutput: "separate_project",
            projects: [
              {
                role: "model",
                filename: "plate_1_model.3mf",
                bytes: 1,
                production: true,
                writer: "neroued",
                writerError: null,
                vertices: 1,
                triangles: 1,
                volume: 1,
                allWatertight: true,
              },
              {
                role: "backing",
                filename: "plate_2_backing.3mf",
                bytes: 2,
                production: true,
                writer: "neroued",
                writerError: null,
                vertices: 1,
                triangles: 1,
                volume: 1,
                allWatertight: true,
              },
            ],
          }),
        }),
      ],
      createdAt: "2026-11-29T12:34:56.789Z",
    });
    const entries = unzipSync(archive.bytes);
    const manifest = JSON.parse(
      new TextDecoder().decode(entries["manifest.json"]),
    ) as {
      files: Array<Record<string, unknown>>;
      settings: Record<string, unknown>;
    };

    expect(entries["art-local-separate-backing-production.zip"]).toEqual(nested);
    expect(entries["plate_1_model.3mf"]).toBeUndefined();
    expect(entries["plate_2_backing.3mf"]).toBeUndefined();
    expect(manifest.files[0]).toMatchObject({
      package: "zip",
      separate_backing: true,
      backing_output: "separate_project",
      projects: [
        { role: "model", filename: "plate_1_model.3mf" },
        { role: "backing", filename: "plate_2_backing.3mf" },
      ],
    });
    expect(manifest.settings).toMatchObject({
      separate_backing: true,
      backing_output: "separate_project",
    });
  });

  it("sanitizes unsafe names and never replaces the manifest", () => {
    const plan = planLocalBatch(state({ batchFiles: [png("art.png"), png("poster.png")] }), settings());
    const archive = buildLocalBatchArchive({
      outcomes: [
        outcome(plan.files[0], "success", {
          output: output("../manifest.json"),
        }),
        outcome(plan.files[1], "success", {
          output: output("..\\CON?.3mf"),
        }),
      ],
      createdAt: "2026-11-29T12:34:56.789Z",
    });
    const entries = unzipSync(archive.bytes);
    const manifest = JSON.parse(
      new TextDecoder().decode(entries["manifest.json"]),
    ) as { files: Array<{ output: string }> };

    expect(archive.entryNames).toEqual(["manifest-2.json", "CON-.3mf", "manifest.json"]);
    expect(manifest.files.map((file) => file.output)).toEqual([
      "manifest-2.json",
      "CON-.3mf",
    ]);
    expect(entries["manifest.json"]).not.toEqual(new Uint8Array([1, 2, 3]));
  });

  it("records skipped validation issues in the manifest", () => {
    const svg = new File([new Uint8Array([1])], "vector.svg", { type: "image/svg+xml" });
    const plan = planLocalBatch(
      state({ batchFiles: [png("art.png"), svg] }),
      settings(),
    );
    const archive = buildLocalBatchArchive({
      outcomes: [
        outcome(plan.files[0], "success", { output: output("art-local-production.3mf") }),
        outcome(plan.files[1], "skipped", { issues: plan.files[1].issues }),
      ],
      createdAt: "2026-11-29T12:34:56.789Z",
    });
    const manifest = JSON.parse(
      new TextDecoder().decode(unzipSync(archive.bytes)["manifest.json"]),
    ) as {
      summary: Record<string, number>;
      files: Array<Record<string, unknown>>;
    };

    expect(manifest.summary).toMatchObject({ succeeded: 1, failed: 0, skipped: 1 });
    expect(manifest.files[1]).toMatchObject({
      status: "skipped",
      issues: [{ key: "local_wasm_issue_svg" }],
    });
  });

  it("formats the ZIP name from the manifest timestamp", () => {
    expect(localBatchArchiveFilename("2026-01-02T03:04:05.000Z")).toBe(
      "lumina-local-batch-20260102-030405.zip",
    );
    expect(localBatchArchiveFilename("not a date")).toBe("lumina-local-batch.zip");
  });
});

describe("local batch run loop", () => {
  it("continues after a failed image and reports every outcome", async () => {
    const plan = planLocalBatch(
      state({ batchFiles: [png("one.png"), png("two.png"), png("three.png")] }),
      settings(),
    );
    const updates: Array<{ index: number; text: string | null }> = [];
    let calls = 0;
    const result = await runLocalBatchPlan(plan, {
      buildInput: async (file) => fakeInput(file.title),
      generate: async (input) => {
        calls += 1;
        if (calls === 2) throw new Error("pipeline failed");
        return fakeResult(`${input.title}-production.3mf`);
      },
      onUpdate: (index, update) => updates.push({ index, text: update.progress ?? null }),
      now: (() => {
        let tick = 0;
        return () => (tick += 10);
      })(),
    });

    expect(result.cancelled).toBe(false);
    expect(result.outcomes.map((item) => item.status)).toEqual([
      "success",
      "failed",
      "success",
    ]);
    expect(result.outcomes[1].error).toBe("pipeline failed");
    expect(updates.some((item) => item.index === 0 && item.text === "mesh: building")).toBe(false);
    expect(updates.filter((item) => item.index === 1)).not.toHaveLength(0);
  });

  it("skips unavailable images without starting a worker run", async () => {
    const svg = new File([new Uint8Array([1])], "vector.svg", { type: "image/svg+xml" });
    const plan = planLocalBatch(
      state({ batchFiles: [png("art.png"), svg] }),
      settings(),
    );
    let calls = 0;
    const result = await runLocalBatchPlan(plan, {
      buildInput: async (file) => fakeInput(file.title),
      generate: async () => {
        calls += 1;
        return fakeResult("art-local-production.3mf");
      },
    });

    expect(calls).toBe(1);
    expect(result.outcomes.map((item) => item.status)).toEqual(["success", "skipped"]);
    expect(result.outcomes[1].issues).toContainEqual({ key: "local_wasm_issue_svg" });
  });

  it("stops on cancellation and marks the current and remaining files", async () => {
    const plan = planLocalBatch(
      state({ batchFiles: [png("one.png"), png("two.png"), png("three.png")] }),
      settings(),
    );
    let calls = 0;
    const result = await runLocalBatchPlan(plan, {
      buildInput: async (file) => fakeInput(file.title),
      generate: async () => {
        calls += 1;
        if (calls === 2) throw new Error("local_wasm_cancelled");
        return fakeResult("one-local-production.3mf");
      },
    });

    expect(result.cancelled).toBe(true);
    expect(result.outcomes.map((item) => item.status)).toEqual([
      "success",
      "cancelled",
      "cancelled",
    ]);
  });

  it("honours an external cancellation check before the next file", async () => {
    const plan = planLocalBatch(
      state({ batchFiles: [png("one.png"), png("two.png")] }),
      settings(),
    );
    let cancelled = false;
    const result = await runLocalBatchPlan(plan, {
      buildInput: async (file) => fakeInput(file.title),
      generate: async () => {
        cancelled = true;
        return fakeResult("one-local-production.3mf");
      },
      isCancelled: () => cancelled,
    });

    expect(result.cancelled).toBe(true);
    expect(result.outcomes.map((item) => item.status)).toEqual([
      "success",
      "cancelled",
    ]);
  });
});
