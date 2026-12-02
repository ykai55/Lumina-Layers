/*
 * Browser-side `.lum` project reader for the local-only page.
 *
 * The container is the tracked `lumina-project` ZIP format. Parsing and
 * converter-payload validation are shared with the project workspace; this
 * module only exposes the image, material and LUT assets the local converter
 * needs.
 */

import { parseProject, ProjectArchiveError } from "../project/archive";
import {
  readConverterPayload,
  type ConverterPayload,
} from "../project/converterPayload";
import type { ConverterRecipe } from "../recipe/types";
import type { ProjectAsset, ProjectSnapshot } from "../project/types";

export class LumProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LumProjectError";
  }
}

export interface LumProjectImage {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
}

export interface LumProjectMaterialArchive {
  bytes: Uint8Array;
  filename: string;
}

export interface LumProjectLut {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
}

export interface LumProjectTemplate {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
}

export interface LumProjectFile {
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
}

export interface LumProjectModelSurface {
  enabled: boolean;
  faceIndex: number | null;
  rotation: ConverterPayload["model"]["rotation"];
  placement: ConverterPayload["model"]["placement"];
}

export interface LumProjectDeviceSettings {
  printerModel: string | null;
  slicerSoftware: string | null;
  nozzleSize: string | null;
  buildPlateId: string | null;
  deviceProfileId: string | null;
}

export interface LumProjectSettings {
  sourceVersion: string | null;
  lutName: string | null;
  colorMode: string | null;
  modelingMode: string | null;
  targetWidthMm: number | null;
  targetHeightMm: number | null;
  quantizeColors: number | null;
  cleanupEnabled: boolean | null;
  autoDynamicRange: boolean | null;
  hueEnable: boolean | null;
  useLutConstrained: boolean | null;
  chromaGate: number | null;
  layerCount: number | null;
  minLayerCount: number | null;
  maxLayerCount: number | null;
  dynamicLayerCount: boolean | null;
  layerHeightMm: number | null;
  spacerThick: number | null;
  backingInfillDensityPercent: number | null;
  structureMode: string | null;
  separateBacking: boolean | null;
  backingOutput: string | null;
  selectedMaterialDirectories: string[];
  backingMaterialDirectoryName: string | null;
  custom3mfTemplateId: string | null;
  hasCustomTemplateAsset: boolean;
  hasEditorAsset: boolean;
  hasWorkingEdits: boolean;
  batchMode: boolean;
  batchFileCount: number;
  hasWorkshopSource: boolean;
  hasNativeBrand: boolean;
  modelSurfaceEnabled: boolean;
  reliefEnabled: boolean;
  modelEnabled: boolean;
  outlineEnabled: boolean;
  cloisonneEnabled: boolean;
  coatingEnabled: boolean;
  loopEnabled: boolean;
  fridgeMagnetEnabled: boolean;
  puzzleEnabled: boolean;
  largeFormatEnabled: boolean;
  device: LumProjectDeviceSettings;
  projectSettings: LumProjectDeviceSettings & {
    custom3mfTemplateId: string | null;
  };
}

