/*
 * Map a parsed `.lum` project into the browser-local converter state.
 *
 * Parsing and mapping happen entirely in the page. The importer validates the
 * local supported subset first, so an unsupported project never mutates the
 * current image, materials or settings.
 */

import { unzipSync } from "fflate";
import { ModelingMode, StructureMode } from "../api/types";
import type { ColorMode } from "../api/types";
import { selectModelSurface, uploadModelSurface } from "../api/converter";
import { PROJECT_ARCHIVE_LIMITS } from "../project/archive";
import { migrateRecipe } from "../recipe/migration";
import { restoreConverterRecipe } from "../recipe/importRecipe";
import type { ConverterRecipe } from "../recipe/types";
import {
  buildFullRecipe,
  buildRecipeAssets,
  exportConverterRecipe,
} from "../recipe/exportRecipe";
import {
  DEFAULT_STATE,
  inferDefaultMaterialBackingDirName,
  useConverterStore,
  type ConverterState,
} from "../stores/converter";
import { converterSourceKey } from "../stores/converter/project";
import type { NozzleSize } from "../stores/settingsStore";
import { rememberDerivedImageSource } from "../utils/sourceFileOrigins";
import {
  BAMBU_STUDIO_ID,
  bambuBuildPlateUid,
  bambuDeviceProfileId,
  bambuMachineProfileId,
  bambuMachineUid,
  bambuNozzleUid,
  resolveBambuMachine,
  type ResolvedLocalBambuDevice,
} from "./bambuDevices";
import {
  localColorModeForMaterialCount,
  localMaxColorLayers,
  localSupportsMaterialCount,
  localSupportsQuantizeColors,
  normalizeLocalBackingInfillDensityPercent,
  type LocalBackingOutput,
} from "./localCapabilities";
import { applyLocalBambuDevice } from "./localDeviceSettings";
import {
  LumProjectError,
  readLumProject,
  type LumProject,
} from "./lumProject";
import { loadLocalLutRuntime as loadLocalLutRuntimeFromBridge } from "./localLutBridge";
import type { LocalLutRuntime } from "./localLutTypes";
import {
  importLocal3mfTemplateSettings,
  parseLocal3mfTemplateAsset,
} from "./localTemplateStorage";
import { useSettingsStore } from "../stores/settingsStore";

const MIN_COLOR_LAYERS = 5;
const SUPPORTED_LAYER_HEIGHT_MM = 0.08;
const SUPPORTED_BACKING_MM = 1.2;
const LOCAL_RASTER_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
]);

export type LumProjectIssueKey =
  | "local_project_issue_invalid"
  | "local_project_issue_image"
  | "local_project_issue_source"
  | "local_project_issue_lut"
  | "local_project_issue_materials"
  | "local_project_issue_material_archive"
  | "local_project_issue_layers"
  | "local_project_issue_dynamic_layers"
  | "local_project_issue_layer_height"
  | "local_project_issue_quantize"
  | "local_project_issue_backing"
  | "local_project_issue_structure"
  | "local_project_issue_separate_backing"
  | "local_project_issue_unsupported"
  | "local_project_issue_device"
  | "local_project_issue_nozzle"
  | "local_project_issue_build_plate"
  | "local_project_issue_slicer"
  | "local_project_issue_size"
  | "local_project_issue_template";

export interface LumProjectIssue {
  key: LumProjectIssueKey;
  detail?: string;
}

export interface LocalLumProjectPlan {
  projectName: string;
  projectId: string;
  source: "material" | "local-lut";
  colorMode: ColorMode;
  lut: LocalLutRuntime | null;
  targetWidthMm: number;
  targetHeightMm: number;
  colorLayers: number;
  layerHeightMm: number;
  quantizeColors: number;
  cleanupEnabled: boolean;
  autoDynamicRange: boolean;
  useLutConstrained: boolean;
  hueEnabled: boolean;
  hueWeight: number;
  chromaGate: number;
  backingInfillDensityPercent: number;
  separateBacking: boolean;
  backingOutput: LocalBackingOutput;
  materialDirectories: string[];
  backingMaterialDirectoryName: string | null;
  template: {
    metadata: unknown;
    settings: Record<string, unknown>;
  } | null;
  device: ResolvedLocalBambuDevice;
}

