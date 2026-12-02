import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ColorMode, StructureMode } from "../../api/types";
import {
  createProjectAsset,
  createProjectSnapshot,
} from "../../project/identity";
import { parseProject, serializeProject } from "../../project/archive";
import { readConverterPayload } from "../../project/converterPayload";
import { payloadOf } from "../../project/adapters/converterAdapter";
import type { JsonObject, WorkflowDocument } from "../../project/types";
import { DEFAULT_STATE, useConverterStore } from "../../stores/converter";
import { boundProjectResources, captureProjectSettings, converterSourceKey } from "../../stores/converter/project";
import { DEFAULT_SETTINGS, useSettingsStore } from "../../stores/settingsStore";
import { buildLocalWasmInput, inspectLocalWasm } from "../prepareLocalExport";
import { localConverterStatePatch } from "../localState";
import {
  importLocalLumProject,
  importLocalLumProjectFile,
  inspectLocalLumProject,
  LumProjectImportError,
} from "../localProjectImport";
import { readLumProject } from "../lumProject";

const DIRECTORIES = [
  "brand/dark",
  "brand/yellow",
  "brand/red",
  "brand/white",
];
const SIX_DIRECTORIES = [...DIRECTORIES, "brand/blue", "brand/green"];

const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMwCq34DwADuwH/hxaC9AAAAABJRU5ErkJggg==",
  ),
  (character) => character.charCodeAt(0),
);

function materialArchive(directories: string[], omitStageA = false): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  const encoder = new TextEncoder();
  for (const directory of directories) {
    entries[`materials/${directory}/material.json`] = encoder.encode(
      JSON.stringify({ material_type: "PLA", directory }),
    );
    if (!omitStageA) {
      entries[`materials/${directory}/stage_A_parameters.json`] = encoder.encode(
        JSON.stringify({ directory, params: {} }),
      );
    }
  }
  entries["lumina_material_export.json"] = encoder.encode("{}");
  return zipSync(entries);
}

function converterPayload(options: {
  directories?: string[];
  layerCount?: number;
  dynamicLayerCount?: boolean;
  quantizeColors?: number;
  cleanup?: boolean;
  autoDynamicRange?: boolean;
  layerHeight?: number;
  spacerThick?: number;
  backingInfillDensityPercent?: number;
  structureMode?: string;
  slicer?: string;
  printer?: string;
  outline?: boolean;
} = {}): JsonObject {
  const directories = options.directories ?? DIRECTORIES;
  const printer = options.printer ?? "bambu-lab-x2d";
  const slicer = options.slicer ?? "BambuStudio";
  return {
    files: {
      primary: "converter.image",
      original: null,
      materials: "converter.materials",
      lut: null,
      editor: null,
      template: null,
      batch: [],
    },
    recipe: {
      base: {
        color_mode: "4-Color (RYBW)",
        modeling_mode: "high-fidelity",
        target_width_mm: 48,
        target_height_mm: 60,
        quantize_colors: options.quantizeColors ?? 48,
        enable_cleanup: options.cleanup ?? true,
        ...(options.autoDynamicRange === undefined
          ? {}
          : { auto_dynamic_range: options.autoDynamicRange }),
      },
      source: {
        source_version: "material",
        selected_material_dir_names: directories,
        material_layer_count: options.layerCount ?? 5,
        material_min_layer_count: 5,
        material_max_layer_count: 10,
        material_dynamic_layer_count_enabled:
          options.dynamicLayerCount ?? false,
        material_layer_height_mm: options.layerHeight ?? 0.08,
        material_backing_material_dir_name: directories[3] ?? directories[0],
        model_enable: false,
        model_only: false,
      },
      device: {
        printer_id: printer,
        slicer,
        nozzle_size: "0.4",
        build_plate_id: "textured-pei-plate",
        device_profile_id: `${slicer}:bbl:${printer}:0.4`,
      },
      geometry: {
        spacer_thick: options.spacerThick ?? 1.2,
        backing_infill_density_percent:
          options.backingInfillDensityPercent ?? 100,
        structure_mode: options.structureMode ?? StructureMode.SINGLE_SIDED,
        separate_backing: false,
        backing_output: "same_project",
        add_loop: false,
      },
      relief: { enable_relief: false },
      outline: { enable_outline: options.outline ?? false },
      cloisonne: { enable_cloisonne: false },
      coating: { enable_coating: false },
      color_ops: {
        replacement_regions: [],
        recipe_overrides: [],
        free_color_set: [],
      },
      fridge_magnet: { enable_fridge_magnet: false, fridge_magnets: [] },
      puzzle: { puzzle_enabled: false },
      large_format: { large_format_enabled: false },
    },
    settings: {
      ...captureProjectSettings(DEFAULT_SETTINGS),
      printerModel: printer,
      slicerSoftware: slicer,
      nozzleSize: "0.4",
      buildPlateId: "textured-pei-plate",
      deviceProfileId: `${slicer}:bbl:${printer}:0.4`,
      custom3mfTemplateId: null,
    },
    editor: { batchMode: false },
    model: {
      enabled: false,
      faceIndex: null,
      rotation: { ...DEFAULT_STATE.modelSurfaceModelRotation },
      placement: { ...DEFAULT_STATE.modelSurfacePlacement },
    },
    workshopSource: null,
    nativeBrand: null,
  };
}