export interface LumProject {
  name: string;
  projectId: string;
  revisionId: string;
  format: "lumina-project";
  containerVersion: number;
  schemaVersion: number;
  image: LumProjectImage;
  original: LumProjectImage | null;
  materials: LumProjectMaterialArchive | null;
  lut: LumProjectLut | null;
  template: LumProjectTemplate | null;
  heightmap: LumProjectFile | null;
  model: LumProjectFile | null;
  recipe: ConverterRecipe;
  modelSurface: LumProjectModelSurface;
  settings: LumProjectSettings;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function assetByToken(
  snapshot: ProjectSnapshot,
  token: string | null,
  label: string,
): ProjectAsset | null {
  if (!token) return null;
  const asset = snapshot.assets[token];
  if (!asset) {
    throw new LumProjectError(`Project ${label} references a missing asset`);
  }
  return asset;
}

function fileAsset(
  snapshot: ProjectSnapshot,
  token: string | null,
  label: string,
  fallback: string,
): LumProjectFile | null {
  const asset = assetByToken(snapshot, token, label);
  if (!asset) return null;
  return {
    bytes: asset.data,
    filename: asset.filename || fallback,
    mimeType: asset.mediaType || "application/octet-stream",
  };
}

function imageAsset(
  snapshot: ProjectSnapshot,
  token: string | null,
  label: string,
): LumProjectImage | null {
  const asset = assetByToken(snapshot, token, label);
  if (!asset) return null;
  return {
    bytes: asset.data,
    filename: asset.filename || `${label}.png`,
    mimeType: asset.mediaType || "application/octet-stream",
  };
}

export async function readLumProject(
  input: ArrayBuffer | Uint8Array,
): Promise<LumProject> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let snapshot: ProjectSnapshot;
  try {
    // crypto.subtle is missing on insecure LAN origins. The container still
    // passes structure, path and size validation there; content-addressed
    // checksums are verified when the Web Crypto API is available.
    snapshot = await parseProject(bytes, {
      verifyChecksums: Boolean(globalThis.crypto?.subtle),
    });
  } catch (error) {
    if (error instanceof ProjectArchiveError) {
      throw new LumProjectError(error.message);
    }
    throw error;
  }

  let payload: ConverterPayload;
  try {
    payload = readConverterPayload(snapshot);
  } catch (error) {
    throw new LumProjectError(
      error instanceof Error ? error.message : String(error),
    );
  }
  const files = payload.files;
  const recipe = payload.recipe;
  const base = recipe.base;
  const source = recipe.source;
  const geometry = recipe.geometry;
  const device = recipe.device;
  const stored = payload.settings;
  const colorOps = recipe.color_ops;

  const primaryToken = files.primary ?? "converter.image";
  const materialsToken =
    files.materials === null
      ? null
      : files.materials ?? "converter.materials";
  const primary = imageAsset(snapshot, primaryToken, "primary image");
  if (!primary) {
    throw new LumProjectError("Project has no primary image");
  }
  const materialsAsset = assetByToken(
    snapshot,
    materialsToken,
    "material archive",
  );
  const lutAsset = assetByToken(snapshot, files.lut, "LUT");
  const templateAsset = assetByToken(snapshot, files.template, "3MF template");

  const selectedMaterialDirectories = stringArray(
    source?.selected_material_dir_names,
  );
  const selectedLegacyLutNames = stringArray(
    source?.selected_legacy_lut_names,
  );
  const gearDevice = {
    printerModel: textOrNull(device.printer_id),
    slicerSoftware: textOrNull(device.slicer),
    nozzleSize: textOrNull(device.nozzle_size),
    buildPlateId: textOrNull(device.build_plate_id),
    deviceProfileId: textOrNull(device.device_profile_id),
  };
  const storedSettings = {
    printerModel: textOrNull(stored.printerModel),
    slicerSoftware: textOrNull(stored.slicerSoftware),
    nozzleSize: textOrNull(stored.nozzleSize),
    buildPlateId: textOrNull(stored.buildPlateId),
    deviceProfileId: textOrNull(stored.deviceProfileId),
    custom3mfTemplateId: textOrNull(stored.custom3mfTemplateId),
  };