export interface LocalLumProjectSummary {
  projectName: string;
  projectId: string;
  source: "material" | "local-lut";
  lutName: string | null;
  materialCount: number;
  colorLayers: number;
  targetWidthMm: number;
  targetHeightMm: number;
  printerModel: string;
  printerLabel: string;
  nozzleSize: string;
  buildPlateId: string;
}

export class LumProjectImportError extends Error {
  readonly issues: LumProjectIssue[];

  constructor(issues: LumProjectIssue[]) {
    super(
      issues
        .map((issue) => `${issue.key}${issue.detail ? `: ${issue.detail}` : ""}`)
        .join("; "),
    );
    this.name = "LumProjectImportError";
    this.issues = issues;
  }
}

function issue(key: LumProjectIssueKey, detail?: string): LumProjectIssue {
  return detail === undefined ? { key } : { key, detail };
}

function isSafeMaterialDirectory(directory: string): boolean {
  if (
    directory.includes("\\") ||
    directory.includes("\0") ||
    directory.startsWith("/") ||
    directory.endsWith("/")
  ) {
    return false;
  }
  const parts = directory.split("/");
  return parts.length > 0 && parts.every((part) => part && part !== "." && part !== "..");
}

function materialArchivePaths(directory: string): string[] {
  return [
    `materials/${directory}/material.json`,
    `materials/${directory}/stage_A_parameters.json`,
    `${directory}/material.json`,
    `${directory}/stage_A_parameters.json`,
  ];
}

/**
 * Read only the requested material files, while still bounding every entry in
 * the nested archive. A selected directory must contain both a material and
 * its Stage A parameters, which is what the Pyodide catalog builder reads.
 */
function readMaterialArchive(
  bytes: Uint8Array,
  directories: string[],
): Map<string, Uint8Array> {
  const wanted = new Set(directories.flatMap(materialArchivePaths));
  const seen = new Set<string>();
  let totalBytes = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (file.name.endsWith("/")) return false;
        if (file.name.includes("\\")) {
          throw new LumProjectError("Material archive has an unsafe member path");
        }
        const normalized = file.name;
        if (
          normalized.includes("\0") ||
          normalized.startsWith("/") ||
          normalized.split("/").some((part) => !part || part === "." || part === "..")
        ) {
          throw new LumProjectError("Material archive has an unsafe member path");
        }
        if (seen.has(normalized)) {
          throw new LumProjectError("Material archive has duplicate members");
        }
        seen.add(normalized);
        if (seen.size > PROJECT_ARCHIVE_LIMITS.maxEntries) {
          throw new LumProjectError("Material archive has too many entries");
        }
        if (file.originalSize > PROJECT_ARCHIVE_LIMITS.maxMemberBytes) {
          throw new LumProjectError("Material archive member exceeds size limit");
        }
        totalBytes += file.originalSize;
        if (totalBytes > PROJECT_ARCHIVE_LIMITS.maxTotalUncompressedBytes) {
          throw new LumProjectError("Material archive exceeds size limit");
        }
        return wanted.has(normalized);
      },
    });
  } catch (error) {
    if (error instanceof LumProjectError) throw error;
    throw new LumProjectError("Material archive is not a valid ZIP");
  }
  return new Map(Object.entries(entries));
}

function materialFile(
  entries: Map<string, Uint8Array>,
  directory: string,
  filename: "material.json" | "stage_A_parameters.json",
): Uint8Array | null {
  return (
    entries.get(`materials/${directory}/${filename}`) ??
    entries.get(`${directory}/${filename}`) ??
    null
  );
}

function materialFilePresent(
  entries: Map<string, Uint8Array>,
  directory: string,
  filename: "material.json" | "stage_A_parameters.json",
): boolean {
  const bytes = materialFile(entries, directory, filename);
  if (!bytes || bytes.byteLength === 0) return false;
  try {
    // Material profiles are consumed by Python's json module, which accepts
    // non-standard Infinity/NaN values. Validate UTF-8 and the object shape
    // here and leave schema validation to the catalog builder.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.trimStart().startsWith("{");
  } catch {
    return false;
  }
}

function isSupportedImage(project: LumProject): boolean {
  const mimeType = project.image.mimeType.toLowerCase();
  const filename = project.image.filename.toLowerCase();
  if (mimeType === "image/svg+xml" || filename.endsWith(".svg")) return true;
  return (
    LOCAL_RASTER_MIME_TYPES.has(mimeType) ||
    /\.(?:png|jpe?g|webp|gif|bmp)$/.test(filename)
  );
}

function normalizedSlicer(value: string): string {
  return value.replace(/\s+/g, "").toLowerCase();
}