async function projectBytes(options: Parameters<typeof converterPayload>[0] & {
  omitStageA?: boolean;
  imageMime?: string;
} = {}): Promise<Uint8Array> {
  const directories = options.directories ?? DIRECTORIES;
  const imageBytes =
    options.imageMime === "image/svg+xml"
      ? new TextEncoder().encode("<svg xmlns=\"http://www.w3.org/2000/svg\"/>")
      : PNG_BYTES;
  const image = await createProjectAsset(
    "converter.image",
    imageBytes,
    options.imageMime ?? "image/png",
    options.imageMime === "image/svg+xml" ? "art.svg" : "art.png",
  );
  const materials = await createProjectAsset(
    "converter.materials",
    materialArchive(directories, options.omitStageA),
    "application/zip",
    "materials.zip",
    "resource",
  );
  const document: WorkflowDocument = {
    documentId: "converter.main",
    kind: "converter",
    schemaVersion: 2,
    payload: converterPayload(options),
    inputRevisionIds: [],
    resourceRefs: ["converter.image", "converter.materials"],
    requiredCapabilities: ["converter.recipe-v5"],
  };
  const snapshot = createProjectSnapshot({
    name: "Sample local project",
    workflowKinds: ["converter"],
    documents: [document],
    assets: [image, materials],
  });
  return serializeProject(snapshot);
}

async function readFixture(options: Parameters<typeof projectBytes>[0] = {}) {
  return readLumProject(await projectBytes(options));
}

function issueKeys(issues: { key: string }[]): string[] {
  return issues.map((item) => item.key);
}

