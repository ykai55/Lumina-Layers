import { describe, expect, it } from "vitest";

import {
  buildLocalGenerationConfig,
  buildMaterialLayerPreviews,
  buildProductionRequest,
  localPipelineSettings,
  localProductionFallbackError,
  type LocalWasmInput,
  type MaterialPreviewPayload,
  type ProductionFacts,
} from "../localExport";
import { localCoarseBackingLayerHeightMm } from "../localCapabilities";

const MATERIALS = [
  { id: 0, name: "Bambu PLA Basic 白色", color: "#FFFFFF" },
  { id: 1, name: "Bambu PLA Basic 红色", color: "#FE3D36" },
  { id: 2, name: "Bambu PLA Basic 黄色", color: "#F4EE2A" },
  { id: 3, name: "Bambu PLA Basic 蓝色", color: "#2349B1" },
  { id: 4, name: "Bambu PLA Basic 绿色", color: "#0FAB5A" },
  { id: 5, name: "Bambu PLA Basic 黑色", color: "#413F3F" },
  { id: 6, name: "Bambu PLA Basic 青色", color: "#0086D6" },
  { id: 7, name: "Bambu PLA Basic 品红", color: "#FE36A2" },
];

const SIX_MATERIALS = MATERIALS.slice(0, 6);
const EIGHT_MATERIALS = MATERIALS.slice(0, 8);

function productionObject(partId: number, materialIndex: number) {
  return {
    part_id: partId,
    material_index: materialIndex,
    name: MATERIALS[materialIndex].name,
    color: MATERIALS[materialIndex].color,
    bbox_min: [0, 0, 0] as [number, number, number],
    bbox_max: [48, 60, 1.6] as [number, number, number],
    center: [24, 30, 0.8] as [number, number, number],
    vertex_count: 100 * partId,
    triangle_count: 200 * partId,
    volume: 1000 + partId,
  };
}

function facts(overrides: Partial<ProductionFacts> = {}): ProductionFacts {
  return {
    assembly_id: 6,
    source_file: "art-production.3mf",
    materials: SIX_MATERIALS.map((material) => ({ ...material })),
    // Palette slot 1 (red) has no triangles; the other five are used.
    objects: [
      productionObject(1, 0),
      productionObject(2, 2),
      productionObject(3, 3),
      productionObject(4, 4),
      productionObject(5, 5),
    ],
    total_vertices: 1500,
    total_triangles: 3000,
    total_volume: 5015,
    bbox_min: [0, 0, 0],
    bbox_max: [48, 60, 1.6],
    layer_ranges: {
      model_index: 1,
      ranges: [{
        min_z: 0.4,
        max_z: 1.6,
        use_default_extruder: true,
        layer_height_mm: 0.2,
      }],
    },
    ...overrides,
  };
}

function input(overrides: Partial<LocalWasmInput> = {}): LocalWasmInput {
  return {
    title: "art",
    image: new File([new Uint8Array([1])], "art.png", { type: "image/png" }),
    source: "material",
    localLut: null,
    materialsBytes: new Uint8Array(),
    materialsFilename: "lumina_materials_6.zip",
    materialTypes: ["PLA", "PLA", "PETG", "ABS", "ASA", "TPU"],
    materialDirectories: SIX_MATERIALS.map((material) => `brand/${material.id}`),
    backingIndex: 0,
    targetWidthMm: 48,
    targetHeightMm: 60,
    layerHeightMm: 0.08,
    colorLayers: 5,
    backingLayers: 15,
    colorMode: "6-Color (CMYWGK 1296)",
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
    machineUid: "bambu-lab:x2d",
    nozzleUid: "nozzle:0.4mm",
    buildPlateUid: "plate:textured-pei",
    ...overrides,
  };
}

interface RequestProject {
  source_materials: Array<{ name: string; material_type: string; colour: string }>;
  process_settings?: {
    initial_layer_height?: string;
    initial_layer_print_height?: string;
    sparse_infill_density?: string;
    sparse_infill_pattern?: string;
  };
}

interface RequestModel {
  assembly_id: number;
  face_count: number;
  part_face_counts: Record<string, number>;
  component_inputs?: {
    layer_config_ranges?: ProductionFacts["layer_ranges"];
  };
  parts: Array<{
    part_id: number;
    material_index: number;
    source_object_id: number;
  }>;
}

