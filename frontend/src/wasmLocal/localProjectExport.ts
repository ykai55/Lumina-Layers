/*
 * Browser-side `.lum` project writer for the local-only page.
 *
 * The container is the tracked `lumina-project` ZIP format. Building the
 * converter document through the same recipe exporter as hybrid saves keeps
 * the local file readable by both the local importer and the project workspace.
 */

import { StructureMode } from "../api/types";
import { serializeProject } from "../project/archive";
import { createProjectAsset, createProjectSnapshot } from "../project/identity";
import { attachProjectThumbnail } from "../project/thumbnail";
import type { JsonObject, ProjectAsset, WorkflowDocument } from "../project/types";
import { exportConverterRecipe } from "../recipe/exportRecipe";
import { inferDefaultMaterialBackingDirName } from "../stores/converter";
import {
  boundProjectResources,
  captureProjectSettings,
} from "../stores/converter/project";
import type { ConverterState } from "../stores/converter/types";
import type { SettingsState } from "../stores/settingsStore";
import { resolveSourceFile } from "../utils/sourceFileOrigins";
import {
  localColorModeForMaterialCount,
  normalizeLocalBackingInfillDensityPercent,
  type LocalBackingOutput,
} from "./localCapabilities";
import { buildSelectedMaterialArchive } from "./localMaterials";
import { inspectLocalWasm, loadSelectedLocalLutFile } from "./prepareLocalExport";
import {
  buildLocal3mfTemplateAsset,
  getLocal3mfTemplate,
  type Local3mfTemplateEntry,
} from "./localTemplateStorage";

const DOCUMENT_ID = "converter.main";
const DOCUMENT_SCHEMA = 2;

export interface LocalProjectExportIssue {
  key: string;
  detail?: string;
}

export interface LocalProjectExportPlan {
  name: string;
  filename: string;
  source: "material" | "local-lut";
  lutName: string | null;
  materialDirectories: string[];
  colorLayers: number;
  quantizeColors: number;
  targetWidthMm: number;
  targetHeightMm: number;
  separateBacking: boolean;
  backingOutput: LocalBackingOutput;
  usesEmbeddedMaterials: boolean;
}

export interface LocalProjectExportResult {
  bytes: Uint8Array;
  filename: string;
  name: string;
  projectId: string;
  revisionId: string;
  source: "material" | "local-lut";
  lutName: string | null;
  materialCount: number;
  colorLayers: number;
  targetWidthMm: number;
  targetHeightMm: number;
  usesEmbeddedMaterials: boolean;
  hasThumbnail: boolean;
}

export class LumProjectExportError extends Error {
  readonly issues: LocalProjectExportIssue[];

  constructor(issues: LocalProjectExportIssue[]) {
    super(
      issues
        .map((issue) => `${issue.key}${issue.detail ? `: ${issue.detail}` : ""}`)
        .join("; "),
    );
    this.name = "LumProjectExportError";
    this.issues = issues;
  }
}

function issue(key: string, detail?: string): LocalProjectExportIssue {
  return detail === undefined ? { key } : { key, detail };
}

function selectedFaceIndex(state: ConverterState): number | null {
  const selection = state.modelSurfaceSelection;
  const indices = selection?.face_indices ?? selection?.faceIndices;
  const index =
    selection?.face_index ??
    selection?.faceIndex ??
    (Array.isArray(indices) ? indices[0] : null);
  return typeof index === "number" && Number.isSafeInteger(index) && index >= 0
    ? index
    : null;
}

function imageMimeType(file: File): string {
  if (file.type) return file.type;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "gif") return "image/gif";
  if (extension === "bmp") return "image/bmp";
  if (extension === "webp") return "image/webp";
  return "image/png";
}

function plainFilename(name: string, fallback: string): string {
  const cleaned = name.replace(/[\\/\0]/g, "-").trim();
  return cleaned || fallback;
}

/**
 * Check whether the current converter state can be written as a local `.lum`
 * project without dropping a setting the local importer supports.
 */
export function inspectLocalProjectExport(
  state: ConverterState,
  settings: SettingsState,
): { plan: LocalProjectExportPlan | null; issues: LocalProjectExportIssue[] } {
  const wasm = inspectLocalWasm(state, settings, { allowBridgeFeatures: true });
  const issues: LocalProjectExportIssue[] = wasm.issues.map((item) => ({
    key: item.key,
    detail: item.detail,
  }));
  if (state.modelSurfaceEnabled) {
    if (!state.modelSurfaceFile) {
      issues.push(issue("local_project_issue_invalid", "model surface asset"));
    } else if (!state.modelSurfaceSelection) {
      issues.push(issue("local_project_issue_invalid", "model surface face selection"));
    }
  }
  if (
    state.enable_relief &&
    state.autoHeightMode === "use-heightmap" &&
    !state.heightmapFile
  ) {
    issues.push(issue("local_project_issue_invalid", "relief heightmap asset"));
  }
  if (!wasm.available || issues.length > 0 || !state.imageFile) {
    return { plan: null, issues };
  }
  return {
    plan: {
      name: wasm.title,
      filename: `${wasm.title}.lum`,
      source: wasm.source,
      lutName: wasm.localLut?.name ?? null,
      materialDirectories: wasm.materialDirectories,
      colorLayers: wasm.colorLayers,
      quantizeColors: wasm.quantizeColors,
      targetWidthMm: wasm.targetWidthMm,
      targetHeightMm: wasm.targetHeightMm,
      separateBacking: wasm.separateBacking,
      backingOutput: wasm.backingOutput,
      usesEmbeddedMaterials: wasm.usesEmbeddedMaterials,
    },
    issues,
  };
}