describe("readLumProject", () => {
  it("reads the primary image, material archive and converter settings", async () => {
    const project = await readFixture();
    expect(project.name).toBe("Sample local project");
    expect(project.image.filename).toBe("art.png");
    expect(project.image.bytes).toEqual(PNG_BYTES);
    expect(project.materials?.filename).toBe("materials.zip");
    expect(project.settings.selectedMaterialDirectories).toEqual(DIRECTORIES);
    expect(project.settings.targetWidthMm).toBe(48);
    expect(project.settings.targetHeightMm).toBe(60);
    expect(project.settings.layerCount).toBe(5);
    expect(project.settings.layerHeightMm).toBe(0.08);
    expect(project.settings.backingInfillDensityPercent).toBe(100);
    expect(project.settings.cleanupEnabled).toBe(true);
    expect(project.settings.autoDynamicRange).toBeNull();
    expect(project.settings.device.printerModel).toBe("bambu-lab-x2d");
  });

  it("shares converter payload mapping with converterAdapter.payloadOf", async () => {
    const bytes = await projectBytes({
      directories: SIX_DIRECTORIES,
      layerCount: 6,
      quantizeColors: 128,
      cleanup: false,
      autoDynamicRange: true,
    });
    const snapshot = await parseProject(bytes);
    const document = Object.values(snapshot.documents).find(
      (item) => item.kind === "converter",
    );
    expect(document).toBeDefined();
    const shared = readConverterPayload(snapshot);
    const adapter = payloadOf(document!);
    const project = await readLumProject(bytes);

    const payloadView = (payload: typeof shared) => ({
      color_mode: payload.recipe.base.color_mode,
      target_width: payload.recipe.base.target_width_mm,
      quantize_colors: payload.recipe.base.quantize_colors,
      layer_count: payload.recipe.source?.material_layer_count ?? null,
      layer_height: payload.recipe.source?.material_layer_height_mm ?? null,
      cleanup: payload.recipe.base.enable_cleanup,
      auto_dynamic_range: payload.recipe.base.auto_dynamic_range ?? null,
      materials: payload.recipe.source?.selected_material_dir_names ?? [],
    });
    expect(payloadView(shared)).toEqual(payloadView(adapter));
    expect(project.settings).toMatchObject({
      colorMode: shared.recipe.base.color_mode,
      targetWidthMm: shared.recipe.base.target_width_mm,
      quantizeColors: shared.recipe.base.quantize_colors,
      layerCount: shared.recipe.source?.material_layer_count,
      layerHeightMm: shared.recipe.source?.material_layer_height_mm,
      cleanupEnabled: shared.recipe.base.enable_cleanup,
      autoDynamicRange: shared.recipe.base.auto_dynamic_range,
      selectedMaterialDirectories:
        shared.recipe.source?.selected_material_dir_names,
    });
  });

  it("rejects a file that is not a lumina-project ZIP", async () => {
    await expect(
      readLumProject(new Uint8Array([1, 2, 3, 4])),
    ).rejects.toThrow(/Invalid project ZIP|Project ZIP/);
  });
});

describe("inspectLocalLumProject", () => {
  it("accepts a four-material project and derives the local plan", async () => {
    const project = await readFixture();
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan).not.toBeNull();
    expect(inspected.plan?.colorMode).toBe(ColorMode.FOUR_COLOR_RYBW);
    expect(inspected.plan?.colorLayers).toBe(5);
    expect(inspected.plan?.quantizeColors).toBe(48);
    expect(inspected.plan?.cleanupEnabled).toBe(true);
    expect(inspected.plan?.materialDirectories).toEqual(DIRECTORIES);
    expect(inspected.plan?.backingMaterialDirectoryName).toBe("brand/white");
    expect(inspected.plan?.device.printerModel).toBe("bambu-lab-x2d");
    expect(inspected.plan?.device.nozzleSize).toBe("0.4");
    expect(inspected.plan?.device.buildPlateId).toBe("textured-pei-plate");
  });

  it("accepts a project with a non-default local quantize count", async () => {
    const project = await readFixture({ quantizeColors: 64 });
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.quantizeColors).toBe(64);
  });

  it.each([
    ["unsupported material count", { directories: SIX_DIRECTORIES.slice(0, 5) }, "local_project_issue_materials"],
    ["quantize colors", { quantizeColors: 256 }, "local_project_issue_quantize"],
    ["layer height", { layerHeight: 0.12 }, "local_project_issue_layer_height"],
    ["backing thickness", { spacerThick: 1.6 }, "local_project_issue_backing"],
    ["double-sided structure", { structureMode: StructureMode.DOUBLE_SIDED }, "local_project_issue_structure"],
    ["dynamic layers", { dynamicLayerCount: true }, "local_project_issue_dynamic_layers"],
    ["non-Bambu slicer", { slicer: "OrcaSlicer" }, "local_project_issue_slicer"],
    ["unknown printer", { printer: "prusa-mk4" }, "local_project_issue_device"],
  ])("reports %s without producing a plan", async (_label, options, expectedKey) => {
    const project = await readFixture(options);
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.plan).toBeNull();
    expect(issueKeys(inspected.issues)).toContain(expectedKey);
  });

  it("accepts bridge geometry and SVG/vector settings", async () => {
    const project = await readFixture({
      imageMime: "image/svg+xml",
      outline: true,
    });
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan).not.toBeNull();
  });

  it("accepts a six-material project at eight layers with the shared catalog", async () => {
    const project = await readFixture({ directories: SIX_DIRECTORIES, layerCount: 8 });
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.colorLayers).toBe(8);
  });

  it("reports a material archive missing Stage A data", async () => {
    const project = await readFixture({ omitStageA: true });
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.plan).toBeNull();
    expect(issueKeys(inspected.issues)).toContain(
      "local_project_issue_material_archive",
    );
    expect(inspected.issues.map((item) => item.detail).join(" ")).toContain(
      "stage_A_parameters.json",
    );
  });

  it("accepts an SVG primary image for the bridge vector path", async () => {
    const project = await readFixture({ imageMime: "image/svg+xml" });
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.plan).not.toBeNull();
    expect(inspected.issues).toEqual([]);
  });

  it("reports a target/image aspect mismatch when the browser decoded it", async () => {
    const project = await readFixture();
    const inspected = await inspectLocalLumProject(project, 1);
    expect(inspected.plan).toBeNull();
    expect(issueKeys(inspected.issues)).toContain("local_project_issue_size");
  });
});