function resolveStrictDevice(
  project: LumProject,
  issues: LumProjectIssue[],
): ResolvedLocalBambuDevice | null {
  const recipe = project.settings.device;
  const stored = project.settings.projectSettings;
  const recipeMachine = recipe.printerModel
    ? resolveBambuMachine(recipe.printerModel)
    : null;
  const storedMachine = stored.printerModel
    ? resolveBambuMachine(stored.printerModel)
    : null;
  if (recipe.printerModel && !recipeMachine) {
    issues.push(issue("local_project_issue_device", recipe.printerModel));
  }
  if (stored.printerModel && !storedMachine) {
    issues.push(issue("local_project_issue_device", stored.printerModel));
  }
  if (recipeMachine && storedMachine && recipeMachine.id !== storedMachine.id) {
    issues.push(
      issue(
        "local_project_issue_device",
        `${recipe.printerModel} / ${stored.printerModel}`,
      ),
    );
    return null;
  }
  const machine = recipeMachine ?? storedMachine;
  if (!machine) {
    issues.push(
      issue(
        "local_project_issue_device",
        recipe.printerModel ?? stored.printerModel ?? "missing printer",
      ),
    );
    return null;
  }

  const slicer = recipe.slicerSoftware ?? stored.slicerSoftware ?? BAMBU_STUDIO_ID;
  if (
    recipe.slicerSoftware &&
    stored.slicerSoftware &&
    normalizedSlicer(recipe.slicerSoftware) !== normalizedSlicer(stored.slicerSoftware)
  ) {
    issues.push(
      issue(
        "local_project_issue_slicer",
        `${recipe.slicerSoftware} / ${stored.slicerSoftware}`,
      ),
    );
  }
  if (normalizedSlicer(slicer) !== normalizedSlicer(BAMBU_STUDIO_ID)) {
    issues.push(issue("local_project_issue_slicer", slicer));
  }

  if (
    recipe.nozzleSize &&
    stored.nozzleSize &&
    recipe.nozzleSize !== stored.nozzleSize
  ) {
    issues.push(
      issue(
        "local_project_issue_nozzle",
        `${recipe.nozzleSize} / ${stored.nozzleSize}`,
      ),
    );
  }
  const nozzle = recipe.nozzleSize ?? stored.nozzleSize ?? "0.4";
  const nozzleSupported = machine.nozzleSizes.some((size) => size === nozzle);
  if (!nozzleSupported) {
    issues.push(issue("local_project_issue_nozzle", nozzle));
  }

  if (
    recipe.buildPlateId &&
    stored.buildPlateId &&
    recipe.buildPlateId !== stored.buildPlateId
  ) {
    issues.push(
      issue(
        "local_project_issue_build_plate",
        `${recipe.buildPlateId} / ${stored.buildPlateId}`,
      ),
    );
  }
  const buildPlateId =
    recipe.buildPlateId ?? stored.buildPlateId ?? machine.defaultBuildPlateId;
  if (!machine.buildPlateIds.includes(buildPlateId)) {
    issues.push(issue("local_project_issue_build_plate", buildPlateId));
  }

  if (issues.some((item) =>
    item.key === "local_project_issue_device" ||
    item.key === "local_project_issue_nozzle" ||
    item.key === "local_project_issue_build_plate"
  )) {
    return null;
  }

  const resolvedNozzle = nozzle as NozzleSize;
  return {
    machine,
    printerModel: machine.id,
    machineProfileId: bambuMachineProfileId(machine),
    deviceProfileId: bambuDeviceProfileId(machine, resolvedNozzle),
    nozzleSize: resolvedNozzle,
    buildPlateId,
    machineUid: bambuMachineUid(machine),
    nozzleUid: bambuNozzleUid(resolvedNozzle),
    buildPlateUid: bambuBuildPlateUid(buildPlateId),
    nozzleFellBack: false,
    buildPlateFellBack: false,
  };
}

