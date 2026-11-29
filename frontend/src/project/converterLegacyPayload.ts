import { DEFAULT_STATE } from "../stores/converter";
import { captureProjectSettings } from "../stores/converter/project";
import { DEFAULT_SETTINGS } from "../stores/settingsStore";
import type { ConverterRecipe } from "../recipe/types";
import type { WorkflowDocument } from "./types";
import type { ConverterPayload } from "./converterPayload";

type RecordValue = Record<string, unknown>;

function object(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid legacy project data");
  return value as RecordValue;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 10000) throw new Error("Invalid legacy edit list");
  return value;
}

/** Read the old envelope once; all new captures use the current recipe/checkpoint. */
export function legacyConverterPayload(document: WorkflowDocument): ConverterPayload {
  const payload = object(document.payload);
  const source = object(payload.source);
  const model = object(payload.modelSurface);
  object(payload.spatialEdits);
  const recipe = object(payload.recipe) as unknown as ConverterRecipe;
  if (!recipe.device || !recipe.base || !recipe.color_ops) throw new Error("Legacy converter recipe is incomplete");
  if (recipe.device.custom_3mf_template_id) throw new Error("This old project did not embed its custom 3MF template. Open it in the original version and export its template first.");
  const ref = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    if (typeof value !== "string" || !document.resourceRefs.includes(value)) throw new Error("Legacy project resource is missing");
    return value;
  };
  const settings = captureProjectSettings(DEFAULT_SETTINGS);
  Object.assign(settings, {
    printerModel: recipe.device.printer_id || settings.printerModel,
    slicerSoftware: recipe.device.slicer || settings.slicerSoftware,
    nozzleSize: recipe.device.nozzle_size || settings.nozzleSize,
    deviceProfileId: recipe.device.device_profile_id ?? settings.deviceProfileId,
    buildPlateId: recipe.device.build_plate_id ?? settings.buildPlateId,
    enableBaseLayerHeightModifier: recipe.device.enable_base_layer_height_modifier ?? settings.enableBaseLayerHeightModifier,
    enableWipeTowerAutoPlacement: recipe.device.enable_wipe_tower_auto_placement ?? settings.enableWipeTowerAutoPlacement,
    svgPixelsPerMm: recipe.base.svg_pixels_per_mm ?? settings.svgPixelsPerMm,
    materialDeltaE00Tolerance: recipe.source?.material_delta_e00_tolerance ?? settings.materialDeltaE00Tolerance,
  });
  return {
    recipe, settings,
    files: { primary: ref(source.primaryAssetId), original: null, heightmap: ref(source.heightmapAssetId), editor: null, lut: ref(source.projectLutAssetId), materials: ref(source.projectMaterialArchiveAssetId), model: ref(model.sourceAssetId), template: null, batch: [] },
    model: { enabled: model.enabled === true, faceIndex: model.selectedFaceIndex as number | null ?? null, rotation: { ...DEFAULT_STATE.modelSurfaceModelRotation, ...object(model.modelRotation) }, placement: { ...DEFAULT_STATE.modelSurfacePlacement, ...object(model.placement) } },
    nativeBrand: null,
    editor: { hadPreview: Boolean(source.primaryAssetId), batchMode: false, enableCrop: false, brushSizePx: DEFAULT_STATE.brushSizePx, colorRangeTolerance: DEFAULT_STATE.colorRangeTolerance, preferredSizeAxis: DEFAULT_STATE.preferredSizeAxis, selectionTool: DEFAULT_STATE.selectionTool },
    workshopSource: null,
  };
}

export function legacyHasOrderedEdits(document: WorkflowDocument): boolean {
  return array(object(document.payload.spatialEdits).editOrder ?? []).length > 0;
}