describe("importLocalLumProject", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local-project");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    useConverterStore.setState({
      ...useConverterStore.getState(),
      imageFile: null,
      imagePreviewUrl: null,
      selectedMaterialDirNames: [],
      projectMaterialArchiveFile: null,
      projectSourceKey: null,
      projectResourceSessionIds: [],
      materialLayerCount: 5,
      target_width_mm: 60,
      target_height_mm: 60,
    });
    useSettingsStore.setState({
      printerModel: "bambu-h2d",
      slicerSoftware: "BambuStudio",
      nozzleSize: "0.4",
      buildPlateId: "textured-pei-plate",
      deviceProfileId: "",
      buildPlateSelections: {},
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maps the project into the converter and keeps the embedded archive", async () => {
    useSettingsStore.setState({ custom3mfTemplateId: "stale-template" });
    const project = await readFixture();
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.plan).not.toBeNull();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const summary = await importLocalLumProject(project, inspected.plan!);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().custom3mfTemplateId).toBeNull();

    const state = useConverterStore.getState();
    expect(summary.materialCount).toBe(4);
    expect(summary.colorLayers).toBe(5);
    expect(state.imageFile?.name).toBe("art.png");
    expect(state.imagePreviewUrl).toBe("blob:local-project");
    expect(state.source_version).toBe("material");
    expect(state.color_mode).toBe(ColorMode.FOUR_COLOR_RYBW);
    expect(state.target_width_mm).toBe(48);
    expect(state.target_height_mm).toBe(60);
    expect(state.materialLayerCount).toBe(5);
    expect(state.materialLayerHeightMm).toBe(0.08);
    expect(state.quantize_colors).toBe(48);
    expect(state.spacer_thick).toBe(1.2);
    expect(state.structure_mode).toBe(StructureMode.SINGLE_SIDED);
    expect(state.selectedMaterialDirNames).toEqual(DIRECTORIES);
    expect(state.materialBackingMaterialDirName).toBe("brand/white");
    expect(state.projectMaterialArchiveFile?.name).toBe("materials.zip");
    expect(state.projectSourceKey).toBe(converterSourceKey(state));
    expect(boundProjectResources(state).materials).toBe(
      state.projectMaterialArchiveFile,
    );
    expect(useSettingsStore.getState().printerModel).toBe("bambu-lab-x2d");
    expect(useSettingsStore.getState().nozzleSize).toBe("0.4");
    expect(useSettingsStore.getState().buildPlateId).toBe("textured-pei-plate");
    expect(localConverterStatePatch(state).projectMaterialArchiveFile).toBeUndefined();
    expect(localConverterStatePatch(state).projectSourceKey).toBeUndefined();
  });

  it("uses the embedded archive bytes for the local export", async () => {
    const project = await readFixture();
    const inspected = await inspectLocalLumProject(project);
    await importLocalLumProject(project, inspected.plan!);

    const state = useConverterStore.getState();
    const plan = inspectLocalWasm(state, useSettingsStore.getState());
    expect(plan.available).toBe(true);
    expect(plan.usesEmbeddedMaterials).toBe(true);
    const { input } = await buildLocalWasmInput(state, useSettingsStore.getState());
    expect(input.materialsFilename).toBe("materials.zip");
    expect(input.materialsBytes).toEqual(project.materials!.bytes);
    expect(input.materialTypes).toEqual(["PLA", "PLA", "PLA", "PLA"]);
  });

  it("maps a non-default quantize count into the converter state", async () => {
    const project = await readFixture({ quantizeColors: 64 });
    const inspected = await inspectLocalLumProject(project);
    await importLocalLumProject(project, inspected.plan!);

    const state = useConverterStore.getState();
    expect(state.quantize_colors).toBe(64);
    expect(localConverterStatePatch(state).quantize_colors).toBeUndefined();
  });

  it("maps a non-default backing infill density into the converter state", async () => {
    const project = await readFixture({ backingInfillDensityPercent: 25 });
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.backingInfillDensityPercent).toBe(25);
    await importLocalLumProject(project, inspected.plan!);

    const state = useConverterStore.getState();
    expect(state.backing_infill_density_percent).toBe(25);

    const { input } = await buildLocalWasmInput(state, useSettingsStore.getState());
    expect(input.backingInfillDensityPercent).toBe(25);
  });

  it("preserves a disabled isolated-pixel cleanup toggle", async () => {
    const project = await readFixture({ cleanup: false });
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.cleanupEnabled).toBe(false);

    await importLocalLumProject(project, inspected.plan!);
    const state = useConverterStore.getState();
    expect(state.enable_cleanup).toBe(false);

    const { input } = await buildLocalWasmInput(state, useSettingsStore.getState());
    expect(input.enableCleanup).toBe(false);
  });

  it("preserves an enabled auto dynamic range toggle", async () => {
    const project = await readFixture({ autoDynamicRange: true });
    const inspected = await inspectLocalLumProject(project);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.autoDynamicRange).toBe(true);

    await importLocalLumProject(project, inspected.plan!);
    const state = useConverterStore.getState();
    expect(state.auto_dynamic_range).toBe(true);

    const { input } = await buildLocalWasmInput(state, useSettingsStore.getState());
    expect(input.autoDynamicRange).toBe(true);
  });

  it("does not change state when the project is unsupported", async () => {
    const before = useConverterStore.getState();
    const file = new File(
      [await projectBytes({ quantizeColors: 256 })],
      "unsupported.lum",
      { type: "application/zip" },
    );
    await expect(importLocalLumProjectFile(file)).rejects.toBeInstanceOf(
      LumProjectImportError,
    );
    const after = useConverterStore.getState();
    expect(after.imageFile).toBe(before.imageFile);
    expect(after.selectedMaterialDirNames).toBe(before.selectedMaterialDirNames);
    expect(after.projectMaterialArchiveFile).toBe(before.projectMaterialArchiveFile);
    expect(after.target_width_mm).toBe(before.target_width_mm);
  });

  it("rejects a bad ZIP without changing state", async () => {
    const before = useConverterStore.getState();
    const file = new File([new Uint8Array([0, 1, 2])], "broken.lum");
    await expect(importLocalLumProjectFile(file)).rejects.toBeInstanceOf(
      LumProjectImportError,
    );
    expect(useConverterStore.getState().imageFile).toBe(before.imageFile);
  });
});