function request(factsValue: ProductionFacts) {
  const built = buildProductionRequest(factsValue, input());
  return {
    project: built.project as unknown as RequestProject,
    model: built.model as unknown as RequestModel,
  };
}

describe("buildProductionRequest", () => {
  it("keeps every selected material even when one has no geometry", () => {
    const { project, model } = request(facts());

    expect(project.source_materials).toHaveLength(6);
    expect(project.source_materials.map((material) => material.colour)).toEqual(
      SIX_MATERIALS.map((material) => material.color),
    );
    expect(project.source_materials.map((material) => material.material_type)).toEqual([
      "PLA Basic",
      "PLA Basic",
      "PETG Basic",
      "ABS",
      "ASA",
      "TPU",
    ]);

    expect(model.parts).toHaveLength(5);
    expect(model.parts.map((part) => part.part_id)).toEqual([1, 2, 3, 4, 5]);
    expect(model.parts.map((part) => part.source_object_id)).toEqual([1, 2, 3, 4, 5]);
    // Palette slots survive the compact part ids: red (slot 1) is absent.
    expect(model.parts.map((part) => part.material_index)).toEqual([0, 2, 3, 4, 5]);
    expect(model.assembly_id).toBe(6);
    expect(model.face_count).toBe(3000);
    expect(Object.keys(model.part_face_counts)).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("builds eight filament slots with compact part ids and process alignment", () => {
    const built = buildProductionRequest(
      facts({
        assembly_id: 9,
        materials: EIGHT_MATERIALS.map((material) => ({ ...material })),
        objects: EIGHT_MATERIALS.map((_, index) => productionObject(index + 1, index)),
      }),
      input({
        materialDirectories: EIGHT_MATERIALS.map((material) => `brand/${material.id}`),
        materialTypes: new Array(8).fill("PLA"),
        materialsFilename: "lumina_materials_8.zip",
      }),
    );
    const project = built.project as unknown as RequestProject;
    const model = built.model as unknown as RequestModel;

    expect(project.source_materials).toHaveLength(8);
    expect(project.source_materials.map((material) => material.colour)).toEqual(
      EIGHT_MATERIALS.map((material) => material.color),
    );
    expect(model.parts.map((part) => part.part_id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(model.parts.map((part) => part.material_index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(model.assembly_id).toBe(9);
    expect(project.process_settings).toEqual({
      initial_layer_height: "0.08",
      initial_layer_print_height: "0.08",
      sparse_infill_density: "100%",
      sparse_infill_pattern: "zig-zag",
    });
  });

  it("disambiguates duplicate material names by palette slot", () => {
    const duplicate = SIX_MATERIALS.map((material, index) => ({
      ...material,
      name: index === 0 || index === 1 ? "Bambu PLA Basic" : material.name,
    }));
    const { project } = request(facts({ materials: duplicate }));
    const names = project.source_materials.map((material) => material.name);

    expect(new Set(names).size).toBe(names.length);
    expect(names[0]).toBe("Bambu PLA Basic (slot 1)");
    expect(names[1]).toBe("Bambu PLA Basic (slot 2)");
  });

  it("rejects facts without the selected material palette", () => {
    expect(() => buildProductionRequest(facts({ materials: [] }), input())).toThrow(
      /material palette/,
    );
  });

  it("pins the first layer to the color-layer height for six materials", () => {
    const { project } = request(facts());

    expect(project.process_settings).toEqual({
      initial_layer_height: "0.08",
      initial_layer_print_height: "0.08",
      sparse_infill_density: "100%",
      sparse_infill_pattern: "zig-zag",
    });
  });

  it("pins the first layer for four materials like six and eight", () => {
    const fourMaterials = MATERIALS.slice(0, 4);
    const fourMaterialInput = input({
      materialDirectories: fourMaterials.map((material) => `brand/${material.id}`),
      materialTypes: ["PLA", "PLA", "PLA", "PLA"],
      materialsFilename: "lumina_materials_4.zip",
    });
    const built = buildProductionRequest(
      facts({
        assembly_id: 5,
        materials: fourMaterials,
        objects: fourMaterials.map((_, index) => productionObject(index + 1, index)),
      }),
      fourMaterialInput,
    );

    expect((built.project as unknown as RequestProject).process_settings).toEqual({
      initial_layer_height: "0.08",
      initial_layer_print_height: "0.08",
      sparse_infill_density: "100%",
      sparse_infill_pattern: "zig-zag",
    });
  });

  it("writes the requested backing density and keeps the viewing side solid", () => {
    const built = buildProductionRequest(
      facts(),
      input({ backingInfillDensityPercent: 20 }),
    );
    const project = built.project as unknown as RequestProject;
    const model = built.model as unknown as RequestModel;

    expect(project.process_settings?.sparse_infill_density).toBe("20%");
    expect(project.process_settings?.sparse_infill_pattern).toBeUndefined();
    expect(built.layer_ranges).toEqual({
      model_index: 1,
      ranges: [
        { min_z: 0, max_z: 0.4, infill_density_percent: 100 },
        {
          min_z: 0.4,
          max_z: 1.6,
          use_default_extruder: true,
          layer_height_mm: 0.2,
          infill_density_percent: 100,
        },
      ],
    });
    expect(model.component_inputs?.layer_config_ranges).toEqual(built.layer_ranges);
  });

  it("keeps the protected range aligned for a ten-layer colour stack", () => {
    const built = buildProductionRequest(
      facts({
        layer_ranges: {
          model_index: 1,
          ranges: [{
            min_z: 0.8,
            max_z: 2,
            use_default_extruder: true,
            layer_height_mm: 0.2,
          }],
        },
      }),
      input({ colorLayers: 10, backingInfillDensityPercent: 20 }),
    );

    expect(built.layer_ranges.ranges).toEqual([
      { min_z: 0, max_z: 0.8, infill_density_percent: 100 },
      {
        min_z: 0.8,
        max_z: 2,
        use_default_extruder: true,
        layer_height_mm: 0.2,
        infill_density_percent: 100,
      },
    ]);
  });

  it("leaves the layer ranges untouched at the default 100 percent", () => {
    const layerRanges = facts().layer_ranges;
    const built = buildProductionRequest(facts(), input());

    expect(built.layer_ranges).toEqual(layerRanges);
  });

  it("builds a standalone model project with no backing range", () => {
    const built = buildProductionRequest(
      facts({ layer_ranges: { model_index: 1, ranges: [] } }),
      input({ separateBacking: true, backingOutput: "separate_project" }),
      "model",
    );
    const project = built.project as unknown as RequestProject;

    expect(built.layer_ranges).toEqual({
      model_index: 1,
      ranges: [{ min_z: 0, max_z: 0.4, layer_height_mm: 0.08 }],
    });
    expect(project.process_settings).toEqual({
      initial_layer_height: "0.08",
      initial_layer_print_height: "0.08",
      sparse_infill_density: "100%",
      sparse_infill_pattern: "zig-zag",
    });
  });

  it("builds a standalone backing project with a coarse layer range", () => {
    const built = buildProductionRequest(
      facts({ layer_ranges: { model_index: 1, ranges: [] } }),
      input({ separateBacking: true, backingOutput: "separate_project" }),
      "backing",
    );
    const project = built.project as unknown as RequestProject;

    // 1.2 mm = 0.08 first layer + 7 × 0.16 mm coarse layers.
    expect(built.layer_ranges).toEqual({
      model_index: 1,
      ranges: [{
        min_z: 0,
        max_z: 1.2,
        use_default_extruder: true,
        layer_height_mm: 0.16,
      }],
    });
    expect(project.process_settings?.sparse_infill_density).toBe("100%");
  });

  it("keeps the requested backing density and protects the full standalone backing", () => {
    const built = buildProductionRequest(
      facts({ layer_ranges: { model_index: 1, ranges: [] } }),
      input({
        separateBacking: true,
        backingOutput: "separate_project",
        backingInfillDensityPercent: 20,
      }),
      "backing",
    );
    const project = built.project as unknown as RequestProject;

    expect(project.process_settings?.sparse_infill_density).toBe("20%");
    expect(project.process_settings?.sparse_infill_pattern).toBeUndefined();
    expect(built.layer_ranges.ranges).toEqual([{
      min_z: 0,
      max_z: 1.2,
      use_default_extruder: true,
      layer_height_mm: 0.16,
      infill_density_percent: 100,
    }]);
  });
});

describe("localCoarseBackingLayerHeightMm", () => {
  it("ends exactly at the 1.2 mm backing boundary for common nozzles", () => {
    expect(localCoarseBackingLayerHeightMm(1.2, 0.08, 0.4)).toBeCloseTo(0.16);
    expect(localCoarseBackingLayerHeightMm(1.2, 0.08, 0.2)).toBeCloseTo(0.14);
    expect(
      localCoarseBackingLayerHeightMm(1.2, 0.08, 0.4)! * 7 + 0.08,
    ).toBeCloseTo(1.2);
  });

  it("returns null for a backing the first layer already fills", () => {
    expect(localCoarseBackingLayerHeightMm(0.08, 0.08, 0.4)).toBeNull();
    expect(localCoarseBackingLayerHeightMm(0, 0.08, 0.4)).toBeNull();
  });
});

describe("localPipelineSettings", () => {
  it("passes the chosen quantize count and fixed layer envelope to the worker", () => {
    expect(localPipelineSettings(input({
      quantizeColors: 64,
      colorLayers: 6,
      layerHeightMm: 0.08,
      enableCleanup: false,
      autoDynamicRange: true,
    }))).toEqual({
      quantizeColors: 64,
      minLayerCount: 6,
      maxLayerCount: 6,
      colorLayers: 6,
      colorMode: "6-Color (CMYWGK 1296)",
      layerHeightMm: 0.08,
      enableCleanup: false,
      autoDynamicRange: true,
      useLutConstrained: false,
      hueWeight: 0,
      chromaGate: 0,
    });
  });

  it("passes LUT-constrained and hue settings only for LUT sources", () => {
    const lutSettings = localPipelineSettings(input({
      source: "local-lut",
      useLutConstrained: true,
      hueEnabled: true,
      hueWeight: 0,
      chromaGate: 25,
    }));
    expect(lutSettings.useLutConstrained).toBe(true);
    expect(lutSettings.hueWeight).toBe(0);
    expect(lutSettings.chromaGate).toBe(25);

    const materialSettings = localPipelineSettings(input({
      source: "material",
      useLutConstrained: true,
      hueEnabled: true,
      hueWeight: 0.5,
      chromaGate: 25,
    }));
    expect(materialSettings.useLutConstrained).toBe(false);
    expect(materialSettings.hueWeight).toBe(0);
    expect(materialSettings.chromaGate).toBe(0);
  });
});

describe("buildLocalGenerationConfig", () => {
  it("records the effective quantize count and layers for the 3MF provenance", () => {
    expect(buildLocalGenerationConfig(input({ quantizeColors: 128 }))).toEqual({
      schema: "lumina-local-generation-v1",
      project_role: "combined",
      separate_backing: false,
      backing_output: "same_project",
      quantize_colors: 128,
      enable_cleanup: true,
      auto_dynamic_range: false,
      color_layers: 5,
      backing_layers: 15,
      backing_infill_density_percent: 100,
      layer_height_mm: 0.08,
      material_count: 6,
      local_lut: null,
    });
  });

  it("records the worker's effective count when it differs from the plan", () => {
    expect(
      buildLocalGenerationConfig(input({ quantizeColors: 128 }), 127).quantize_colors,
    ).toBe(127);
  });

  it("records the project role and separate backing mode", () => {
    const config = buildLocalGenerationConfig(
      input({ separateBacking: true, backingOutput: "separate_project" }),
      48,
      "backing",
    );
    expect(config.separate_backing).toBe(true);
    expect(config.backing_output).toBe("separate_project");
    expect(config.project_role).toBe("backing");
  });
});

describe("localProductionFallbackError", () => {
  it("fails closed for 6 and 8 materials without Production metadata", () => {
    expect(localProductionFallbackError(6, false)).toMatch(/6-color/);
    expect(localProductionFallbackError(8, false)).toMatch(/8-color/);
    expect(localProductionFallbackError(6, true)).toBeNull();
    expect(localProductionFallbackError(8, true)).toBeNull();
  });

  it("keeps the warned core fallback for the 4-color baseline", () => {
    expect(localProductionFallbackError(4, false)).toBeNull();
    expect(localProductionFallbackError(4, true)).toBeNull();
  });
});

describe("buildMaterialLayerPreviews", () => {
  const PALETTE = Array.from({ length: 10 }, (_, index) => ({
    estimated_rgb: [index * 20, 255 - index * 20, index * 10],
  }));

  function payload(
    labels: Uint8Array | Int16Array,
    colorLayers: number,
    materialCount = colorLayers,
    width = 2,
    height = 2,
  ): MaterialPreviewPayload {
    const recipes = new Int32Array(2 * colorLayers);
    for (let target = 0; target < 2; target += 1) {
      for (let layer = 0; layer < colorLayers; layer += 1) {
        recipes[target * colorLayers + layer] = layer % materialCount;
      }
    }
    return {
      meshShape: { width, height },
      meshLabels: labels,
      meshRecipes: recipes,
      catalog: { material_palette: PALETTE },
    };
  }

  it.each([
    { materials: 4, colorLayers: 5 },
    { materials: 6, colorLayers: 7 },
    { materials: 8, colorLayers: 6 },
  ])(
    "builds one bottom-to-top preview for a $materials-color, $colorLayers-layer result",
    ({ materials, colorLayers }) => {
      const previews = buildMaterialLayerPreviews(
        payload(new Uint8Array([0, 1, 1, 0]), colorLayers, materials),
        colorLayers,
      );

      expect(previews.map((preview) => preview.layer)).toEqual(
        Array.from({ length: colorLayers }, (_, index) => index + 1),
      );
      for (const preview of previews) {
        const material = (preview.layer - 1) % materials;
        const rgb = PALETTE[material].estimated_rgb;
        expect(Array.from(preview.rgba.slice(0, 4))).toEqual([...rgb, 255]);
      }
    },
  );

  it("downsamples large meshes so each thumbnail stays small", () => {
    const colorLayers = 8;
    const labels = new Uint8Array(600 * 600);
    const previews = buildMaterialLayerPreviews(
      payload(labels, colorLayers, colorLayers, 600, 600),
      colorLayers,
    );

    expect(previews).toHaveLength(colorLayers);
    for (const preview of previews) {
      expect(Math.max(preview.width, preview.height)).toBe(300);
      expect(preview.rgba.byteLength).toBe(preview.width * preview.height * 4);
    }
  });

  it("returns no layer previews when the payload has no recipes", () => {
    const previews = buildMaterialLayerPreviews(
      {
        meshShape: { width: 2, height: 2 },
        meshLabels: new Uint8Array([0, 0, 0, 0]),
        meshRecipes: null,
        catalog: { material_palette: PALETTE },
      },
      5,
    );

    expect(previews).toEqual([]);
  });

  it("renders air recipe members transparent without disturbing other layers", () => {
    const colorLayers = 6;
    const recipes = new Int32Array([
      0, 1, -1, 2, 3, 4,
      4, 3, -1, 1, 0, 2,
    ]);
    const previews = buildMaterialLayerPreviews(
      {
        meshShape: { width: 2, height: 1 },
        meshLabels: new Int16Array([0, 1]),
        meshRecipes: recipes,
        catalog: { material_palette: PALETTE },
      },
      colorLayers,
    );

    expect(previews).toHaveLength(colorLayers);
    const airLayer = previews[2];
    const alpha = Array.from(airLayer.rgba).filter((_, index) => index % 4 === 3);
    expect(alpha).toEqual([0, 0]);
    const below = previews[1];
    expect(Array.from(below.rgba.slice(0, 4))).toEqual([
      ...PALETTE[1].estimated_rgb,
      255,
    ]);
    const above = previews[3];
    expect(Array.from(above.rgba.slice(0, 4))).toEqual([
      ...PALETTE[2].estimated_rgb,
      255,
    ]);
    expect(Array.from(above.rgba.slice(4, 8))).toEqual([
      ...PALETTE[1].estimated_rgb,
      255,
    ]);
  });

  it("renders air labels as transparent instead of palette index 0", () => {
    const labels = new Int16Array([0, -1, 1, -1]);
    const colorLayers = 5;
    const previews = buildMaterialLayerPreviews(
      payload(labels, colorLayers, colorLayers),
      colorLayers,
    );

    expect(previews).toHaveLength(colorLayers);
    for (const preview of previews) {
      const alpha = Array.from(preview.rgba).filter((_, index) => index % 4 === 3);
      const rgbAtZero = Array.from(preview.rgba.slice(0, 3));
      const rgbAtAir = Array.from(preview.rgba.slice(4, 7));
      expect(alpha).toEqual([255, 0, 255, 0]);
      expect(rgbAtAir).toEqual([0, 0, 0]);
      if (preview.layer === 1) {
        expect(rgbAtZero).toEqual(PALETTE[0].estimated_rgb);
      }
    }
  });
});
