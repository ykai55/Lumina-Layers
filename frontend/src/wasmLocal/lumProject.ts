/*
 * Browser-side `.lum` project reader for the local-only page.
 *
 * The container is the tracked `lumina-project` ZIP format. This module owns
 * the typed converter-payload extraction so the local importer never depends
 * on the untracked WASM kernel app or on the Python backend.
 */

import { parseProject, ProjectArchiveError } from "../project/archive";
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
  settings: LumProjectSettings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new LumProjectError(`${path} must be an object`);
  return value;
}

function optionalRecord(
  value: unknown,
  path: string,
): Record<string, unknown> | null {
  if (value === undefined || value === null) return null;
  return record(value, path);
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new LumProjectError(`${path} must be a non-empty string`);
  }
  return value;
}

function optionalText(value: unknown, path: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  return text(value, path);
}

function finiteNumber(value: unknown, path: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new LumProjectError(`${path} must be a finite number`);
  }
  return value;
}

function booleanValue(value: unknown, path: string, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") {
    throw new LumProjectError(`${path} must be a boolean`);
  }
  return value;
}

function stringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) {
    throw new LumProjectError(`${path} must be an array`);
  }
  return value.map((item, index) => text(item, `${path}[${index}]`));
}

function arrayLength(value: unknown, path: string): number {
  if (value === undefined || value === null) return 0;
  if (!Array.isArray(value)) {
    throw new LumProjectError(`${path} must be an array`);
  }
  return value.length;
}

