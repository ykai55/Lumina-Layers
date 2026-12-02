import "fake-indexeddb/auto";
import { unzipSync, zipSync } from "fflate";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ColorMode, ModelingMode, StructureMode } from "../../api/types";
import type { GradientCardMaterialLibraryResponse } from "../../api/types";
import { createProjectAsset, createProjectSnapshot } from "../../project/identity";
import { serializeProject } from "../../project/archive";
import type { JsonObject, WorkflowDocument } from "../../project/types";
import { DEFAULT_STATE, useConverterStore } from "../../stores/converter";
import { captureProjectSettings, converterSourceKey } from "../../stores/converter/project";
import type { ConverterState } from "../../stores/converter/types";
import { DEFAULT_SETTINGS, useSettingsStore } from "../../stores/settingsStore";
import { buildLocalWasmInput } from "../prepareLocalExport";
import { localColorModeForMaterialCount } from "../localCapabilities";
import {
  importLocalLumProject,
  inspectLocalLumProject,
} from "../localProjectImport";
import {
  buildLocalLumProject,
  inspectLocalProjectExport,
  LumProjectExportError,
} from "../localProjectExport";
import { readLumProject } from "../lumProject";
import { setLocalLutBridgeRunnerForTests } from "../localLutBridge";
import { runLutBridgeInPython } from "./localLutPython";
import {
  clearLocal3mfTemplateLibrary,
  getLocal3mfTemplate,
  importLocal3mfTemplateSettings,
} from "../localTemplateStorage";

vi.mock("../../api/extractor", () => ({
  listGradientCardMaterials: vi.fn(),
}));
vi.mock("../../api/converter", async () => ({
  ...(await vi.importActual<typeof import("../../api/converter")>(
    "../../api/converter",
  )),
  uploadModelSurface: vi.fn(),
  selectModelSurface: vi.fn(),
}));

import { listGradientCardMaterials } from "../../api/extractor";
import { selectModelSurface, uploadModelSurface } from "../../api/converter";

const DIRECTORIES = [
  "brand/dark",
  "brand/yellow",
  "brand/red",
  "brand/white",
  "brand/blue",
  "brand/green",
  "brand/black",
  "brand/cyan",
];
const TARGET_WIDTH_MM = 48;
const TARGET_HEIGHT_MM = 60;

const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMwCq34DwADuwH/hxaC9AAAAABJRU5ErkJggg==",
  ),
  (character) => character.charCodeAt(0),
);
const ORIGINAL_BYTES = new Uint8Array([...PNG_BYTES, 0]);

function materialArchive(directories: string[]): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  const encoder = new TextEncoder();
  for (const directory of directories) {
    entries[`materials/${directory}/material.json`] = encoder.encode(
      JSON.stringify({ material_type: "PLA", directory }),
    );
    entries[`materials/${directory}/stage_A_parameters.json`] = encoder.encode(
      JSON.stringify({ directory, params: {} }),
    );
  }
  entries["lumina_material_export.json"] = encoder.encode("{}");
  return zipSync(entries);
}

function converterPayload(
  directories: string[],
  layers = 5,
  quantizeColors = 48,
  backingInfillDensityPercent = 100,
  autoDynamicRange = false,
  separateBacking = false,
  backingOutput = "same_project",
): JsonObject {
  return {
    files: {
      primary: "converter.image",
      original: "converter.original",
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
        target_width_mm: TARGET_WIDTH_MM,
        target_height_mm: TARGET_HEIGHT_MM,
        quantize_colors: quantizeColors,
        enable_cleanup: false,
        auto_dynamic_range: autoDynamicRange,
      },
      source: {
        source_version: "material",
        selected_material_dir_names: directories,
        color_layers: layers,
        material_layer_count: layers,
        material_min_layer_count: layers,
        material_max_layer_count: layers,
        material_dynamic_layer_count_enabled: false,
        material_layer_height_mm: 0.08,
        material_backing_material_dir_name: directories[3] ?? directories[0],
        model_enable: false,
        model_only: false,
      },
      device: {
        printer_id: "bambu-lab-x2d",
        slicer: "BambuStudio",
        nozzle_size: "0.4",
        build_plate_id: "textured-pei-plate",
        device_profile_id: "BambuStudio:bbl:bambu-lab-x2d:0.4",
      },
      geometry: {
        spacer_thick: 1.2,
        backing_infill_density_percent: backingInfillDensityPercent,
        structure_mode: StructureMode.SINGLE_SIDED,
        separate_backing: separateBacking,
        backing_output: backingOutput,
        add_loop: false,
      },
      relief: { enable_relief: false },
      outline: { enable_outline: false },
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
      printerModel: "bambu-lab-x2d",
      slicerSoftware: "BambuStudio",
      nozzleSize: "0.4",
      buildPlateId: "textured-pei-plate",
      deviceProfileId: "BambuStudio:bbl:bambu-lab-x2d:0.4",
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

async function embeddedProjectBytes(
  directories = DIRECTORIES.slice(0, 4),
  layers = 5,
  quantizeColors = 48,
  backingInfillDensityPercent = 100,
  autoDynamicRange = false,
  separateBacking = false,
  backingOutput = "same_project",
): Promise<Uint8Array> {
  const image = await createProjectAsset(
    "converter.image",
    PNG_BYTES,
    "image/png",
    "art.png",
  );
  const original = await createProjectAsset(
    "converter.original",
    ORIGINAL_BYTES,
    "image/png",
    "art-original.png",
  );
  const materials = await createProjectAsset(
    "converter.materials",
    materialArchive(directories),
    "application/zip",
    "materials.zip",
    "resource",
  );
  const document: WorkflowDocument = {
    documentId: "converter.main",
    kind: "converter",
    schemaVersion: 2,
    payload: converterPayload(
      directories,
      layers,
      quantizeColors,
      backingInfillDensityPercent,
      autoDynamicRange,
      separateBacking,
      backingOutput,
    ),
    inputRevisionIds: [],
    resourceRefs: ["converter.image", "converter.original", "converter.materials"],
    requiredCapabilities: ["converter.recipe-v5"],
  };
  const snapshot = createProjectSnapshot({
    name: "Embedded local project",
    workflowKinds: ["converter"],
    documents: [document],
    assets: [image, original, materials],
  });
  return serializeProject(snapshot);
}

function tinyLutBytes(): Uint8Array {
  const path = resolve(
    process.cwd(),
    "src/wasmLocal/__tests__/fixtures/tiny_4c.npz",
  );
  return new Uint8Array(readFileSync(path));
}

function frozenLutBytes(relative: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(process.cwd(), "..", relative)));
}

