import { describe, expect, it } from "vitest";

import { ColorMode, StructureMode } from "../../api/types";
import type { ConverterState } from "../../stores/converter/types";
import type { SettingsState } from "../../stores/settingsStore";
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
    selectedMaterialDirNames: MATERIALS.slice(0, 4),
    materialBackingMaterialDirName: "brand/white",
    projectMaterialArchiveFile: null,
    projectLutFile: null,
    projectSourceKey: null,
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

describe("inspectLocalWasm", () => {
  it("accepts the validated 4-colour 120x150 project and derives Bambu ids", () => {
    const plan = inspectLocalWasm(state(), settings());
    expect(plan.available).toBe(true);
    expect(plan.issues).toEqual([]);
    expect(plan.meshWidth).toBe(120);
    expect(plan.meshHeight).toBe(150);
    expect(plan.materialCount).toBe(4);
    expect(plan.colorMode).toBe(ColorMode.FOUR_COLOR_RYBW);
    expect(plan.maxColorLayers).toBe(10);
    expect(plan.machineUid).toBe("bambu-lab:x2d");
    expect(plan.nozzleUid).toBe("nozzle:0.4mm");
    expect(plan.buildPlateUid).toBe("plate:textured-pei");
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
    expect(plan.maxColorLayers).toBe(5);
    expect(plan.colorLayers).toBe(5);
  });

  it("rejects six materials above the validated five-layer cap", () => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: sixMaterials(), materialLayerCount: 6 }),
      settings(),
    );
    expect(plan.available).toBe(false);
    expect(plan.issues).toContainEqual({
      key: "local_wasm_issue_layer_cap",
      detail: "6x6",
    });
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
    expect(plan.maxColorLayers).toBe(5);
    expect(plan.colorLayers).toBe(5);
  });

  it("rejects eight materials above the validated five-layer cap", () => {
    const plan = inspectLocalWasm(
      state({ selectedMaterialDirNames: eightMaterials(), materialLayerCount: 6 }),
      settings(),
    );
    expect(plan.available).toBe(false);
    expect(plan.colorMode).toBe(ColorMode.EIGHT_COLOR);
    expect(plan.issues).toContainEqual({
      key: "local_wasm_issue_layer_cap",
      detail: "8x6",
    });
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

  it("supports a 0.2 mm/px high-fidelity mesh", () => {
    const plan = inspectLocalWasm(state(), settings(), 0.2);
    expect(plan.available).toBe(true);
    expect(plan.meshWidth).toBe(240);
    expect(plan.meshHeight).toBe(300);
    expect(plan.pixelScaleMm).toBeCloseTo(0.2);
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