export async function inspectLocalLumProject(
  project: LumProject,
  imageAspectRatio?: number | null,
): Promise<{
  plan: LocalLumProjectPlan | null;
  issues: LumProjectIssue[];
}> {
  const issues: LumProjectIssue[] = [];
  const settings = project.settings;

  if (!isSupportedImage(project)) {
    issues.push(issue("local_project_issue_image", project.image.filename));
  }

  const isLutSource = settings.sourceVersion === "legacy";
  if (!isLutSource && settings.sourceVersion !== "material") {
    issues.push(
      issue(
        "local_project_issue_source",
        settings.sourceVersion ?? "missing source_version",
      ),
    );
  }

  let lut: LocalLutRuntime | null = null;
  if (isLutSource) {
    if (!project.lut) {
      issues.push(issue("local_project_issue_lut", "missing LUT asset"));
    } else {
      try {
        lut = await loadLocalLutRuntimeFromBridge(
          project.lut.filename,
          project.lut.bytes,
          {
            expectedColorMode: settings.colorMode ?? undefined,
          },
        );
      } catch (error) {
        issues.push(
          issue(
            "local_project_issue_lut",
            error instanceof Error ? error.message : String(error),
          ),
        );
      }
    }
  }

  const directories = isLutSource
    ? []
    : [...new Set(settings.selectedMaterialDirectories)];
  if (!isLutSource && directories.length !== settings.selectedMaterialDirectories.length) {
    issues.push(issue("local_project_issue_materials", "duplicate directories"));
  }
  if (!isLutSource && !directories.every(isSafeMaterialDirectory)) {
    issues.push(issue("local_project_issue_materials", "unsafe directory name"));
  }
  const materialCount = directories.length;
  const materialCountSupported =
    !isLutSource && localSupportsMaterialCount(materialCount);
  if (!isLutSource && !materialCountSupported) {
    issues.push(issue("local_project_issue_materials", String(materialCount)));
  }

  if (!isLutSource && settings.dynamicLayerCount) {
    issues.push(issue("local_project_issue_dynamic_layers"));
  }
  const colorLayers = isLutSource
    ? lut?.layerCount ?? null
    : settings.layerCount;
  const maxColorLayers = materialCountSupported
    ? localMaxColorLayers(materialCount)
    : null;
  if (
    !isLutSource &&
    (!Number.isInteger(colorLayers) ||
      colorLayers === null ||
      colorLayers < MIN_COLOR_LAYERS ||
      (maxColorLayers !== null && colorLayers > maxColorLayers))
  ) {
    issues.push(
      issue(
        "local_project_issue_layers",
        `${materialCount} materials / ${colorLayers ?? "missing"} layers`,
      ),
    );
  }
  if (
    settings.layerHeightMm === null ||
    Math.abs(settings.layerHeightMm - SUPPORTED_LAYER_HEIGHT_MM) > 1e-6
  ) {
    issues.push(
      issue(
        "local_project_issue_layer_height",
        settings.layerHeightMm === null
          ? "missing layer height"
          : String(settings.layerHeightMm),
      ),
    );
  }
  if (
    settings.quantizeColors === null ||
    !localSupportsQuantizeColors(settings.quantizeColors)
  ) {
    issues.push(
      issue(
        "local_project_issue_quantize",
        settings.quantizeColors === null
          ? "missing quantize_colors"
          : String(settings.quantizeColors),
      ),
    );
  }
  if (
    settings.spacerThick === null ||
    Math.abs(settings.spacerThick - SUPPORTED_BACKING_MM) > 1e-6
  ) {
    issues.push(
      issue(
        "local_project_issue_backing",
        settings.spacerThick === null
          ? "missing spacer_thick"
          : String(settings.spacerThick),
      ),
    );
  }
  if (settings.structureMode !== StructureMode.SINGLE_SIDED) {
    issues.push(
      issue(
        "local_project_issue_structure",
        settings.structureMode ?? "missing structure_mode",
      ),
    );
  }
  const separateBacking = settings.separateBacking === true;
  const requestedBackingOutput = settings.backingOutput ?? "same_project";
  if (
    requestedBackingOutput !== "same_project" &&
    requestedBackingOutput !== "separate_project"
  ) {
    issues.push(
      issue("local_project_issue_separate_backing", requestedBackingOutput),
    );
  }
  const backingOutput: LocalBackingOutput =
    separateBacking && requestedBackingOutput === "separate_project"
      ? "separate_project"
      : "same_project";

  let backingMaterialDirectoryName = isLutSource
    ? null
    : settings.backingMaterialDirectoryName;
  if (
    !isLutSource &&
    backingMaterialDirectoryName &&
    !directories.includes(backingMaterialDirectoryName)
  ) {
    issues.push(
      issue("local_project_issue_backing", `backing: ${backingMaterialDirectoryName}`),
    );
  } else if (
    !isLutSource &&
    !backingMaterialDirectoryName &&
    directories.length > 0
  ) {
    backingMaterialDirectoryName = inferDefaultMaterialBackingDirName(directories);
  }

  let template: LocalLumProjectPlan["template"] = null;
  if (settings.hasCustomTemplateAsset) {
    if (!project.template) {
      issues.push(issue("local_project_issue_template", "missing template asset"));
    } else {
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(project.template.bytes);
        template = parseLocal3mfTemplateAsset(JSON.parse(text));
      } catch (error) {
        issues.push(
          issue(
            "local_project_issue_template",
            error instanceof Error ? error.message : String(error),
          ),
        );
      }
    }
  } else if (settings.custom3mfTemplateId) {
    issues.push(
      issue("local_project_issue_template", "template id without an embedded asset"),
    );
  }

  const unsupported: string[] = [];
  if (settings.batchFileCount > 0) unsupported.push("batch files");
  if (settings.batchMode) unsupported.push("batch mode");
  if (settings.hasEditorAsset) unsupported.push("manual editor state");
  if (settings.hasWorkingEdits) unsupported.push("colour edits or recipe overrides");
  if (settings.hasWorkshopSource) unsupported.push("workshop source");
  if (settings.hasNativeBrand) unsupported.push("native LUT brand");
  if (settings.modelEnabled) unsupported.push("model height");
  if (settings.batchFileCount > 0) unsupported.push("batch files");
  if (settings.batchMode) unsupported.push("batch mode");
  if (settings.hasEditorAsset) unsupported.push("manual editor state");
  if (settings.hasWorkingEdits) unsupported.push("colour edits or recipe overrides");
  if (unsupported.length > 0) {
    issues.push(issue("local_project_issue_unsupported", unsupported.join(", ")));
  }

  if (settings.modelSurfaceEnabled) {
    if (!project.model) {
      issues.push(issue("local_project_issue_invalid", "missing model surface asset"));
    }
    if (project.modelSurface.faceIndex === null) {
      issues.push(issue("local_project_issue_invalid", "missing model surface face"));
    }
  }
  if (
    settings.reliefEnabled &&
    project.recipe.relief.auto_height_mode === "use-heightmap" &&
    !project.heightmap
  ) {
    issues.push(issue("local_project_issue_invalid", "missing relief heightmap"));
  }

  if (
    settings.targetWidthMm === null ||
    settings.targetHeightMm === null ||
    settings.targetWidthMm < 10 ||
    settings.targetHeightMm < 10
  ) {
    issues.push(
      issue(
        "local_project_issue_size",
        settings.targetWidthMm === null || settings.targetHeightMm === null
          ? "missing target dimensions"
          : `${settings.targetWidthMm} × ${settings.targetHeightMm} mm`,
      ),
    );
  } else if (
    typeof imageAspectRatio === "number" &&
    Number.isFinite(imageAspectRatio) &&
    imageAspectRatio > 0
  ) {
    const targetAspect = settings.targetWidthMm / settings.targetHeightMm;
    if (Math.abs(targetAspect - imageAspectRatio) / imageAspectRatio > 0.02) {
      issues.push(
        issue(
          "local_project_issue_size",
          `image ${imageAspectRatio.toFixed(4)} vs target ${targetAspect.toFixed(4)}`,
        ),
      );
    }
  }

  const device = resolveStrictDevice(project, issues);

  if (!isLutSource) {
    if (!project.materials) {
      issues.push(issue("local_project_issue_material_archive", "missing materials.zip"));
    } else if (materialCountSupported && directories.length > 0) {
      let entries: Map<string, Uint8Array>;
      try {
        entries = readMaterialArchive(project.materials.bytes, directories);
      } catch (error) {
        issues.push(
          issue(
            "local_project_issue_material_archive",
            error instanceof Error ? error.message : String(error),
          ),
        );
        entries = new Map();
      }
      for (const directory of directories) {
        if (
          !materialFilePresent(entries, directory, "material.json") ||
          !materialFilePresent(entries, directory, "stage_A_parameters.json")
        ) {
          issues.push(
            issue(
              "local_project_issue_material_archive",
              `${directory} (material.json + stage_A_parameters.json)`,
            ),
          );
        }
      }
    }
  }

  if (issues.length > 0 || !device) {
    return { plan: null, issues };
  }
  const colorMode = isLutSource
    ? (lut?.colorMode as ColorMode | undefined) ?? settings.colorMode ?? null
    : localColorModeForMaterialCount(materialCount);
  const backingInfillDensityPercent = normalizeLocalBackingInfillDensityPercent(
    settings.backingInfillDensityPercent ?? 100,
  );
  if (
    !colorMode ||
    colorLayers === null ||
    (!isLutSource && !backingMaterialDirectoryName) ||
    settings.quantizeColors === null ||
    settings.targetWidthMm === null ||
    settings.targetHeightMm === null
  ) {
    return {
      plan: null,
      issues: [
        ...issues,
        issue("local_project_issue_invalid", "incomplete local project plan"),
      ],
    };
  }
  return {
    plan: {
      projectName: project.name,
      projectId: project.projectId,
      source: isLutSource ? "local-lut" : "material",
      colorMode: colorMode as ColorMode,
      lut,
      targetWidthMm: settings.targetWidthMm,
      targetHeightMm: settings.targetHeightMm,
      colorLayers,
      layerHeightMm: isLutSource
        ? SUPPORTED_LAYER_HEIGHT_MM
        : settings.layerHeightMm ?? SUPPORTED_LAYER_HEIGHT_MM,
      quantizeColors: settings.quantizeColors,
      cleanupEnabled: settings.cleanupEnabled ?? true,
      autoDynamicRange: settings.autoDynamicRange ?? false,
      useLutConstrained: settings.useLutConstrained === true,
      hueEnabled: settings.hueEnable === true,
      hueWeight:
        settings.hueEnable === true &&
        settings.useLutConstrained !== true
          ? 0.5
          : 0,
      chromaGate: settings.chromaGate ?? 15,
      backingInfillDensityPercent,
      separateBacking,
      backingOutput,
      materialDirectories: directories,
      backingMaterialDirectoryName,
      template,
      device,
    },
    issues,
  };
}

