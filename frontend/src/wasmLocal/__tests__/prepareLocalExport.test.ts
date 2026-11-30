import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { ColorMode, StructureMode } from "../../api/types";
import { converterSourceKey } from "../../stores/converter/project";
import type { ConverterState } from "../../stores/converter/types";
import type { SettingsState } from "../../stores/settingsStore";
import { localMaxColorLayers } from "../localCapabilities";
import { localConverterStatePatch } from "../localState";
import { buildLocalWasmInput, buildLocalWasmInputForPlan, inspectLocalWasm } from "../prepareLocalExport";
import { localWasmPlanKey } from "../useLocalWasmPlan";
import { setLocalLutBridgeRunnerForTests } from "../localLutBridge";
import { runLutBridgeInPython } from "./localLutPython";

beforeEach(() => {
  setLocalLutBridgeRunnerForTests((fileName, bytes, requireRuntime) =>
    runLutBridgeInPython(fileName, new Uint8Array(bytes), requireRuntime),
  );
});

afterEach(() => setLocalLutBridgeRunnerForTests(null));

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

function sixMaterials(): string[] {
  return MATERIALS.slice(0, 6);
}

function eightMaterials(): string[] {
  return MATERIALS.slice(0, 8);
}

function state(overrides: Partial<Record<string, unknown>> = {}): ConverterState {
  return {
    source_version: "material",
    imageFile: new File([new Uint8Array([137, 80, 78, 71])], "art.png", { type: "image/png" }),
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
    batchMode: false,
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

function lutFile(
  relative: string,
  name: string,
  type = "application/octet-stream",
): File {
  const path = resolve(process.cwd(), relative);
  return new File([readFileSync(path)], name, { type });
}

function tinyLutFile(): File {
  return lutFile(
    "src/wasmLocal/__tests__/fixtures/tiny_4c.npz",
    "tiny_4c.npz",
  );
}

function localLutState(
  mode = ColorMode.FOUR_COLOR_RYBW,
  file = tinyLutFile(),
  name = "tiny_4c",
): ConverterState {
  const converter = state({
    source_version: "legacy",
    localLutId: "",
    lut_name: name,
    lut_names: [name],
    color_mode: mode,
    color_layers: 5,
    layer_height_mm: 0.08,
    materialLayerCount: 5,
    projectLutFile: file,
  });
  converter.projectSourceKey = converterSourceKey(converter);
  return converter;
}

describe("local template selection", () => {
  it("carries the selected browser-local template into the worker input", () => {
    const plan = inspectLocalWasm(state(), settings({ custom3mfTemplateId: "template-1" }));
    const template = {
      id: "template-1",
      name: "Tuned",
      printer_model: "Bambu Lab X2D",
      slicer: "BambuStudio",
      nozzle_diameter: ["0.4"],
      filament_count: 4,
      source_slicer: "BambuStudio",
      source_version: "02.09.01.70",
      fileName: "tuned.3mf",
      importedAt: "2026-11-30T00:00:00.000Z",
      settings: { outer_wall_speed: "47" },
    };
    const input = buildLocalWasmInputForPlan(
      plan,
      state().imageFile!,
      { bytes: new Uint8Array(), filename: "", materialTypes: [] },
      null,
      template,
    );

    expect(input.custom3mfTemplateId).toBe("template-1");
    expect(input.custom3mfTemplate).toEqual({
      outer_wall_speed: "47",
      _lumina_template_slicer: "BambuStudio",
    });
  });

  it("fails instead of silently using a missing template", () => {
    expect(() =>
      buildLocalWasmInputForPlan(
        inspectLocalWasm(state(), settings({ custom3mfTemplateId: "missing" })),
        state().imageFile!,
        { bytes: new Uint8Array(), filename: "", materialTypes: [] },
      ),
    ).toThrow("local_wasm_issue_template_missing");
  });
});

describe("inspectLocalWasm", () => {
  it("accepts the validated 4-colour 480x600 project and derives Bambu ids", () => {
    const plan = inspectLocalWasm(state(), settings());
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.meshWidth).toBe(480);
    expect(plan.meshHeight).toBe(600);
    expect(plan.pixelScaleMm).toBeCloseTo(0.1);
    expect(plan.materialCount).toBe(4);
    expect(plan.colorMode).toBe(ColorMode.FOUR_COLOR_RYBW);
    expect(plan.maxColorLayers).toBe(30);
    expect(plan.machineUid).toBe("bambu-lab:x2d");
    expect(plan.nozzleUid).toBe("nozzle:0.4mm");
    expect(plan.buildPlateUid).toBe("plate:textured-pei");
    expect(plan.slicerId).toBe("BambuStudio");
    expect(plan.printerId).toBe("bambu-lab-x2d");
    expect(plan.deviceProfileId).toBe(
      "BambuStudio:bbl:bambu-lab-x2d:0.4",
    );
    expect(plan.buildPlateId).toBe("textured-pei-plate");
  });

  it("keeps the default 48 and accepts the full local quantize range", () => {
    expect(inspectLocalWasm(state(), settings()).quantizeColors).toBe(48);
    for (const quantizeColors of [8, 64, 128, 255]) {
      const plan = inspectLocalWasm(state({ quantize_colors: quantizeColors }), settings());
      expect(plan.available).toBe(true);
      expect(plan.issues).toEqual([]);
      expect(plan.quantizeColors).toBe(quantizeColors);
    }
  });

  it.each([0, 7, 256, 8192])("rejects quantize %i outside the local range", (quantizeColors) => {
    const plan = inspectLocalWasm(state({ quantize_colors: quantizeColors }), settings());
    expect(plan.available).toBe(false);
    expect(plan.issues).toContainEqual({
      key: "local_wasm_issue_quantize",
      detail: String(quantizeColors),
    });
  });

  it("carries the chosen quantize count into the worker input", async () => {
    const converter = state({ quantize_colors: 128 });
    converter.projectMaterialArchiveFile = new File(
      [new Uint8Array([1, 2, 3])],
      "materials.zip",
      { type: "application/zip" },
    );
    converter.projectSourceKey = converterSourceKey(converter);
    const { input } = await buildLocalWasmInput(converter, settings());
    expect(input.quantizeColors).toBe(128);
  });

  it("defaults cleanup on and carries a disabled toggle into the worker input", async () => {
    expect(inspectLocalWasm(state(), settings()).enableCleanup).toBe(true);

    const converter = state({ enable_cleanup: false });
    converter.projectMaterialArchiveFile = new File(
      [new Uint8Array([1, 2, 3])],
      "materials.zip",
      { type: "application/zip" },
    );
    converter.projectSourceKey = converterSourceKey(converter);
    const { plan, input } = await buildLocalWasmInput(converter, settings());
    expect(plan.enableCleanup).toBe(false);
    expect(input.enableCleanup).toBe(false);
  });

  it("carries precise matching and hue protection only into LUT inputs", async () => {
    const hueOnly = localLutState();
    hueOnly.use_lut_constrained = false;
    hueOnly.hue_enable = true;
    hueOnly.chroma_gate = 25;
    const huePlan = inspectLocalWasm(hueOnly, settings());
    expect(huePlan.useLutConstrained).toBe(false);
    expect(huePlan.hueEnabled).toBe(true);
    expect(huePlan.hueWeight).toBe(0.5);
    expect(huePlan.chromaGate).toBe(25);

    const precise = localLutState();
    precise.use_lut_constrained = true;
    precise.hue_enable = true;
    precise.chroma_gate = 25;
    const { plan, input } = await buildLocalWasmInput(precise, settings());
    expect(plan.useLutConstrained).toBe(true);
    expect(plan.hueEnabled).toBe(true);
    expect(plan.hueWeight).toBe(0);
    expect(plan.chromaGate).toBe(25);
    expect(input.useLutConstrained).toBe(true);
    expect(input.hueWeight).toBe(0);
    expect(input.chromaGate).toBe(25);

    const materialPlan = inspectLocalWasm(
      state({ use_lut_constrained: true, hue_enable: true, chroma_gate: 25 }),
      settings(),
    );
    expect(materialPlan.useLutConstrained).toBe(false);
    expect(materialPlan.hueEnabled).toBe(false);
    expect(materialPlan.hueWeight).toBe(0);
    expect(materialPlan.chromaGate).toBe(0);
  });

  it("carries the backing infill density into the worker input", async () => {
    expect(inspectLocalWasm(state(), settings()).backingInfillDensityPercent).toBe(100);

    const converter = state({ backing_infill_density_percent: 35 });
    converter.projectMaterialArchiveFile = new File(
      [new Uint8Array([1, 2, 3])],
      "materials.zip",
      { type: "application/zip" },
    );
    converter.projectSourceKey = converterSourceKey(converter);
    const { plan, input } = await buildLocalWasmInput(converter, settings());
    expect(plan.backingInfillDensityPercent).toBe(35);
    expect(input.backingInfillDensityPercent).toBe(35);
  });

  it.each(["same_project", "separate_project"] as const)(
    "accepts separate backing with %s output and carries it into the worker input",
    async (backingOutput) => {
      const converter = state({ separate_backing: true, backingOutput: backingOutput });
      converter.projectMaterialArchiveFile = new File(
        [new Uint8Array([1, 2, 3])],
        "materials.zip",
        { type: "application/zip" },
      );
      converter.projectSourceKey = converterSourceKey(converter);
      const { plan, input } = await buildLocalWasmInput(converter, settings());
      expect(plan.available).toBe(true);
      expect(plan.issues).toEqual([]);
      expect(plan.separateBacking).toBe(true);
      expect(plan.backingOutput).toBe(backingOutput);
      expect(input.separateBacking).toBe(true);
      expect(input.backingOutput).toBe(backingOutput);
      expect(input.nozzleSizeMm).toBeCloseTo(0.4);
    },
  );

  it("normalizes an unsupported backing output mode to same_project", async () => {
    const converter = state({
      separate_backing: true,
      backingOutput: "two_files" as unknown as "separate_project",
    });
    converter.projectMaterialArchiveFile = new File(
      [new Uint8Array([1, 2, 3])],
      "materials.zip",
      { type: "application/zip" },
    );
    converter.projectSourceKey = converterSourceKey(converter);
    const { plan, input } = await buildLocalWasmInput(converter, settings());
    expect(plan.backingOutput).toBe("same_project");
    expect(input.backingOutput).toBe("same_project");
  });

  it("keeps the backing role split disabled when separate backing is off", () => {
    const plan = inspectLocalWasm(
      state({ separate_backing: false, backingOutput: "separate_project" }),
      settings(),
    );
    expect(plan.available).toBe(true);
    expect(plan.separateBacking).toBe(false);
    expect(plan.backingOutput).toBe("same_project");
  });

  it("normalizes a persisted out-of-range backing density", () => {
    expect(
      inspectLocalWasm(state({ backing_infill_density_percent: 0 }), settings())
        .backingInfillDensityPercent,
    ).toBe(5);
    expect(
      inspectLocalWasm(state({ backing_infill_density_percent: 140 }), settings())
        .backingInfillDensityPercent,
    ).toBe(100);
    expect(
      inspectLocalWasm(state({ backing_infill_density_percent: 42.6 }), settings())
        .backingInfillDensityPercent,
    ).toBe(43);
  });

  it("changes the plan key when only the backing density changes", () => {
    const full = inspectLocalWasm(state(), settings());
    const sparse = inspectLocalWasm(
      state({ backing_infill_density_percent: 20 }),
      settings(),
    );
    expect(
      localWasmPlanKey(state({ backing_infill_density_percent: 100 }), full),
    ).not.toBe(
      localWasmPlanKey(state({ backing_infill_density_percent: 20 }), sparse),
    );
  });

  it("changes the plan key when the backing output mode changes", () => {
    const combinedState = state({ separate_backing: true, backingOutput: "same_project" });
    const separateState = state({ separate_backing: true, backingOutput: "separate_project" });
    expect(
      localWasmPlanKey(combinedState, inspectLocalWasm(combinedState, settings())),
    ).not.toBe(
      localWasmPlanKey(separateState, inspectLocalWasm(separateState, settings())),
    );
  });

  it("changes the LUT plan key when precise matching or hue settings change", () => {
    const base = localLutState();
    const hue = localLutState();
    hue.hue_enable = true;
    hue.chroma_gate = 25;
    const precise = localLutState();
    precise.use_lut_constrained = true;
    expect(
      localWasmPlanKey(base, inspectLocalWasm(base, settings())),
    ).not.toBe(
      localWasmPlanKey(hue, inspectLocalWasm(hue, settings())),
    );
    expect(
      localWasmPlanKey(base, inspectLocalWasm(base, settings())),
    ).not.toBe(
      localWasmPlanKey(precise, inspectLocalWasm(precise, settings())),
    );
  });

  it("accepts six materials at five layers and derives the six-color mode", () => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: sixMaterials(), materialLayerCount: 5 }),
      settings(),
    );
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.materialCount).toBe(6);
    expect(plan.colorMode).toBe(ColorMode.SIX_COLOR);
    expect(plan.maxColorLayers).toBe(30);
    expect(plan.colorLayers).toBe(5);
  });

  it.each([6, 7, 8])("accepts six materials at %i layers", (layers) => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: sixMaterials(), materialLayerCount: layers }),
      settings(),
    );
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.maxColorLayers).toBe(30);
    expect(plan.colorLayers).toBe(layers);
  });

  it("accepts six materials at eight layers with the shared sampled catalog", () => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: sixMaterials(), materialLayerCount: 8 }),
      settings(),
    );
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.maxColorLayers).toBe(30);
    expect(plan.colorLayers).toBe(8);
  });

  it("accepts eight materials at five layers and derives the eight-color mode", () => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: eightMaterials(), materialLayerCount: 5 }),
      settings(),
    );
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.materialCount).toBe(8);
    expect(plan.colorMode).toBe(ColorMode.EIGHT_COLOR);
    expect(plan.maxColorLayers).toBe(30);
    expect(plan.colorLayers).toBe(5);
  });

  it("accepts eight materials at six layers", () => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: eightMaterials(), materialLayerCount: 6 }),
      settings(),
    );
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.maxColorLayers).toBe(30);
    expect(plan.colorLayers).toBe(6);
  });

  it("accepts eight materials at seven layers with the shared sampled catalog", () => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: eightMaterials(), materialLayerCount: 7 }),
      settings(),
    );
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.colorMode).toBe(ColorMode.EIGHT_COLOR);
    expect(plan.maxColorLayers).toBe(30);
    expect(plan.colorLayers).toBe(7);
  });

  it("builds worker input for 6x8 and 8x7", async () => {
    for (const [directories, layers] of [
      [sixMaterials(), 8],
      [eightMaterials(), 7],
    ] as const) {
      const converter = state({
        selectedMaterialDirNames: directories,
        materialLayerCount: layers,
      });
      converter.projectMaterialArchiveFile = new File(
        [new Uint8Array([1, 2, 3])],
        "materials.zip",
        { type: "application/zip" },
      );
      converter.projectSourceKey = converterSourceKey(converter);
      const { plan, input } = await buildLocalWasmInput(converter, settings());
      expect(plan.colorLayers).toBe(layers);
      expect(input.colorLayers).toBe(layers);
    }
  });

  it.each([5, 7])("rejects %i materials with an actionable material-count issue", (count) => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: MATERIALS.slice(0, count), materialLayerCount: 5 }),
      settings(),
    );
    expect(plan.available).toBe(false);
    expect(plan.colorMode).toBeNull();
    expect(plan.issues).toContainEqual({
      key: "local_wasm_issue_materials",
      detail: String(count),
    });
  });

  it("accepts OrcaSlicer with Orca registry device ids", () => {
    const plan = inspectLocalWasm(
      state(),
      settings({
        slicerSoftware: "OrcaSlicer",
        printerModel: "bambu-a1-mini",
      }),
    );
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.slicerId).toBe("OrcaSlicer");
    expect(plan.printerId).toBe("bambu-a1-mini");
    expect(plan.deviceProfileId).toBe(
      "OrcaSlicer:bbl:bambu-lab-a1-mini:0.4",
    );
    expect(plan.buildPlateId).toBe("textured-pei-plate");
    expect(plan.buildPlateUid).toBe("plate:textured-pei");
  });

  it("rejects a slicer without a local device table", () => {
    const plan = inspectLocalWasm(
      state(),
      settings({ slicerSoftware: "Cura" }),
    );
    expect(plan.available).toBe(false);
    expect(plan.issues).toContainEqual({
      key: "local_wasm_issue_slicer",
      detail: "Cura",
    });
  });

  it("normalises the legacy printer id without the lab segment", () => {
    const plan = inspectLocalWasm(state(), settings({ printerModel: "bambu-a1-mini" }));
    expect(plan.available).toBe(true);
    expect(plan.machineUid).toBe("bambu-lab:a1-mini");
  });

  it("uses the static registry identity for X1 Carbon and the selected plate", () => {
    const plan = inspectLocalWasm(
      state(),
      settings({
        printerModel: "bambu-x1c",
        nozzleSize: "0.6",
        buildPlateId: "smooth-pei-plate",
      }),
    );
    expect(plan.available).toBe(true);
    expect(plan.printerModel).toBe("bambu-x1c");
    expect(plan.machineUid).toBe("bambu-lab:x1-carbon");
    expect(plan.nozzleUid).toBe("nozzle:0.6mm");
    expect(plan.buildPlateId).toBe("smooth-pei-plate");
    expect(plan.buildPlateUid).toBe("plate:smooth-pei");
  });

  it("resolves an unsupported persisted plate to a supported A1 mini plate", () => {
    const plan = inspectLocalWasm(
      state(),
      settings({
        printerModel: "bambu-a1-mini",
        nozzleSize: "0.4",
        buildPlateId: "cool-plate",
      }),
    );
    expect(plan.available).toBe(true);
    expect(plan.buildPlateId).toBe("textured-pei-plate");
    expect(plan.buildPlateUid).toBe("plate:textured-pei");
  });

  it("accepts fixed colour layers up to ten and reports the taller stack", () => {
    const plan = inspectLocalWasm(state({ materialLayerCount: 8 }), settings());
    expect(plan.available).toBe(true);
    expect(plan.colorLayers).toBe(8);
    expect(plan.backingLayers).toBe(15);
    expect(plan.backingMm).toBeCloseTo(1.84);
  });

  it("accepts four materials at ten layers", () => {
    const plan = inspectLocalWasm(state({ materialLayerCount: 10 }), settings());
    expect(plan.available).toBe(true);
    expect(plan.maxColorLayers).toBe(30);
    expect(plan.colorLayers).toBe(10);
    expect(plan.backingMm).toBeCloseTo(2);
  });

  it("uses the backend high-fidelity 10 px/mm grid", () => {
    const plan = inspectLocalWasm(state(), settings());
    expect(plan.available).toBe(true);
    expect(plan.meshWidth).toBe(480);
    expect(plan.meshHeight).toBe(600);
    expect(plan.pixelScaleMm).toBeCloseTo(0.1);
  });

  it("rejects out-of-range or dynamic layers, local edits and non-Bambu printers", () => {
    const plan = inspectLocalWasm(
      state({
        materialLayerCount: 11,
        materialDynamicLayerCountEnabled: true,
        colorRemapMap: { "#000000": "#ffffff" },
      }),
      settings({ printerModel: "prusa-xl" }),
    );
    expect(plan.available).toBe(false);
    expect(plan.issues.map((issue) => issue.key)).toEqual(
      expect.arrayContaining([
        "local_wasm_issue_layers",
        "local_wasm_issue_edits",
        "local_wasm_issue_printer",
      ]),
    );
  });

  it("flags an aspect ratio change and a missing backing material", () => {
    const plan = inspectLocalWasm(
      state({ aspectRatio: 1, materialBackingMaterialDirName: "brand/missing" }),
      settings(),
    );
    expect(plan.available).toBe(false);
    expect(plan.issues.map((issue) => issue.key)).toEqual(
      expect.arrayContaining(["local_wasm_issue_aspect", "local_wasm_issue_backing_missing"]),
    );
  });
});

