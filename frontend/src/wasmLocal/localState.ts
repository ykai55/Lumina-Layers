import { StructureMode } from "../api/types";
import type { ConverterState } from "../stores/converter/types";
import { converterSourceKey } from "../stores/converter/project";
import {
  LOCAL_MAX_COLOR_LAYERS,
  clampLocalQuantizeColors,
  localColorModeForMaterialCount,
  localMaxColorLayers,
  localSupportsQuantizeColors,
} from "./localCapabilities";

/**
 * Fields the browser-local pipeline cannot reproduce. The local build keeps
 * the original converter page, so persisted hybrid settings must be reduced
 * to the supported subset before the user reaches the action bar.
 */
export function localConverterStatePatch(
  state: ConverterState,
): Partial<ConverterState> {
  const patch: Partial<ConverterState> = {};
  // A .lum import binds its embedded archive to the current material source.
  // Keep that pair across mounts; it is a browser File, not a backend handle.
  const keepsImportedMaterials =
    state.projectMaterialArchiveFile !== null &&
    state.projectSourceKey === converterSourceKey(state);
  const keepsImportedLut =
    state.projectLutFile !== null &&
    state.projectSourceKey === converterSourceKey(state);

  if (state.projectSettings !== null) patch.projectSettings = null;
  if (!keepsImportedLut && state.projectLutFile !== null) {
    patch.projectLutFile = null;
  }
  if (!keepsImportedMaterials) {
    if (state.projectMaterialArchiveFile !== null) patch.projectMaterialArchiveFile = null;
    if (state.projectSourceKey !== null) patch.projectSourceKey = null;
  }
  if (state.projectResourceSessionIds.length > 0) patch.projectResourceSessionIds = [];

  const materialCount = state.selectedMaterialDirNames.length;
  const colorMode = localColorModeForMaterialCount(materialCount);
  if (colorMode && state.color_mode !== colorMode) {
    patch.color_mode = colorMode;
  }
  const quantizeColors = Number(state.quantize_colors);
  if (!localSupportsQuantizeColors(quantizeColors)) {
    patch.quantize_colors = clampLocalQuantizeColors(quantizeColors);
  }
  if (Math.abs(Number(state.materialLayerHeightMm) - 0.08) > 1e-6) {
    patch.materialLayerHeightMm = 0.08;
  }
  if (state.materialDynamicLayerCountEnabled) {
    patch.materialDynamicLayerCountEnabled = false;
  }
  const layers = Number(state.materialLayerCount);
  const maxLayers = localMaxColorLayers(materialCount) ?? LOCAL_MAX_COLOR_LAYERS;
  if (!Number.isInteger(layers) || layers < 5) {
    patch.materialLayerCount = Math.min(5, maxLayers);
  } else if (layers > maxLayers) {
    patch.materialLayerCount = maxLayers;
  }
  if (Math.abs(Number(state.spacer_thick) - 1.2) > 1e-6) {
    patch.spacer_thick = 1.2;
  }
  if (state.structure_mode !== StructureMode.SINGLE_SIDED) {
    patch.structure_mode = StructureMode.SINGLE_SIDED;
  }
  // Separate backing is a local print-role split now; keep the user's setting
  // and both output modes instead of resetting them on mount.
  if (state.modelSurfaceEnabled) patch.modelSurfaceEnabled = false;
  if (state.model_enable) patch.model_enable = false;
  if (state.enable_relief) patch.enable_relief = false;
  if (state.enable_outline) patch.enable_outline = false;
  if (state.enable_cloisonne) patch.enable_cloisonne = false;
  if (state.enable_coating) patch.enable_coating = false;
  if (state.add_loop) patch.add_loop = false;
  if (state.enable_fridge_magnet) patch.enable_fridge_magnet = false;
  if (state.fridge_magnets.length > 0) patch.fridge_magnets = [];
  if (state.puzzleEnabled) patch.puzzleEnabled = false;
  if (state.largeFormatEnabled) patch.largeFormatEnabled = false;

  if (state.replacement_regions.length > 0) patch.replacement_regions = [];
  if (state.recipe_overrides.length > 0) patch.recipe_overrides = [];
  if (state.free_color_set.size > 0) patch.free_color_set = new Set();
  if (Object.keys(state.colorRemapMap).length > 0) patch.colorRemapMap = {};

  return patch;
}