function buildLocalProjectStatePatch(
  plan: LocalLumProjectPlan,
  materialsFile: File | null,
  lutFile: File | null,
): Partial<ConverterState> {
  return {
    source_version: plan.source === "local-lut" ? "legacy" : "material",
    localLutId: "",
    color_mode: plan.colorMode,
    modeling_mode: ModelingMode.HIGH_FIDELITY,
    target_width_mm: plan.targetWidthMm,
    target_height_mm: plan.targetHeightMm,
    aspectRatio: plan.targetWidthMm / plan.targetHeightMm,
    spacer_thick: SUPPORTED_BACKING_MM,
    base_spacer_thick: SUPPORTED_BACKING_MM,
    backing_infill_density_percent: plan.backingInfillDensityPercent,
    structure_mode: StructureMode.SINGLE_SIDED,
    separate_backing: plan.separateBacking,
    backingOutput: plan.backingOutput,
    quantize_colors: plan.quantizeColors,
    quantize_colors_unlocked: false,
    enable_cleanup: plan.cleanupEnabled,
    auto_dynamic_range: plan.autoDynamicRange,
    use_lut_constrained: plan.useLutConstrained,
    hue_enable: plan.hueEnabled,
    chroma_gate: plan.chromaGate,
    materialLayerCount: plan.colorLayers,
    materialLayerHeightMm: plan.layerHeightMm,
    materialDynamicLayerCountEnabled: false,
    materialMinLayerCount: plan.colorLayers,
    materialMaxLayerCount: plan.colorLayers,
    materialLayersUnlocked: false,
    selectedMaterialDirNames: plan.materialDirectories,
    materialBackingMaterialDirName: plan.backingMaterialDirectoryName,
    materialDynamicRecipes: [],
    materialLayerBenefitCurve: [],
    materialLayerBenefitScope: "all_printable_pixels",
    materialLayerBenefitPixelCount: 0,
    projectSettings: null,
    projectLutFile: lutFile,
    projectMaterialArchiveFile: materialsFile,
    projectResourceSessionIds: [],
    conversionParameterContext: "project",
    modelSurfaceEnabled: false,
    model_enable: false,
    model_only: false,
    batchMode: false,
    batchFiles: [],
    replacement_regions: [],
    recipe_overrides: [],
    free_color_set: new Set<string>(),
    colorRemapMap: {},
    lut_name: plan.lut?.name ?? "",
    lut_names: plan.lut ? [plan.lut.name] : [],
    selectedNativeBrandKey: "",
    selectedNativeDbNames: [],
  };
}