describe("localMaxColorLayers", () => {
  it("exposes the validated exact layer ceiling per material count", () => {
    expect(localMaxColorLayers(4)).toBe(30);
    expect(localMaxColorLayers(6)).toBe(30);
    expect(localMaxColorLayers(8)).toBe(30);
    expect(localMaxColorLayers(5)).toBeNull();
    expect(localMaxColorLayers(7)).toBeNull();
  });
});

describe("localConverterStatePatch", () => {
  it("clamps only above the shared 30-layer ceiling", () => {
    const high = localConverterStatePatch(state({ materialLayerCount: 31 }));
    expect(high.materialLayerCount).toBe(30);

    const sixPlan = localConverterStatePatch(
      state({ selectedMaterialDirNames: sixMaterials(), materialLayerCount: 9 }),
    );
    expect(sixPlan.materialLayerCount).toBeUndefined();

    const eightPlan = localConverterStatePatch(
      state({ selectedMaterialDirNames: eightMaterials(), materialLayerCount: 8 }),
    );
    expect(eightPlan.materialLayerCount).toBeUndefined();

    const fourPlan = localConverterStatePatch(state({ materialLayerCount: 11 }));
    expect(fourPlan.materialLayerCount).toBeUndefined();
  });

  it("keeps persisted layer counts inside the envelope", () => {
    expect(
      localConverterStatePatch(
        state({ selectedMaterialDirNames: sixMaterials(), materialLayerCount: 6 }),
      ).materialLayerCount,
    ).toBeUndefined();
    expect(
      localConverterStatePatch(
        state({ selectedMaterialDirNames: eightMaterials(), materialLayerCount: 6 }),
      ).materialLayerCount,
    ).toBeUndefined();
  });

  it("keeps separate backing and its output mode instead of resetting them", () => {
    expect(
      localConverterStatePatch(
        state({ separate_backing: true, backingOutput: "separate_project" }),
      ),
    ).not.toHaveProperty("separate_backing");
    expect(
      localConverterStatePatch(
        state({ separate_backing: true, backingOutput: "separate_project" }),
      ),
    ).not.toHaveProperty("backingOutput");
  });

  it("keeps the existing batch file list and mode for the local queue", () => {
    const patch = localConverterStatePatch(
      state({ batchMode: true, batchFiles: [new File(["a"], "a.png", { type: "image/png" })] }),
    );
    expect(patch).not.toHaveProperty("batchMode");
    expect(patch).not.toHaveProperty("batchFiles");
  });

  it("keeps an in-range quantize count and clamps a persisted one", () => {
    expect(localConverterStatePatch(state({ quantize_colors: 64 })).quantize_colors)
      .toBeUndefined();
    expect(localConverterStatePatch(state({ quantize_colors: 8192 })).quantize_colors)
      .toBe(255);
    expect(localConverterStatePatch(state({ quantize_colors: 4 })).quantize_colors)
      .toBe(8);
  });

  it("builds a four-color local LUT plan and worker input", async () => {
    const converter = localLutState();
    const { plan, input } = await buildLocalWasmInput(converter, settings());

    expect(plan.available).toBe(true);
    expect(plan.source).toBe("local-lut");
    expect(plan.colorMode).toBe(ColorMode.FOUR_COLOR_RYBW);
    expect(plan.colorLayers).toBe(5);
    expect(plan.materialCount).toBe(4);
    expect(plan.materialNames).toEqual(["slot-1", "slot-2", "slot-3", "slot-4"]);
    expect(plan.backingIndex).toBe(0);
    expect(plan.localLut?.name).toBe("tiny_4c");

    expect(input.source).toBe("local-lut");
    expect(input.localLut?.rowCount).toBe(4);
    expect(input.localLut?.layerCount).toBe(5);
    expect(Array.from(input.localLut?.stacks ?? [])).toEqual([
      0, 0, 0, 0, 0,
      0, 0, 0, 0, 1,
      0, 0, 0, 0, 2,
      0, 0, 0, 0, 3,
    ]);
    expect(input.colorLayers).toBe(5);
    expect(input.backingIndex).toBe(0);
  });

  it.each([
    [
      ColorMode.SIX_COLOR,
      "../tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy",
      "6c-cmyw",
      1296,
      ["white", "cyan", "magenta", "green", "yellow", "black"],
      [0, 3, 3, 0, 5],
    ],
    [
      ColorMode.EIGHT_COLOR,
      "../tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
      "8c-max",
      2738,
      [
        "slot-1-white",
        "slot-2-cyan",
        "slot-3-magenta",
        "slot-4-yellow",
        "slot-5-black",
        "slot-6-red",
        "slot-7-deep-blue",
        "slot-8-green",
      ],
      [5, 1, 3, 3, 4],
    ],
  ])(
    "builds a %s local LUT plan and worker input",
    async (mode, relative, name, rowCount, materialNames, lastStack) => {
      const converter = localLutState(mode, lutFile(relative, `${name}.npy`), name);
      const { plan, input } = await buildLocalWasmInput(converter, settings());

      expect(plan.available).toBe(true);
      expect(plan.source).toBe("local-lut");
      expect(plan.colorMode).toBe(mode);
      expect(plan.colorLayers).toBe(5);
      expect(plan.materialCount).toBe(materialNames.length);
      expect(plan.materialNames).toEqual(
        materialNames.map((_name, index) => `slot-${index + 1}`),
      );
      expect(plan.backingIndex).toBe(0);
      expect(plan.localLut?.name).toBe(name);

      expect(input.source).toBe("local-lut");
      expect(input.localLut?.rowCount).toBe(rowCount);
      expect(input.localLut?.layerCount).toBe(5);
      expect(input.localLut?.slotNames).toHaveLength(materialNames.length);
      expect(input.localLut?.stacks).toHaveLength(rowCount * 5);
      expect(Array.from(input.localLut?.stacks.slice(-5) ?? [])).toEqual(lastStack);
      expect(input.colorLayers).toBe(5);
      expect(input.backingIndex).toBe(0);
      expect(input.materialDirectories).toEqual(
        materialNames.map(
          (_name, index) => `local-lut/slot-${index + 1}`,
        ),
      );
    },
  );

  it("builds a five-color extended local LUT plan and worker input", async () => {
    const converter = localLutState(
      ColorMode.FIVE_COLOR_EXT,
      lutFile(
        "../tests/fixtures/lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy",
        "Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy",
      ),
      "5color",
    );
    const { plan, input } = await buildLocalWasmInput(converter, settings());

    expect(plan.available).toBe(true);
    expect(plan.source).toBe("local-lut");
    expect(plan.colorMode).toBe(ColorMode.FIVE_COLOR_EXT);
    expect(plan.colorLayers).toBe(6);
    expect(plan.maxColorLayers).toBe(6);
    expect(plan.materialCount).toBe(5);
    expect(plan.materialNames).toEqual([
      "slot-1",
      "slot-2",
      "slot-3",
      "slot-4",
      "slot-5",
    ]);
    expect(plan.backingIndex).toBe(0);
    expect(plan.localLut?.name).toBe("5color");

    expect(input.source).toBe("local-lut");
    expect(input.localLut?.rowCount).toBe(2468);
    expect(input.localLut?.layerCount).toBe(6);
    expect(input.localLut?.slotNames).toEqual([
      "White",
      "Red",
      "Yellow",
      "Blue",
      "Black",
    ]);
    expect(input.localLut?.stacks).toHaveLength(2468 * 6);
    expect(Array.from(input.localLut?.stacks.slice(0, 6) ?? [])).toEqual([
      -1, 0, 0, 0, 0, 0,
    ]);
    expect(Array.from(input.localLut?.stacks.slice(-6) ?? [])).toEqual([
      2, 1, 1, 3, 2, 0,
    ]);
    expect(input.colorLayers).toBe(6);
    expect(input.backingIndex).toBe(0);
    expect(input.materialDirectories).toEqual([
      "local-lut/slot-1",
      "local-lut/slot-2",
      "local-lut/slot-3",
      "local-lut/slot-4",
      "local-lut/slot-5",
    ]);
  });

  it("reports unsupported local LUT modes instead of building an input", () => {
    const converter = localLutState(ColorMode.BW);
    converter.projectLutFile = null;
    converter.localLutId = "bw-id";
    converter.projectSourceKey = converterSourceKey(converter);
    const plan = inspectLocalWasm(converter, settings());

    expect(plan.available).toBe(false);
    expect(plan.issues).toContainEqual({
      key: "local_wasm_issue_lut_mode",
      detail: ColorMode.BW,
    });
  });

  it("requires a selected local LUT for the legacy local source", () => {
    const converter = state({
      source_version: "legacy",
      localLutId: "",
      projectLutFile: null,
    });
    const plan = inspectLocalWasm(converter, settings());
    expect(plan.available).toBe(false);
    expect(plan.issues).toContainEqual({ key: "local_wasm_issue_source" });
  });
});