function stringId(value: unknown, path: string): string | null {
  if (value === undefined || value === null) return null;
  return text(value, path);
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

function converterDocument(snapshot: ProjectSnapshot): Record<string, unknown> {
  const document = Object.values(snapshot.documents).find(
    (item) => item.kind === "converter",
  );
  if (!document) {
    throw new LumProjectError("Project has no converter document");
  }
  if (document.schemaVersion !== 2) {
    throw new LumProjectError(
      `Unsupported converter document schema: ${document.schemaVersion}`,
    );
  }
  return record(document.payload, "converter.payload");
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

  const payload = converterDocument(snapshot);
  const files = record(payload.files, "converter.payload.files");
  const recipe = record(payload.recipe, "converter.payload.recipe");
  const base = record(recipe.base, "converter.payload.recipe.base");
  const lutReference = optionalRecord(
    base.lut,
    "converter.payload.recipe.base.lut",
  );
  const source = optionalRecord(
    recipe.source,
    "converter.payload.recipe.source",
  );
  const device = optionalRecord(
    recipe.device,
    "converter.payload.recipe.device",
  );
  const geometry = optionalRecord(
    recipe.geometry,
    "converter.payload.recipe.geometry",
  );
  const relief = optionalRecord(
    recipe.relief,
    "converter.payload.recipe.relief",
  );
  const outline = optionalRecord(
    recipe.outline,
    "converter.payload.recipe.outline",
  );
  const cloisonne = optionalRecord(
    recipe.cloisonne,
    "converter.payload.recipe.cloisonne",
  );
  const coating = optionalRecord(
    recipe.coating,
    "converter.payload.recipe.coating",
  );
  const colorOps = optionalRecord(
    recipe.color_ops,
    "converter.payload.recipe.color_ops",
  );
  const fridgeMagnet = optionalRecord(
    recipe.fridge_magnet,
    "converter.payload.recipe.fridge_magnet",
  );
  const puzzle = optionalRecord(
    recipe.puzzle,
    "converter.payload.recipe.puzzle",
  );
  const largeFormat = optionalRecord(
    recipe.large_format,
    "converter.payload.recipe.large_format",
  );
  const projectSettings = optionalRecord(
    payload.settings,
    "converter.payload.settings",
  );
  const editor = optionalRecord(
    payload.editor,
    "converter.payload.editor",
  );
  const model = optionalRecord(payload.model, "converter.payload.model");

  const primaryToken =
    stringId(files.primary, "converter.payload.files.primary") ??
    "converter.image";
  const originalToken = stringId(
    files.original,
    "converter.payload.files.original",
  );
  const materialsToken =
    files.materials === null
      ? null
      : stringId(files.materials, "converter.payload.files.materials") ??
        "converter.materials";
  const lutToken = stringId(files.lut, "converter.payload.files.lut");
  const primary = imageAsset(snapshot, primaryToken, "primary image");
  if (!primary) {
    throw new LumProjectError("Project has no primary image");
  }
  const materialsAsset = assetByToken(
    snapshot,
    materialsToken,
    "material archive",
  );
  const lutAsset = assetByToken(snapshot, lutToken, "LUT");
  const original = imageAsset(snapshot, originalToken, "original image");
  const templateToken = stringId(
    files.template,
    "converter.payload.files.template",
  );
  const editorToken = stringId(files.editor, "converter.payload.files.editor");
  const batchFiles = stringArray(
    files.batch ?? [],
    "converter.payload.files.batch",
  );

  const selectedMaterialDirectories = stringArray(
    source?.selected_material_dir_names ?? [],
    "converter.payload.recipe.source.selected_material_dir_names",
  );
  const selectedLegacyLutNames = stringArray(
    source?.selected_legacy_lut_names ?? [],
    "converter.payload.recipe.source.selected_legacy_lut_names",
  );
  const gearDevice = {
    printerModel: optionalText(
      device?.printer_id,
      "converter.payload.recipe.device.printer_id",
    ),
    slicerSoftware: optionalText(
      device?.slicer,
      "converter.payload.recipe.device.slicer",
    ),
    nozzleSize: optionalText(
      device?.nozzle_size,
      "converter.payload.recipe.device.nozzle_size",
    ),
    buildPlateId: optionalText(
      device?.build_plate_id,
      "converter.payload.recipe.device.build_plate_id",
    ),
    deviceProfileId: optionalText(
      device?.device_profile_id,
      "converter.payload.recipe.device.device_profile_id",
    ),
  };
  const storedSettings = {
    printerModel: optionalText(
      projectSettings?.printerModel,
      "converter.payload.settings.printerModel",
    ),
    slicerSoftware: optionalText(
      projectSettings?.slicerSoftware,
      "converter.payload.settings.slicerSoftware",
    ),
    nozzleSize: optionalText(
      projectSettings?.nozzleSize,
      "converter.payload.settings.nozzleSize",
    ),
    buildPlateId: optionalText(
      projectSettings?.buildPlateId,
      "converter.payload.settings.buildPlateId",
    ),
    deviceProfileId: optionalText(
      projectSettings?.deviceProfileId,
      "converter.payload.settings.deviceProfileId",
    ),
    custom3mfTemplateId: optionalText(
      projectSettings?.custom3mfTemplateId,
      "converter.payload.settings.custom3mfTemplateId",
    ),
  };

  const replacementRegions = colorOps
    ? arrayLength(
        colorOps.replacement_regions,
        "converter.payload.recipe.color_ops.replacement_regions",
      )
    : 0;
  const recipeOverrides = colorOps
    ? arrayLength(
        colorOps.recipe_overrides,
        "converter.payload.recipe.color_ops.recipe_overrides",
      )
    : 0;
  const freeColors = colorOps
    ? arrayLength(
        colorOps.free_color_set,
        "converter.payload.recipe.color_ops.free_color_set",
      )
    : 0;
  const batchMode = booleanValue(
    editor?.batchMode,
    "converter.payload.editor.batchMode",
  );

  return {
    name: snapshot.manifest.name,
    projectId: snapshot.manifest.projectId,
    revisionId: snapshot.manifest.revisionId,
    format: "lumina-project",
    containerVersion: snapshot.manifest.containerVersion,
    schemaVersion: snapshot.manifest.schemaVersion,
    image: primary,
    original,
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
    settings: {
      sourceVersion: optionalText(
        source?.source_version,
        "converter.payload.recipe.source.source_version",
      ),
      lutName:
        optionalText(
          selectedLegacyLutNames[0],
          "converter.payload.recipe.source.selected_legacy_lut_names[0]",
        ) ??
        (lutReference
          ? optionalText(
              lutReference.name,
              "converter.payload.recipe.base.lut.name",
            )
          : null),
      colorMode: optionalText(
        base.color_mode,
        "converter.payload.recipe.base.color_mode",
      ),
      modelingMode: optionalText(
        base.modeling_mode,
        "converter.payload.recipe.base.modeling_mode",
      ),
      targetWidthMm: finiteNumber(
        base.target_width_mm,
        "converter.payload.recipe.base.target_width_mm",
      ),
      targetHeightMm: finiteNumber(
        base.target_height_mm,
        "converter.payload.recipe.base.target_height_mm",
      ),
      quantizeColors: finiteNumber(
        base.quantize_colors,
        "converter.payload.recipe.base.quantize_colors",
      ),
      cleanupEnabled:
        base.enable_cleanup === undefined || base.enable_cleanup === null
          ? null
          : booleanValue(
              base.enable_cleanup,
              "converter.payload.recipe.base.enable_cleanup",
              true,
            ),
      autoDynamicRange:
        base.auto_dynamic_range === undefined ||
        base.auto_dynamic_range === null
          ? null
          : booleanValue(
              base.auto_dynamic_range,
              "converter.payload.recipe.base.auto_dynamic_range",
            ),
      layerCount:
        finiteNumber(
          source?.material_layer_count,
          "converter.payload.recipe.source.material_layer_count",
        ) ??
        finiteNumber(
          source?.color_layers,
          "converter.payload.recipe.source.color_layers",
        ),
      minLayerCount: finiteNumber(
        source?.material_min_layer_count,
        "converter.payload.recipe.source.material_min_layer_count",
      ),
      maxLayerCount: finiteNumber(
        source?.material_max_layer_count,
        "converter.payload.recipe.source.material_max_layer_count",
      ),
      dynamicLayerCount: source
        ? booleanValue(
            source.material_dynamic_layer_count_enabled,
            "converter.payload.recipe.source.material_dynamic_layer_count_enabled",
            false,
          )
        : null,
      layerHeightMm:
        finiteNumber(
          source?.material_layer_height_mm,
          "converter.payload.recipe.source.material_layer_height_mm",
        ) ??
        finiteNumber(
          source?.layer_height_mm,
          "converter.payload.recipe.source.layer_height_mm",
        ),
      spacerThick: finiteNumber(
        geometry?.spacer_thick,
        "converter.payload.recipe.geometry.spacer_thick",
      ),
      backingInfillDensityPercent: finiteNumber(
        geometry?.backing_infill_density_percent,
        "converter.payload.recipe.geometry.backing_infill_density_percent",
      ),
      structureMode: optionalText(
        geometry?.structure_mode,
        "converter.payload.recipe.geometry.structure_mode",
      ),
      separateBacking: geometry
        ? booleanValue(
            geometry.separate_backing,
            "converter.payload.recipe.geometry.separate_backing",
            false,
          )
        : null,
      backingOutput: optionalText(
        geometry?.backing_output,
        "converter.payload.recipe.geometry.backing_output",
      ),
      selectedMaterialDirectories,
      backingMaterialDirectoryName: optionalText(
        source?.material_backing_material_dir_name,
        "converter.payload.recipe.source.material_backing_material_dir_name",
      ),
      custom3mfTemplateId: storedSettings.custom3mfTemplateId,
      hasCustomTemplateAsset: templateToken !== null,
      hasEditorAsset: editorToken !== null,
      hasWorkingEdits:
        replacementRegions > 0 || recipeOverrides > 0 || freeColors > 0,
      batchMode,
      batchFileCount: batchFiles.length,
      hasWorkshopSource:
        payload.workshopSource !== undefined && payload.workshopSource !== null,
      hasNativeBrand: payload.nativeBrand !== undefined && payload.nativeBrand !== null,
      modelSurfaceEnabled: booleanValue(
        model?.enabled,
        "converter.payload.model.enabled",
      ),
      reliefEnabled: relief
        ? booleanValue(
            relief.enable_relief,
            "converter.payload.recipe.relief.enable_relief",
          )
        : false,
      modelEnabled: source
        ? booleanValue(
            source.model_enable,
            "converter.payload.recipe.source.model_enable",
          ) || booleanValue(
            source.model_only,
            "converter.payload.recipe.source.model_only",
          )
        : false,
      outlineEnabled: outline
        ? booleanValue(
            outline.enable_outline,
            "converter.payload.recipe.outline.enable_outline",
          )
        : false,
      cloisonneEnabled: cloisonne
        ? booleanValue(
            cloisonne.enable_cloisonne,
            "converter.payload.recipe.cloisonne.enable_cloisonne",
          )
        : false,
      coatingEnabled: coating
        ? booleanValue(
            coating.enable_coating,
            "converter.payload.recipe.coating.enable_coating",
          )
        : false,
      loopEnabled: geometry
        ? booleanValue(
            geometry.add_loop,
            "converter.payload.recipe.geometry.add_loop",
          )
        : false,
      fridgeMagnetEnabled: fridgeMagnet
        ? booleanValue(
            fridgeMagnet.enable_fridge_magnet,
            "converter.payload.recipe.fridge_magnet.enable_fridge_magnet",
          ) ||
          (Array.isArray(fridgeMagnet.fridge_magnets) &&
            fridgeMagnet.fridge_magnets.length > 0)
        : false,
      puzzleEnabled: puzzle
        ? booleanValue(
            puzzle.puzzle_enabled,
            "converter.payload.recipe.puzzle.puzzle_enabled",
          )
        : false,
      largeFormatEnabled: largeFormat
        ? booleanValue(
            largeFormat.large_format_enabled,
            "converter.payload.recipe.large_format.large_format_enabled",
          )
        : false,
      device: gearDevice,
      projectSettings: storedSettings,
    },
  };
}