function normalizedProjectRecipe(
  project: LumProject,
  plan: LocalLumProjectPlan,
): ConverterRecipe {
  const defaults = exportConverterRecipe(
    DEFAULT_STATE,
    useSettingsStore.getState(),
  );
  const recipe = project.recipe;
  return {
    ...defaults,
    ...recipe,
    base: {
      ...defaults.base,
      ...recipe.base,
      lut: recipe.base.lut ?? {
        name: plan.lut?.name ?? "",
        color_mode: plan.colorMode,
      },
    },
    source: { ...defaults.source, ...recipe.source },
    geometry: { ...defaults.geometry, ...recipe.geometry },
    relief: { ...defaults.relief, ...recipe.relief },
    outline: { ...defaults.outline, ...recipe.outline },
    cloisonne: { ...defaults.cloisonne, ...recipe.cloisonne },
    coating: { ...defaults.coating, ...recipe.coating },
    color_ops: { ...defaults.color_ops, ...recipe.color_ops },
    large_format: { ...defaults.large_format, ...recipe.large_format },
    puzzle: { ...defaults.puzzle, ...recipe.puzzle },
    fridge_magnet: { ...defaults.fridge_magnet, ...recipe.fridge_magnet },
    device: { ...defaults.device, ...recipe.device },
  } as ConverterRecipe;
}