  return {
    name: snapshot.manifest.name,
    projectId: snapshot.manifest.projectId,
    revisionId: snapshot.manifest.revisionId,
    format: "lumina-project",
    containerVersion: snapshot.manifest.containerVersion,
    schemaVersion: snapshot.manifest.schemaVersion,
    image: primary,
    original: imageAsset(snapshot, files.original, "original image"),
    materials: materialsAsset
      ? {
          bytes: materialsAsset.data,
          filename: materialsAsset.filename || "materials.zip",
        }
      : null,
    lut: lutAsset
      ? {
          bytes: lutAsset.data,
          filename: lutAsset.filename || "local-lut.bin",
          mimeType: lutAsset.mediaType || "application/octet-stream",
        }
      : null,
    template: templateAsset
      ? {
          bytes: templateAsset.data,
          filename: templateAsset.filename || "3mf-template.json",
          mimeType: templateAsset.mediaType || "application/json",
        }
      : null,
    heightmap: fileAsset(
      snapshot,
      files.heightmap,
      "heightmap",
      "heightmap.png",
    ),
    model: fileAsset(snapshot, files.model, "model", "model.stl"),
    recipe,
    modelSurface: {
      enabled: payload.model.enabled === true,
      faceIndex: payload.model.faceIndex,
      rotation: { ...payload.model.rotation },
      placement: { ...payload.model.placement },
    },
    settings: {
      sourceVersion: textOrNull(source?.source_version),
      lutName:
        textOrNull(selectedLegacyLutNames[0]) ?? textOrNull(base.lut?.name),
      colorMode: textOrNull(base.color_mode),
      modelingMode: textOrNull(base.modeling_mode),
      targetWidthMm: numberOrNull(base.target_width_mm),
      targetHeightMm: numberOrNull(base.target_height_mm),
      quantizeColors: numberOrNull(base.quantize_colors),
      cleanupEnabled:
        typeof base.enable_cleanup === "boolean"
          ? base.enable_cleanup
          : null,
      autoDynamicRange:
        typeof base.auto_dynamic_range === "boolean"
          ? base.auto_dynamic_range
          : null,
      hueEnable:
        typeof base.hue_enable === "boolean" ? base.hue_enable : null,
      useLutConstrained:
        typeof base.use_lut_constrained === "boolean"
          ? base.use_lut_constrained
          : null,
      chromaGate: numberOrNull(base.chroma_gate),
      layerCount:
        numberOrNull(source?.material_layer_count) ??
        numberOrNull(source?.color_layers),
      minLayerCount: numberOrNull(source?.material_min_layer_count),
      maxLayerCount: numberOrNull(source?.material_max_layer_count),
      dynamicLayerCount: source
        ? source.material_dynamic_layer_count_enabled === true
        : null,
      layerHeightMm:
        numberOrNull(source?.material_layer_height_mm) ??
        numberOrNull(source?.layer_height_mm),
      spacerThick: numberOrNull(geometry.spacer_thick),
      backingInfillDensityPercent: numberOrNull(
        geometry.backing_infill_density_percent,
      ),
      structureMode: textOrNull(geometry.structure_mode),
      separateBacking: geometry
        ? geometry.separate_backing === true
        : null,
      backingOutput: textOrNull(geometry.backing_output),
      selectedMaterialDirectories,
      backingMaterialDirectoryName: textOrNull(
        source?.material_backing_material_dir_name,
      ),
      custom3mfTemplateId: storedSettings.custom3mfTemplateId,
      hasCustomTemplateAsset: files.template != null,
      hasEditorAsset: files.editor != null,
      hasWorkingEdits:
        (colorOps?.replacement_regions?.length ?? 0) > 0 ||
        (colorOps?.recipe_overrides?.length ?? 0) > 0 ||
        (colorOps?.free_color_set?.length ?? 0) > 0,
      batchMode: payload.editor.batchMode === true,
      batchFileCount: stringArray(files.batch).length,
      hasWorkshopSource: payload.workshopSource != null,
      hasNativeBrand: payload.nativeBrand != null,
      modelSurfaceEnabled: payload.model.enabled === true,
      reliefEnabled: recipe.relief?.enable_relief === true,
      modelEnabled: source
        ? source.model_enable === true || source.model_only === true
        : false,
      outlineEnabled: recipe.outline?.enable_outline === true,
      cloisonneEnabled: recipe.cloisonne?.enable_cloisonne === true,
      coatingEnabled: recipe.coating?.enable_coating === true,
      loopEnabled: geometry ? geometry.add_loop === true : false,
      fridgeMagnetEnabled: recipe.fridge_magnet
        ? recipe.fridge_magnet.enable_fridge_magnet === true ||
          (Array.isArray(recipe.fridge_magnet.fridge_magnets) &&
            recipe.fridge_magnet.fridge_magnets.length > 0)
        : false,
      puzzleEnabled: recipe.puzzle?.puzzle_enabled === true,
      largeFormatEnabled: recipe.large_format?.large_format_enabled === true,
      device: gearDevice,
      projectSettings: storedSettings,
    },
  };
}