/**
 * Build a `.lum` archive in memory. The caller is responsible for saving the
 * returned bytes; this function never calls the backend and never downloads.
 */
export async function buildLocalLumProject(
  state: ConverterState,
  settings: SettingsState,
): Promise<LocalProjectExportResult> {
  const inspected = inspectLocalProjectExport(state, settings);
  const imageFile = state.imageFile;
  if (!inspected.plan || inspected.issues.length > 0 || !imageFile) {
    throw new LumProjectExportError(
      inspected.issues.length > 0
        ? inspected.issues
        : [issue("local_project_issue_invalid", "incomplete local project")],
    );
  }
  const plan = inspected.plan;

  if (!globalThis.crypto?.subtle) {
    throw new LumProjectExportError([
      issue("local_project_issue_export_secure_context"),
    ]);
  }

  const assets: ProjectAsset[] = [];
  const primary = await createProjectAsset(
    "converter.image",
    new Uint8Array(await imageFile.arrayBuffer()),
    imageMimeType(imageFile),
    plainFilename(imageFile.name, "image.png"),
  );
  assets.push(primary);

  const originalFile = resolveSourceFile(imageFile);
  let original: ProjectAsset | null = null;
  if (originalFile && originalFile !== imageFile) {
    original = await createProjectAsset(
      "converter.original",
      new Uint8Array(await originalFile.arrayBuffer()),
      imageMimeType(originalFile),
      plainFilename(originalFile.name, "original.png"),
    );
    assets.push(original);
  }

  let heightmapAsset: ProjectAsset | null = null;
  if (state.heightmapFile) {
    heightmapAsset = await createProjectAsset(
      "converter.heightmap",
      new Uint8Array(await state.heightmapFile.arrayBuffer()),
      imageMimeType(state.heightmapFile),
      plainFilename(state.heightmapFile.name, "heightmap.png"),
    );
    assets.push(heightmapAsset);
  }

  let modelAsset: ProjectAsset | null = null;
  if (state.modelSurfaceFile) {
    modelAsset = await createProjectAsset(
      "converter.model",
      new Uint8Array(await state.modelSurfaceFile.arrayBuffer()),
      state.modelSurfaceFile.type || "application/octet-stream",
      plainFilename(state.modelSurfaceFile.name, "model.stl"),
    );
    assets.push(modelAsset);
  }

  let materialsAsset: ProjectAsset | null = null;
  let lutAsset: ProjectAsset | null = null;
  let materialsBytes: Uint8Array | null = null;
  let materialsFilename = "";
  if (plan.source === "local-lut") {
    let lutSource: { fileName: string; bytes: ArrayBuffer };
    try {
      lutSource = await loadSelectedLocalLutFile(state);
    } catch (error) {
      throw new LumProjectExportError([
        issue(
          "local_project_issue_lut",
          error instanceof Error ? error.message : String(error),
        ),
      ]);
    }
    lutAsset = await createProjectAsset(
      "converter.lut",
      new Uint8Array(lutSource.bytes),
      "application/octet-stream",
      plainFilename(lutSource.fileName, "local-lut.npy"),
      "resource",
    );
    assets.push(lutAsset);
  } else {
    const embedded = boundProjectResources(state).materials;
    if (embedded) {
      materialsBytes = new Uint8Array(await embedded.arrayBuffer());
      materialsFilename = plainFilename(embedded.name, "materials.zip");
    } else {
      try {
        const archive = await buildSelectedMaterialArchive(state);
        materialsBytes = archive.bytes;
        materialsFilename = archive.filename;
      } catch (error) {
        throw new LumProjectExportError([
          issue(
            "local_project_issue_material_archive",
            error instanceof Error ? error.message : String(error),
          ),
        ]);
      }
    }
    materialsAsset = await createProjectAsset(
      "converter.materials",
      materialsBytes,
      "application/zip",
      materialsFilename,
      "resource",
    );
    assets.push(materialsAsset);
  }

  let templateAsset: ProjectAsset | null = null;
  const templateId = settings.custom3mfTemplateId;
  if (templateId) {
    let template: Local3mfTemplateEntry | null = null;
    try {
      template = await getLocal3mfTemplate(templateId);
    } catch (error) {
      throw new LumProjectExportError([
        issue(
          "local_project_issue_template",
          error instanceof Error ? error.message : String(error),
        ),
      ]);
    }
    if (!template) {
      throw new LumProjectExportError([
        issue("local_project_issue_template", "missing browser-local template"),
      ]);
    }
    const content = `${JSON.stringify(buildLocal3mfTemplateAsset(template), null, 2)}\n`;
    templateAsset = await createProjectAsset(
      "converter.template",
      new TextEncoder().encode(content),
      "application/json",
      plainFilename(`${template.name}.json`, "3mf-template.json"),
      "resource",
    );
    assets.push(templateAsset);
  }

  const directories = plan.materialDirectories;
  const backingMaterialDirectoryName =
    state.materialBackingMaterialDirName &&
    directories.includes(state.materialBackingMaterialDirName)
      ? state.materialBackingMaterialDirName
      : inferDefaultMaterialBackingDirName(directories);
  const colorMode =
    plan.source === "local-lut"
      ? state.color_mode
      : localColorModeForMaterialCount(directories.length) ?? state.color_mode;
  const exportState: ConverterState = {
    ...state,
    source_version: plan.source === "local-lut" ? "legacy" : "material",
    localLutId: "",
    color_mode: colorMode,
    modeling_mode: state.modeling_mode,
    color_layers: plan.colorLayers,
    layer_height_mm: 0.08,
    materialLayerCount: plan.colorLayers,
    materialLayerHeightMm: 0.08,
    materialDynamicLayerCountEnabled: false,
    materialMinLayerCount: plan.colorLayers,
    materialMaxLayerCount: plan.colorLayers,
    materialLayersUnlocked: false,
    selectedMaterialDirNames:
      plan.source === "material" ? directories : [],
    materialBackingMaterialDirName:
      plan.source === "material" ? backingMaterialDirectoryName : null,
    quantize_colors: plan.quantizeColors,
    quantize_colors_unlocked: false,
    enable_cleanup: state.enable_cleanup !== false,
    auto_dynamic_range: state.auto_dynamic_range === true,
    spacer_thick: 1.2,
    backing_infill_density_percent: normalizeLocalBackingInfillDensityPercent(
      state.backing_infill_density_percent,
    ),
    structure_mode: StructureMode.SINGLE_SIDED,
    separate_backing: plan.separateBacking,
    backingOutput: plan.backingOutput,
    modelSurfaceEnabled: state.modelSurfaceEnabled,
    modelSurfaceFile: state.modelSurfaceFile,
    model_enable: false,
    model_only: false,
    batchMode: false,
    batchFiles: [],
    replacement_regions: [],
    recipe_overrides: [],
    free_color_set: new Set<string>(),
    colorRemapMap: {},
  };
  const exportSettings: SettingsState = { ...settings, custom3mfTemplateId: null };
  const recipe = exportConverterRecipe(exportState, exportSettings);
  const files = {
    primary: primary.assetId,
    original: original?.assetId ?? null,
    heightmap: heightmapAsset?.assetId ?? null,
    editor: null,
    lut: lutAsset?.assetId ?? null,
    materials: materialsAsset?.assetId ?? null,
    model: modelAsset?.assetId ?? null,
    template: templateAsset?.assetId ?? null,
    batch: [] as string[],
  };
  const payload: JsonObject = {
    files,
    recipe: recipe as unknown as JsonObject,
    settings: {
      ...captureProjectSettings(exportSettings),
      custom3mfTemplateId: null,
    },
    model: {
      enabled: state.modelSurfaceEnabled,
      faceIndex: selectedFaceIndex(state),
      rotation: { ...state.modelSurfaceModelRotation },
      placement: { ...state.modelSurfacePlacement },
    },
    nativeBrand: null,
    editor: {
      hadPreview: Boolean(state.sessionId),
      batchMode: false,
      enableCrop: state.enableCrop,
      brushSizePx: state.brushSizePx,
      colorRangeTolerance: state.colorRangeTolerance,
      preferredSizeAxis: state.preferredSizeAxis,
      selectionTool: state.selectionTool,
    },
    workshopSource: null,
  };
  const document: WorkflowDocument = {
    documentId: DOCUMENT_ID,
    kind: "converter",
    schemaVersion: DOCUMENT_SCHEMA,
    payload,
    inputRevisionIds: [],
    resourceRefs: assets.map((asset) => asset.assetId),
    requiredCapabilities: ["converter.recipe-v5"],
  };
  const snapshot = createProjectSnapshot({
    name: plan.name,
    workflowKinds: ["converter"],
    documents: [document],
    assets,
  });
  await attachProjectThumbnail(snapshot, "converter", null);
  const bytes = await serializeProject(snapshot);
  return {
    bytes,
    filename: plan.filename,
    name: snapshot.manifest.name,
    projectId: snapshot.manifest.projectId,
    revisionId: snapshot.manifest.revisionId,
    source: plan.source,
    lutName: plan.lutName,
    materialCount: plan.materialDirectories.length,
    colorLayers: plan.colorLayers,
    targetWidthMm: plan.targetWidthMm,
    targetHeightMm: plan.targetHeightMm,
    usesEmbeddedMaterials: Boolean(boundProjectResources(state).materials),
    hasThumbnail: snapshot.thumbnail !== null,
  };
}