export async function importLocalLumProject(
  project: LumProject,
  plan: LocalLumProjectPlan,
): Promise<LocalLumProjectSummary> {
  const materials = project.materials;
  if (plan.source === "material" && !materials) {
    throw new LumProjectImportError([
      issue("local_project_issue_material_archive", "missing materials.zip"),
    ]);
  }
  if (plan.source === "local-lut" && !project.lut) {
    throw new LumProjectImportError([
      issue("local_project_issue_lut", "missing LUT asset"),
    ]);
  }
  let templateId: string | null = null;
  if (plan.template) {
    try {
      const entry = await importLocal3mfTemplateSettings(
        plan.template.settings,
        plan.template.metadata,
        `${plan.projectName} template`,
        project.template?.filename ?? "3mf-template.json",
      );
      templateId = entry.id;
    } catch (error) {
      throw new LumProjectImportError([
        issue(
          "local_project_issue_template",
          error instanceof Error ? error.message : String(error),
        ),
      ]);
    }
  }
  const imageFile = new File([project.image.bytes], project.image.filename, {
    type: project.image.mimeType,
    lastModified: Date.now(),
  });
  const heightmapFile = project.heightmap
    ? new File([project.heightmap.bytes], project.heightmap.filename, {
        type: project.heightmap.mimeType,
        lastModified: Date.now(),
      })
    : null;
  if (project.original) {
    // Keep the uncropped source for a later local export without adding a
    // second visible image to the converter session.
    rememberDerivedImageSource(
      imageFile,
      new File([project.original.bytes], project.original.filename, {
        type: project.original.mimeType,
        lastModified: Date.now(),
      }),
    );
  }
  let restoredState: Partial<ConverterState>;
  try {
    const recipe = migrateRecipe(
      await buildFullRecipe(
        normalizedProjectRecipe(project, plan),
        { width: 1, height: 1, mime_type: "image/png" },
        await buildRecipeAssets(imageFile, heightmapFile),
      ),
    );
    restoredState = restoreConverterRecipe(
      recipe,
      plan.lut
        ? [{ name: plan.lut.name, color_mode: plan.colorMode, path: "" }]
        : [],
    ).state;
  } catch (error) {
    throw new LumProjectImportError([
      issue(
        "local_project_issue_invalid",
        error instanceof Error ? error.message : String(error),
      ),
    ]);
  }

  let modelBinding: Partial<ConverterState> = {};
  if (project.modelSurface.enabled) {
    if (!project.model) {
      throw new LumProjectImportError([
        issue("local_project_issue_invalid", "missing model surface asset"),
      ]);
    }
    const modelFile = new File(
      [project.model.bytes],
      project.model.filename,
      { type: project.model.mimeType, lastModified: Date.now() },
    );
    try {
      const upload = await uploadModelSurface(modelFile);
      const faceIndex = project.modelSurface.faceIndex;
      if (faceIndex === null) {
        throw new Error("missing model surface face");
      }
      const rotation = project.modelSurface.rotation;
      const selected = await selectModelSurface(upload.model_file_id, {
        face_index: faceIndex,
        model_transform: {
          rotation_deg: {
            x: rotation.x_deg,
            y: rotation.y_deg,
            z: rotation.z_deg,
          },
        },
      });
      modelBinding = {
        modelSurfaceFile: modelFile,
        modelSurfaceModelFileId: upload.model_file_id,
        modelSurfaceSummary: upload.summary,
        modelSurfaceCandidates: upload.surface_candidates,
        modelSurfaceWarnings: upload.warnings,
        modelSurfaceSelectionId: selected.selection_id,
        modelSurfaceSelection: selected.selection,
        modelSurfaceFootprint: selected.footprint,
      };
    } catch (error) {
      throw new LumProjectImportError([
        issue(
          "local_project_issue_invalid",
          error instanceof Error ? error.message : String(error),
        ),
      ]);
    }
  }

  const materialsFile = materials
    ? new File([materials.bytes], materials.filename, {
        type: "application/zip",
        lastModified: Date.now(),
      })
    : null;
  const lutFile = project.lut
    ? new File([project.lut.bytes], project.lut.filename, {
        type: project.lut.mimeType,
        lastModified: Date.now(),
      })
    : null;

  applyLocalBambuDevice(plan.device);

  const store = useConverterStore.getState();
  const previousEnableCrop = store.enableCrop;
  // The primary asset is already cropped. Suppress the modal for this one
  // upload, then restore the user's preference for ordinary uploads.
  useConverterStore.setState({ enableCrop: false, cropModalOpen: false });
  store.setImageFile(imageFile);

  const patch = buildLocalProjectStatePatch(plan, materialsFile, lutFile);
  patch.modeling_mode =
    project.settings.modelingMode === ModelingMode.VECTOR
      ? ModelingMode.VECTOR
      : ModelingMode.HIGH_FIDELITY;
  patch.enableCrop = previousEnableCrop;
  const staged: ConverterState = {
    ...useConverterStore.getState(),
    ...restoredState,
    ...patch,
    ...modelBinding,
    imageFile,
    heightmapFile,
    modelSurfaceEnabled: project.modelSurface.enabled,
    modelSurfacePlacement: { ...project.modelSurface.placement },
    modelSurfaceModelRotation: { ...project.modelSurface.rotation },
    projectLutFile: lutFile,
    projectMaterialArchiveFile: materialsFile,
  };
  staged.projectSourceKey = converterSourceKey(staged);
  useConverterStore.getState().commitProjectRestore(staged);
  if (staged.modelSurfaceFile) {
    useConverterStore.setState({
      modelSurfacePreviewUrl: URL.createObjectURL(staged.modelSurfaceFile),
    });
  }
  useSettingsStore.getState().setCustom3mfTemplateId(templateId);

  return {
    projectName: plan.projectName,
    projectId: plan.projectId,
    source: plan.source,
    lutName: plan.lut?.name ?? null,
    materialCount: plan.source === "material" ? plan.materialDirectories.length : 4,
    colorLayers: plan.colorLayers,
    targetWidthMm: plan.targetWidthMm,
    targetHeightMm: plan.targetHeightMm,
    printerModel: plan.device.printerModel,
    printerLabel: plan.device.machine.displayName,
    nozzleSize: plan.device.nozzleSize,
    buildPlateId: plan.device.buildPlateId,
  };
}

export async function importLocalLumProjectFile(
  file: File,
): Promise<LocalLumProjectSummary> {
  if (!/\.lum$/i.test(file.name)) {
    throw new LumProjectImportError([
      issue("local_project_issue_invalid", file.name),
    ]);
  }
  let project: LumProject;
  try {
    project = await readLumProject(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    throw new LumProjectImportError([
      issue(
        "local_project_issue_invalid",
        error instanceof Error ? error.message : String(error),
      ),
    ]);
  }
  let imageAspectRatio: number | null = null;
  const isSvg =
    project.image.mimeType.toLowerCase() === "image/svg+xml" ||
    project.image.filename.toLowerCase().endsWith(".svg");
  if (!isSvg && typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(
        new Blob([project.image.bytes], { type: project.image.mimeType }),
      );
      imageAspectRatio = bitmap.width / bitmap.height;
      bitmap.close();
    } catch {
      throw new LumProjectImportError([
        issue("local_project_issue_image", project.image.filename),
      ]);
    }
  }
  const inspected = await inspectLocalLumProject(project, imageAspectRatio);
  if (!inspected.plan) {
    throw new LumProjectImportError(inspected.issues);
  }
  return await importLocalLumProject(project, inspected.plan);
}