async function embeddedLutProjectBytes(
  lutBytes = tinyLutBytes(),
  lutName = "tiny_4c",
  colorMode = "4-Color (RYBW)",
  lutFileName = "tiny_4c.npz",
  matching: {
    hueEnable?: boolean;
    useLutConstrained?: boolean;
    chromaGate?: number;
  } = {},
): Promise<Uint8Array> {
  const image = await createProjectAsset(
    "converter.image",
    PNG_BYTES,
    "image/png",
    "art.png",
  );
  const lut = await createProjectAsset(
    "converter.lut",
    lutBytes,
    "application/octet-stream",
    lutFileName,
    "resource",
  );
  const payload = converterPayload([]);
  const recipe = payload.recipe as Record<string, unknown>;
  recipe.base = {
    ...(recipe.base as Record<string, unknown>),
    color_mode: colorMode,
    lut: { name: lutName, color_mode: colorMode },
    hue_enable: matching.hueEnable ?? false,
    use_lut_constrained: matching.useLutConstrained ?? false,
    chroma_gate: matching.chromaGate ?? 15,
  };
  recipe.source = {
    source_version: "legacy",
    selected_legacy_lut_names: [lutName],
    selected_material_dir_names: [],
    color_layers: 5,
    layer_height_mm: 0.08,
    model_enable: false,
    model_only: false,
  };
  (payload.files as Record<string, unknown>).lut = "converter.lut";
  (payload.files as Record<string, unknown>).materials = null;
  (payload.files as Record<string, unknown>).original = null;
  const document: WorkflowDocument = {
    documentId: "converter.main",
    kind: "converter",
    schemaVersion: 2,
    payload,
    inputRevisionIds: [],
    resourceRefs: ["converter.image", "converter.lut"],
    requiredCapabilities: ["converter.recipe-v5"],
  };
  const snapshot = createProjectSnapshot({
    name: "Embedded LUT project",
    workflowKinds: ["converter"],
    documents: [document],
    assets: [image, lut],
  });
  return serializeProject(snapshot);
}

function localState(
  directories: string[],
  options: {
    embeddedArchive?: Uint8Array;
    layers?: number;
    quantizeColors?: number;
    backingInfillDensityPercent?: number;
  } = {},
): ConverterState {
  const layers = options.layers ?? 5;
  const state = {
    ...useConverterStore.getState(),
    imageFile: new File([PNG_BYTES], "art.png", { type: "image/png" }),
    imagePreviewUrl: null,
    source_version: "material",
    localLutId: "",
    color_mode: localColorModeForMaterialCount(directories.length) ?? ColorMode.FOUR_COLOR_RYBW,
    modeling_mode: ModelingMode.HIGH_FIDELITY,
    selectedMaterialDirNames: directories,
    target_width_mm: TARGET_WIDTH_MM,
    target_height_mm: TARGET_HEIGHT_MM,
    aspectRatio: TARGET_WIDTH_MM / TARGET_HEIGHT_MM,
    spacer_thick: 1.2,
    base_spacer_thick: 1.2,
    backing_infill_density_percent: options.backingInfillDensityPercent ?? 100,
    structure_mode: StructureMode.SINGLE_SIDED,
    separate_backing: false,
    backingOutput: "same_project",
    quantize_colors: options.quantizeColors ?? 48,
    materialLayerCount: layers,
    materialLayerHeightMm: 0.08,
    materialDynamicLayerCountEnabled: false,
    materialMinLayerCount: layers,
    materialMaxLayerCount: layers,
    materialBackingMaterialDirName: directories[3] ?? directories[0],
    projectSettings: null,
    projectLutFile: null,
    projectMaterialArchiveFile: options.embeddedArchive
      ? new File([options.embeddedArchive], "materials.zip", { type: "application/zip" })
      : null,
    projectSourceKey: null,
    projectResourceSessionIds: [],
    modelSurfaceEnabled: false,
    enable_relief: false,
    model_enable: false,
    model_only: false,
    enable_outline: false,
    enable_cloisonne: false,
    enable_coating: false,
    add_loop: false,
    enable_fridge_magnet: false,
    fridge_magnets: [],
    puzzleEnabled: false,
    largeFormatEnabled: false,
    batchMode: false,
    batchFiles: [],
    replacement_regions: [],
    recipe_overrides: [],
    free_color_set: new Set<string>(),
    colorRemapMap: {},
  } as ConverterState;
  state.projectSourceKey = options.embeddedArchive
    ? converterSourceKey(state)
    : null;
  return state;
}

function configureStores(): void {
  useSettingsStore.setState({
    ...useSettingsStore.getState(),
    printerModel: "bambu-lab-x2d",
    slicerSoftware: "BambuStudio",
    nozzleSize: "0.4",
    buildPlateId: "textured-pei-plate",
    deviceProfileId: "BambuStudio:bbl:bambu-lab-x2d:0.4",
    buildPlateSelections: {},
    custom3mfTemplateId: null,
  });
}

function catalogResponse(directories: string[]): GradientCardMaterialLibraryResponse {
  return {
    status: "ok",
    message: "",
    materials: directories.map((directory) => ({
      directory_name: directory,
      material_type: "PLA",
      material_file_url: `/offline-materials/${encodeURIComponent(directory)}/material.json`,
      stage_a_params_url: `/offline-materials/${encodeURIComponent(directory)}/stage_A_parameters.json`,
    })),
  } as unknown as GradientCardMaterialLibraryResponse;
}

describe("buildLocalLumProject", () => {
  beforeEach(() => {
    setLocalLutBridgeRunnerForTests((fileName, bytes, requireRuntime) =>
      runLutBridgeInPython(fileName, new Uint8Array(bytes), requireRuntime),
    );
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local-project");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    // JSDOM has no canvas implementation; the writer omits the best-effort
    // thumbnail rather than failing the save.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.mocked(listGradientCardMaterials).mockReset();
    configureStores();
  });

  afterEach(() => {
    setLocalLutBridgeRunnerForTests(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reuses an imported project's embedded material archive without fetching", async () => {
    const fixtureBytes = await embeddedProjectBytes();
    const fixture = await readLumProject(fixtureBytes);
    const inspected = await inspectLocalLumProject(fixture);
    expect(inspected.plan).not.toBeNull();
    await importLocalLumProject(fixture, inspected.plan!);

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await buildLocalLumProject(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.usesEmbeddedMaterials).toBe(true);
    expect(result.materialCount).toBe(4);
    expect(result.colorLayers).toBe(5);
    expect(fixture.materials).not.toBeNull();

    const entries = unzipSync(result.bytes);
    expect(Object.keys(entries).sort()).toEqual(
      expect.arrayContaining([
        "manifest.json",
        "project.json",
        "documents/converter.main.json",
      ]),
    );
    const manifest = JSON.parse(new TextDecoder().decode(entries["manifest.json"])) as {
      format: string;
      resources: Array<{ assetId: string; role: string }>;
    };
    expect(manifest.format).toBe("lumina-project");
    expect(manifest.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ assetId: "converter.image", role: "asset" }),
        expect.objectContaining({ assetId: "converter.original", role: "asset" }),
        expect.objectContaining({ assetId: "converter.materials", role: "resource" }),
      ]),
    );

    const exported = await readLumProject(result.bytes);
    expect(exported.original?.filename).toBe("art-original.png");
    expect(exported.original?.bytes).toEqual(ORIGINAL_BYTES);
    expect(exported.settings.selectedMaterialDirectories).toEqual(DIRECTORIES.slice(0, 4));
    expect(exported.settings.layerCount).toBe(5);
    expect(exported.settings.layerHeightMm).toBe(0.08);
    expect(exported.settings.quantizeColors).toBe(48);
    expect(exported.settings.cleanupEnabled).toBe(false);
    expect(exported.settings.spacerThick).toBe(1.2);
    expect(exported.settings.backingInfillDensityPercent).toBe(100);
    expect(exported.settings.targetWidthMm).toBe(TARGET_WIDTH_MM);
    expect(exported.settings.targetHeightMm).toBe(TARGET_HEIGHT_MM);
    expect(exported.settings.device.printerModel).toBe("bambu-lab-x2d");
    expect(exported.settings.device.nozzleSize).toBe("0.4");
    expect(exported.settings.device.buildPlateId).toBe("textured-pei-plate");
    expect(exported.materials?.bytes).toEqual(fixture.materials!.bytes);
  });

  it("round-trips the supported state through a fresh local import", async () => {
    const fixtureBytes = await embeddedProjectBytes();
    const fixture = await readLumProject(fixtureBytes);
    await importLocalLumProject(fixture, (await inspectLocalLumProject(fixture)).plan!);
    const result = await buildLocalLumProject(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );

    // Clear the local state before re-importing the exported file.
    useConverterStore.setState({
      ...useConverterStore.getState(),
      imageFile: null,
      imagePreviewUrl: null,
      selectedMaterialDirNames: [],
      projectMaterialArchiveFile: null,
      projectSourceKey: null,
      projectResourceSessionIds: [],
      target_width_mm: 60,
      target_height_mm: 60,
      materialLayerCount: 5,
    });
    configureStores();

    const exported = await readLumProject(result.bytes);
    const inspected = await inspectLocalLumProject(
      exported,
      TARGET_WIDTH_MM / TARGET_HEIGHT_MM,
    );
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan).not.toBeNull();
    expect(inspected.plan?.quantizeColors).toBe(48);
    const summary = await importLocalLumProject(exported, inspected.plan!);

    const state = useConverterStore.getState();
    expect(summary.materialCount).toBe(4);
    expect(summary.colorLayers).toBe(5);
    expect(state.imageFile?.name).toBe("art.png");
    expect(state.source_version).toBe("material");
    expect(state.color_mode).toBe(ColorMode.FOUR_COLOR_RYBW);
    expect(state.target_width_mm).toBe(TARGET_WIDTH_MM);
    expect(state.target_height_mm).toBe(TARGET_HEIGHT_MM);
    expect(state.materialLayerCount).toBe(5);
    expect(state.materialLayerHeightMm).toBe(0.08);
    expect(state.quantize_colors).toBe(48);
    expect(state.enable_cleanup).toBe(false);
    expect(state.spacer_thick).toBe(1.2);
    expect(state.structure_mode).toBe(StructureMode.SINGLE_SIDED);
    expect(state.selectedMaterialDirNames).toEqual(DIRECTORIES.slice(0, 4));
    expect(state.materialBackingMaterialDirName).toBe("brand/white");
    expect(state.projectMaterialArchiveFile?.name).toBe("materials.zip");
    expect(state.projectSourceKey).toBe(converterSourceKey(state));
    expect(useSettingsStore.getState().printerModel).toBe("bambu-lab-x2d");
    expect(useSettingsStore.getState().nozzleSize).toBe("0.4");
    expect(useSettingsStore.getState().buildPlateId).toBe("textured-pei-plate");

    const { input } = await buildLocalWasmInput(
      state,
      useSettingsStore.getState(),
    );
    expect(input.materialsFilename).toBe("materials.zip");
    expect(input.materialsBytes).toEqual(exported.materials!.bytes);
    expect(input.colorMode).toBe(ColorMode.FOUR_COLOR_RYBW);
    expect(input.colorLayers).toBe(5);
    expect(input.quantizeColors).toBe(48);
    expect(input.enableCleanup).toBe(false);
  });

  it("preserves a non-default quantize count through import, export and import", async () => {
    const fixture = await readLumProject(
      await embeddedProjectBytes(DIRECTORIES.slice(0, 4), 5, 64),
    );
    const inspected = await inspectLocalLumProject(fixture);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.quantizeColors).toBe(64);
    await importLocalLumProject(fixture, inspected.plan!);
    expect(useConverterStore.getState().quantize_colors).toBe(64);

    const result = await buildLocalLumProject(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    const exported = await readLumProject(result.bytes);
    expect(exported.settings.quantizeColors).toBe(64);

    const reimported = await inspectLocalLumProject(
      exported,
      TARGET_WIDTH_MM / TARGET_HEIGHT_MM,
    );
    expect(reimported.issues).toEqual([]);
    expect(reimported.plan?.quantizeColors).toBe(64);
    await importLocalLumProject(exported, reimported.plan!);
    expect(useConverterStore.getState().quantize_colors).toBe(64);

    const { input } = await buildLocalWasmInput(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    expect(input.quantizeColors).toBe(64);
  });

  it("preserves a non-default backing infill density through import, export and import", async () => {
    const fixture = await readLumProject(
      await embeddedProjectBytes(DIRECTORIES.slice(0, 4), 5, 48, 35),
    );
    const inspected = await inspectLocalLumProject(fixture);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.backingInfillDensityPercent).toBe(35);
    await importLocalLumProject(fixture, inspected.plan!);
    expect(useConverterStore.getState().backing_infill_density_percent).toBe(35);

    const result = await buildLocalLumProject(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    const exported = await readLumProject(result.bytes);
    expect(exported.settings.backingInfillDensityPercent).toBe(35);

    const reimported = await inspectLocalLumProject(
      exported,
      TARGET_WIDTH_MM / TARGET_HEIGHT_MM,
    );
    expect(reimported.issues).toEqual([]);
    expect(reimported.plan?.backingInfillDensityPercent).toBe(35);
    await importLocalLumProject(exported, reimported.plan!);
    expect(useConverterStore.getState().backing_infill_density_percent).toBe(35);

    const { input } = await buildLocalWasmInput(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    expect(input.backingInfillDensityPercent).toBe(35);
  });

  it("preserves auto dynamic range through import, export and import", async () => {
    const fixture = await readLumProject(
      await embeddedProjectBytes(DIRECTORIES.slice(0, 4), 5, 48, 100, true),
    );
    const inspected = await inspectLocalLumProject(fixture);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.autoDynamicRange).toBe(true);
    await importLocalLumProject(fixture, inspected.plan!);
    expect(useConverterStore.getState().auto_dynamic_range).toBe(true);

    const result = await buildLocalLumProject(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    const exported = await readLumProject(result.bytes);
    expect(exported.settings.autoDynamicRange).toBe(true);

    const reimported = await inspectLocalLumProject(
      exported,
      TARGET_WIDTH_MM / TARGET_HEIGHT_MM,
    );
    expect(reimported.issues).toEqual([]);
    expect(reimported.plan?.autoDynamicRange).toBe(true);
    await importLocalLumProject(exported, reimported.plan!);
    expect(useConverterStore.getState().auto_dynamic_range).toBe(true);

    const { input } = await buildLocalWasmInput(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    expect(input.autoDynamicRange).toBe(true);
  });

  it("preserves separate backing and backing output through import, export and import", async () => {
    const fixture = await readLumProject(
      await embeddedProjectBytes(DIRECTORIES.slice(0, 4), 5, 48, 100, false, true, "separate_project"),
    );
    const inspected = await inspectLocalLumProject(fixture);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.separateBacking).toBe(true);
    expect(inspected.plan?.backingOutput).toBe("separate_project");
    await importLocalLumProject(fixture, inspected.plan!);
    expect(useConverterStore.getState().separate_backing).toBe(true);
    expect(useConverterStore.getState().backingOutput).toBe("separate_project");

    const result = await buildLocalLumProject(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    const exported = await readLumProject(result.bytes);
    expect(exported.settings.separateBacking).toBe(true);
    expect(exported.settings.backingOutput).toBe("separate_project");

    const reimported = await inspectLocalLumProject(
      exported,
      TARGET_WIDTH_MM / TARGET_HEIGHT_MM,
    );
    expect(reimported.issues).toEqual([]);
    expect(reimported.plan?.separateBacking).toBe(true);
    expect(reimported.plan?.backingOutput).toBe("separate_project");
    await importLocalLumProject(exported, reimported.plan!);
    expect(useConverterStore.getState().separate_backing).toBe(true);
    expect(useConverterStore.getState().backingOutput).toBe("separate_project");

    const { input } = await buildLocalWasmInput(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    expect(input.separateBacking).toBe(true);
    expect(input.backingOutput).toBe("separate_project");
  });

  it.each([
    [4, ColorMode.FOUR_COLOR_RYBW],    [6, ColorMode.SIX_COLOR],
    [8, ColorMode.EIGHT_COLOR],
  ])(
    "builds a %i-material project from the offline catalog when no archive is embedded",
    async (count, expectedMode) => {
      const directories = DIRECTORIES.slice(0, count);
      vi.mocked(listGradientCardMaterials).mockResolvedValue(
        catalogResponse(directories),
      );
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
        async (input) => {
          const url = String(input);
          return new Response(JSON.stringify({ url }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      );

      const state = localState(directories);
      const inspected = inspectLocalProjectExport(
        state,
        useSettingsStore.getState(),
      );
      expect(inspected.issues).toEqual([]);
      expect(inspected.plan?.usesEmbeddedMaterials).toBe(false);

      const result = await buildLocalLumProject(
        state,
        useSettingsStore.getState(),
      );
      expect(result.usesEmbeddedMaterials).toBe(false);
      expect(result.materialCount).toBe(count);
      const requested = fetchSpy.mock.calls.map(([input]) => String(input));
      expect(requested).toHaveLength(count * 2);
      expect(requested.every((url) => url.startsWith("/offline-materials/"))).toBe(
        true,
      );
      expect(requested.some((url) => url.includes("/api/"))).toBe(false);

      const exported = await readLumProject(result.bytes);
      const local = await inspectLocalLumProject(
        exported,
        TARGET_WIDTH_MM / TARGET_HEIGHT_MM,
      );
      expect(local.issues).toEqual([]);
      expect(local.plan?.colorMode).toBe(expectedMode);
      expect(local.plan?.materialDirectories).toEqual(directories);
      expect(local.plan?.colorLayers).toBe(5);
      expect(local.plan?.targetWidthMm).toBe(TARGET_WIDTH_MM);
      expect(local.plan?.targetHeightMm).toBe(TARGET_HEIGHT_MM);
      expect(local.plan?.device.printerModel).toBe("bambu-lab-x2d");
      expect(local.plan?.device.buildPlateId).toBe("textured-pei-plate");

      const materialEntries = unzipSync(exported.materials!.bytes);
      for (const directory of directories) {
        expect(materialEntries[`materials/${directory}/material.json`]).toBeDefined();
        expect(
          materialEntries[`materials/${directory}/stage_A_parameters.json`],
        ).toBeDefined();
      }
    },
  );

  it("round-trips a five-color extended LUT project with six color layers", async () => {
    const bytes = new Uint8Array(
      readFileSync(
        resolve(
          process.cwd(),
          "../tests/fixtures/lut_regression/Aliz/PETG/5色/Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy",
        ),
      ),
    );
    const lutFile = new File(
      [bytes],
      "Aliz&PETG&5color&红-黄-蓝-白-黑-20260304.npy",
      { type: "application/octet-stream" },
    );
    const state = {
      ...localState([]),
      source_version: "legacy" as const,
      localLutId: "",
      color_mode: ColorMode.FIVE_COLOR_EXT,
      lut_name: "5color",
      lut_names: ["5color"],
      projectLutFile: lutFile,
    };
    state.projectSourceKey = converterSourceKey(state);

    const inspected = inspectLocalProjectExport(
      state,
      useSettingsStore.getState(),
    );
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.source).toBe("local-lut");
    expect(inspected.plan?.colorLayers).toBe(6);

    const result = await buildLocalLumProject(
      state,
      useSettingsStore.getState(),
    );
    expect(result.source).toBe("local-lut");
    expect(result.colorLayers).toBe(6);

    const exported = await readLumProject(result.bytes);
    const reimported = await inspectLocalLumProject(
      exported,
      TARGET_WIDTH_MM / TARGET_HEIGHT_MM,
    );
    expect(reimported.issues).toEqual([]);
    expect(reimported.plan?.colorMode).toBe(ColorMode.FIVE_COLOR_EXT);
    expect(reimported.plan?.colorLayers).toBe(6);

    await importLocalLumProject(exported, reimported.plan!);
    expect(useConverterStore.getState().color_mode).toBe(
      ColorMode.FIVE_COLOR_EXT,
    );
    expect(useConverterStore.getState().materialLayerCount).toBe(6);

    const { input } = await buildLocalWasmInput(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    expect(input.colorLayers).toBe(6);
    expect(input.localLut?.layerCount).toBe(6);
    expect(input.localLut?.slotNames).toEqual([
      "White",
      "Red",
      "Yellow",
      "Blue",
      "Black",
    ]);
  });

  it("round-trips outline, keychain, relief and model-surface assets through a local project", async () => {
    const directories = DIRECTORIES.slice(0, 4);
    const heightmapFile = new File([PNG_BYTES], "heightmap.png", {
      type: "image/png",
    });
    const heightmapBytes = new Uint8Array(await heightmapFile.arrayBuffer());
    const modelFile = new File(["solid surface"], "surface.stl", {
      type: "model/stl",
    });
    const state = {
      ...localState(directories, {
        embeddedArchive: materialArchive(directories),
      }),
      enable_outline: true,
      outline_width: 2.5,
      add_loop: true,
      loop_width: 8,
      loop_length: 5,
      enable_relief: true,
      autoHeightMode: "use-heightmap" as const,
      heightmap_max_height: 4,
      heightmapFile,
      color_height_map: { "c12e1f": 2.4, f4ee2a: 1.2 },
      modelSurfaceEnabled: true,
      modelSurfaceFile: modelFile,
      modelSurfaceSelection: { face_index: 7 },
      modelSurfacePlacement: {
        ...DEFAULT_STATE.modelSurfacePlacement,
        scale: 1.5,
      },
      modelSurfaceModelRotation: { x_deg: 10, y_deg: 20, z_deg: 30 },
    } as ConverterState;
    useConverterStore.setState(state);
    vi.mocked(uploadModelSurface).mockResolvedValue({
      status: "ok",
      model_file_id: "restored-model",
      summary: {},
      surface_candidates: [],
      warnings: [],
    } as never);
    vi.mocked(selectModelSurface).mockResolvedValue({
      status: "ok",
      selection_id: "restored-face",
      selection: { face_indices: [7] },
      footprint: {},
      warnings: [],
    } as never);

    const result = await buildLocalLumProject(
      state,
      useSettingsStore.getState(),
    );
    const exported = await readLumProject(result.bytes);
    expect(exported.settings.outlineEnabled).toBe(true);
    expect(exported.settings.loopEnabled).toBe(true);
    expect(exported.settings.reliefEnabled).toBe(true);
    expect(exported.settings.modelSurfaceEnabled).toBe(true);
    expect(exported.recipe.outline.outline_width).toBe(2.5);
    expect(exported.recipe.geometry.loop_width).toBe(8);
    expect(exported.recipe.relief.auto_height_mode).toBe("use-heightmap");
    expect(exported.heightmap?.bytes).toEqual(heightmapBytes);
    expect(exported.model?.bytes).toEqual(
      new Uint8Array(await modelFile.arrayBuffer()),
    );
    expect(exported.modelSurface.faceIndex).toBe(7);

    const inspected = await inspectLocalLumProject(exported);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan).not.toBeNull();
    await importLocalLumProject(exported, inspected.plan!);

    const restored = useConverterStore.getState();
    expect(restored.enable_outline).toBe(true);
    expect(restored.outline_width).toBe(2.5);
    expect(restored.add_loop).toBe(true);
    expect(restored.enable_relief).toBe(true);
    expect(restored.autoHeightMode).toBe("use-heightmap");
    expect(restored.heightmapFile?.name).toBe("heightmap.png");
    expect(restored.color_height_map).toEqual({
      c12e1f: 2.4,
      f4ee2a: 1.2,
    });
    expect(restored.modelSurfaceEnabled).toBe(true);
    expect(restored.modelSurfaceFile?.name).toBe("surface.stl");
    expect(restored.modelSurfaceModelFileId).toBe("restored-model");
    expect(restored.modelSurfaceSelectionId).toBe("restored-face");
    expect(restored.modelSurfacePlacement.scale).toBe(1.5);
    expect(restored.modelSurfaceModelRotation).toEqual({
      x_deg: 10,
      y_deg: 20,
      z_deg: 30,
    });
    expect(uploadModelSurface).toHaveBeenCalledWith(
      expect.objectContaining({ name: "surface.stl" }),
    );
    expect(selectModelSurface).toHaveBeenCalledWith(
      "restored-model",
      expect.objectContaining({
        face_index: 7,
        model_transform: {
          rotation_deg: { x: 10, y: 20, z: 30 },
        },
      }),
    );
  });

  it("round-trips coating, cloisonné and fridge-magnet settings without bridge calls", async () => {
    const directories = DIRECTORIES.slice(0, 4);
    const state = {
      ...localState(directories, {
        embeddedArchive: materialArchive(directories),
      }),
      enable_coating: true,
      coating_height_mm: 0.1,
      enable_cloisonne: true,
      wire_width_mm: 0.6,
      enable_fridge_magnet: true,
      fridge_magnets: [
        {
          id: "magnet-1",
          shape: "round",
          preset_key: "circle-6",
          diameter_mm: 6,
          width_mm: null,
          height_mm: null,
          thickness_mm: 2,
          center_x_mm: 10,
          center_y_mm: 12,
        },
      ],
    } as ConverterState;
    useConverterStore.setState(state);

    const result = await buildLocalLumProject(
      state,
      useSettingsStore.getState(),
    );
    const exported = await readLumProject(result.bytes);
    expect(exported.settings.coatingEnabled).toBe(true);
    expect(exported.settings.cloisonneEnabled).toBe(true);
    expect(exported.settings.fridgeMagnetEnabled).toBe(true);
    expect(exported.recipe.coating.coating_height_mm).toBe(0.1);
    expect(exported.recipe.fridge_magnet?.fridge_magnets).toHaveLength(1);

    const inspected = await inspectLocalLumProject(exported);
    expect(inspected.issues).toEqual([]);
    await importLocalLumProject(exported, inspected.plan!);
    const restored = useConverterStore.getState();
    expect(restored.enable_coating).toBe(true);
    expect(restored.enable_cloisonne).toBe(true);
    expect(restored.enable_fridge_magnet).toBe(true);
    expect(restored.fridge_magnets).toHaveLength(1);
  });

  it("round-trips large-format tile settings", async () => {
    const directories = DIRECTORIES.slice(0, 4);
    const state = {
      ...localState(directories, {
        embeddedArchive: materialArchive(directories),
      }),
      largeFormatEnabled: true,
      tileWidthMm: 90,
      tileHeightMm: 120,
    } as ConverterState;
    useConverterStore.setState(state);

    const result = await buildLocalLumProject(
      state,
      useSettingsStore.getState(),
    );
    const exported = await readLumProject(result.bytes);
    expect(exported.settings.largeFormatEnabled).toBe(true);
    expect(exported.recipe.large_format).toMatchObject({
      large_format_enabled: true,
      tile_width_mm: 90,
      tile_height_mm: 120,
    });

    const inspected = await inspectLocalLumProject(exported);
    expect(inspected.issues).toEqual([]);
    await importLocalLumProject(exported, inspected.plan!);
    const restored = useConverterStore.getState();
    expect(restored.largeFormatEnabled).toBe(true);
    expect(restored.tileWidthMm).toBe(90);
    expect(restored.tileHeightMm).toBe(120);
  });

  it("round-trips a browser-local 3MF template through the .lum archive", async () => {
    await clearLocal3mfTemplateLibrary();
    const settings = {
      _lumina_template_slicer: "BambuStudio",
      printer_settings_id: "Bambu Lab X2D 0.4 nozzle",
      print_settings_id: "0.08mm High Quality",
      nozzle_diameter: ["0.4"],
      filament_settings_id: ["PLA", "PLA", "PLA", "PLA"],
      filament_colour: ["#FFFFFF", "#C12E1F", "#F4EE2A", "#0A2989"],
      outer_wall_speed: "47",
    };
    const stored = await importLocal3mfTemplateSettings(
      settings,
      null,
      "Round-trip template",
    );
    useSettingsStore.setState({ custom3mfTemplateId: stored.id });
    const directories = DIRECTORIES.slice(0, 4);
    const state = localState(directories, {
      embeddedArchive: materialArchive(directories),
    });
    useConverterStore.setState(state);

    const result = await buildLocalLumProject(state, useSettingsStore.getState());
    const exported = await readLumProject(result.bytes);
    expect(exported.template).not.toBeNull();
    expect(exported.settings.hasCustomTemplateAsset).toBe(true);
    expect(exported.settings.custom3mfTemplateId).toBeNull();

    const inspected = await inspectLocalLumProject(exported);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.template).not.toBeNull();
    useSettingsStore.setState({ custom3mfTemplateId: null });
    await importLocalLumProject(exported, inspected.plan!);
    expect(useSettingsStore.getState().custom3mfTemplateId).toBe(stored.id);
    const restored = await getLocal3mfTemplate(stored.id);
    expect(restored?.settings).toEqual(settings);
    expect(restored?.name).toBe("Round-trip template");
    await clearLocal3mfTemplateLibrary();
  });

  it("fails closed when the image is missing", async () => {
    const state = { ...localState(DIRECTORIES.slice(0, 4)), imageFile: null };
    const inspected = inspectLocalProjectExport(
      state,
      useSettingsStore.getState(),
    );
    expect(inspected.plan).toBeNull();
    expect(inspected.issues.map((item) => item.key)).toContain(
      "local_wasm_issue_image",
    );
    await expect(
      buildLocalLumProject(state, useSettingsStore.getState()),
    ).rejects.toBeInstanceOf(LumProjectExportError);
  });

  it("fails closed for a material count the local importer does not support", async () => {
    const state = localState(DIRECTORIES.slice(0, 5));
    await expect(
      buildLocalLumProject(state, useSettingsStore.getState()),
    ).rejects.toBeInstanceOf(LumProjectExportError);
  });

  it("requires Web Crypto so content-addressed paths stay verifiable", async () => {
    const state = localState(DIRECTORIES.slice(0, 4));
    vi.stubGlobal("crypto", {
      randomUUID: () => "local-test-id",
    });
    await expect(
      buildLocalLumProject(state, useSettingsStore.getState()),
    ).rejects.toMatchObject({
      issues: [{ key: "local_project_issue_export_secure_context" }],
    });
  });

  it("round-trips a four-color local LUT project without materials", async () => {
    const fixtureBytes = await embeddedLutProjectBytes();
    const fixture = await readLumProject(fixtureBytes);
    const inspected = await inspectLocalLumProject(fixture);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.source).toBe("local-lut");
    expect(inspected.plan?.lut?.name).toBe("tiny_4c");
    expect(inspected.plan?.materialDirectories).toEqual([]);
    expect(fixture.materials).toBeNull();
    expect(fixture.lut?.filename).toBe("tiny_4c.npz");

    await importLocalLumProject(fixture, inspected.plan!);
    const state = useConverterStore.getState();
    expect(state.source_version).toBe("legacy");
    expect(state.localLutId).toBe("");
    expect(state.projectLutFile?.name).toBe("tiny_4c.npz");
    expect(state.projectMaterialArchiveFile).toBeNull();

    const built = await buildLocalWasmInput(state, useSettingsStore.getState());
    expect(built.plan.available).toBe(true);
    expect(built.plan.source).toBe("local-lut");
    expect(built.input.localLut?.rowCount).toBe(4);
    expect(Array.from(built.input.localLut?.stacks.slice(0, 5) ?? [])).toEqual([0, 0, 0, 0, 0]);

    const exported = await buildLocalLumProject(
      useConverterStore.getState(),
      useSettingsStore.getState(),
    );
    expect(exported.source).toBe("local-lut");
    expect(exported.lutName).toBe("tiny_4c");
    expect(exported.materialCount).toBe(4);

    const reread = await readLumProject(exported.bytes);
    expect(reread.materials).toBeNull();
    expect(reread.lut?.filename).toBe("tiny_4c.npz");
    expect(new Uint8Array(reread.lut!.bytes)).toEqual(tinyLutBytes());
    const rereadPlan = await inspectLocalLumProject(reread);
    expect(rereadPlan.issues).toEqual([]);
    expect(rereadPlan.plan?.source).toBe("local-lut");
  });

  it("preserves precise matching and hue settings through LUT import, export and import", async () => {
    const fixture = await readLumProject(
      await embeddedLutProjectBytes(
        undefined,
        undefined,
        undefined,
        undefined,
        { hueEnable: true, useLutConstrained: false, chromaGate: 25 },
      ),
    );
    const inspected = await inspectLocalLumProject(fixture);
    expect(inspected.issues).toEqual([]);
    expect(inspected.plan?.useLutConstrained).toBe(false);
    expect(inspected.plan?.hueEnabled).toBe(true);
    expect(inspected.plan?.hueWeight).toBe(0.5);
    expect(inspected.plan?.chromaGate).toBe(25);
    await importLocalLumProject(fixture, inspected.plan!);

    let state = useConverterStore.getState();
    expect(state.use_lut_constrained).toBe(false);
    expect(state.hue_enable).toBe(true);
    expect(state.chroma_gate).toBe(25);

    const exported = await readLumProject(
      (
        await buildLocalLumProject(
          state,
          useSettingsStore.getState(),
        )
      ).bytes,
    );
    expect(exported.settings.useLutConstrained).toBe(false);
    expect(exported.settings.hueEnable).toBe(true);
    expect(exported.settings.chromaGate).toBe(25);

    const reimported = await inspectLocalLumProject(exported);
    expect(reimported.issues).toEqual([]);
    expect(reimported.plan?.hueWeight).toBe(0.5);
    await importLocalLumProject(exported, reimported.plan!);
    state = useConverterStore.getState();
    expect(state.hue_enable).toBe(true);
    expect(state.chroma_gate).toBe(25);

    const { input } = await buildLocalWasmInput(
      state,
      useSettingsStore.getState(),
    );
    expect(input.useLutConstrained).toBe(false);
    expect(input.hueWeight).toBe(0.5);
    expect(input.chromaGate).toBe(25);
  });

  it.each([
    [
      "six-color",
      "tests/fixtures/frozen_assets/luts/6c/Aliz&PLA&CMYW&品红-青-黄-绿-白-黑&20260223.npy",
      "six-color-lut",
      ColorMode.SIX_COLOR,
      6,
      1296,
      [0, 3, 3, 0, 5],
    ],
    [
      "eight-color",
      "tests/fixtures/frozen_assets/luts/8c/Aliz&PLA&8色红-黄-蓝-品红-青-白-绿-黑&20260213.npy",
      "eight-color-lut",
      ColorMode.EIGHT_COLOR,
      8,
      2738,
      [5, 1, 3, 3, 4],
    ],
  ])(
    "round-trips a %s local LUT project without materials",
    async (_label, relative, lutName, mode, materialCount, rowCount, lastStack) => {
      const lutBytes = frozenLutBytes(relative);
      const fixtureBytes = await embeddedLutProjectBytes(
        lutBytes,
        lutName,
        mode,
        `${lutName}.npy`,
      );
      const fixture = await readLumProject(fixtureBytes);
      const inspected = await inspectLocalLumProject(fixture);
      expect(inspected.issues).toEqual([]);
      expect(inspected.plan?.source).toBe("local-lut");
      expect(inspected.plan?.lut?.name).toBe(lutName);
      expect(inspected.plan?.lut?.rowCount).toBe(rowCount);
      expect(fixture.materials).toBeNull();
      expect(fixture.lut?.filename).toBe(`${lutName}.npy`);

      await importLocalLumProject(fixture, inspected.plan!);
      const state = useConverterStore.getState();
      expect(state.source_version).toBe("legacy");
      expect(state.projectLutFile?.name).toBe(`${lutName}.npy`);

      const built = await buildLocalWasmInput(state, useSettingsStore.getState());
      expect(built.plan.available).toBe(true);
      expect(built.plan.source).toBe("local-lut");
      expect(built.plan.materialCount).toBe(materialCount);
      expect(built.input.localLut?.rowCount).toBe(rowCount);
      expect(Array.from(built.input.localLut?.stacks.slice(-5) ?? [])).toEqual(lastStack);

      const exported = await buildLocalLumProject(
        useConverterStore.getState(),
        useSettingsStore.getState(),
      );
      expect(exported.source).toBe("local-lut");
      expect(exported.lutName).toBe(lutName);
      expect(exported.materialCount).toBe(materialCount);

      const reread = await readLumProject(exported.bytes);
      expect(reread.materials).toBeNull();
      expect(reread.lut?.filename).toBe(`${lutName}.npy`);
      expect(new Uint8Array(reread.lut!.bytes)).toEqual(lutBytes);
      const rereadPlan = await inspectLocalLumProject(reread);
      expect(rereadPlan.issues).toEqual([]);
      expect(rereadPlan.plan?.source).toBe("local-lut");
    },
  );
});
