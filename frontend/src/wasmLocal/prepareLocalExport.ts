/*
 * Translate the current converter state into the browser-local worker input.
 * The local path is deliberately narrow: it covers the validated 4-colour
 * PLA stack and refuses modes whose geometry/metadata it does not reproduce.
 */

import { unzipSync } from "fflate";
import { StructureMode } from "../api/types";
import type { ColorMode } from "../api/types";
import type { SettingsState } from "../stores/settingsStore";
import type { ConverterState } from "../stores/converter/types";
import { boundProjectResources, resolveConverterSettings } from "../stores/converter/project";
import { localWasmMeshSize, type LocalWasmInput } from "./localExport";
import {
  clampLocalQuantizeColors,
  localColorModeForMaterialCount,
  localMaxColorLayers,
  localSupportsMaterialCount,
  localSupportsQuantizeColors,
  normalizeLocalBackingInfillDensityPercent,
  normalizeLocalBackingOutput,
  type LocalBackingOutput,
} from "./localCapabilities";
import { resolveLocalBambuDevice } from "./bambuDevices";
import { buildSelectedMaterialArchive } from "./localMaterials";

const SUPPORTED_LAYER_HEIGHT_MM = 0.08;
const SUPPORTED_BACKING_LAYERS = 15;
const MIN_COLOR_LAYERS = 5;
const DEFAULT_PIXEL_MM = 0.4;

export interface LocalWasmIssue {
  key: string;
  detail?: string;
}

export interface LocalWasmPlan {
  available: boolean;
  issues: LocalWasmIssue[];
  warnings: LocalWasmIssue[];
  title: string;
  targetWidthMm: number;
  targetHeightMm: number;
  meshWidth: number;
  meshHeight: number;
  pixelScaleMm: number;
  colorLayers: number;
  backingLayers: number;
  layerHeightMm: number;
  backingMm: number;
  quantizeColors: number;
  enableCleanup: boolean;
  /** Compress the source L* range into the selected catalog's reachable range. */
  autoDynamicRange: boolean;
  backingInfillDensityPercent: number;
  /** Print the backing as its own object instead of merging it with the first layer. */
  separateBacking: boolean;
  backingOutput: LocalBackingOutput;
  materialCount: number;
  colorMode: ColorMode | null;
  maxColorLayers: number;
  materialDirectories: string[];
  materialNames: string[];
  backingIndex: number | null;
  backingName: string | null;
  printerModel: string;
  slicerSoftware: string;
  nozzleSize: string;
  buildPlateId: string;
  machineUid: string;
  nozzleUid: string;
  buildPlateUid: string;
  usesEmbeddedMaterials: boolean;
}

function isSvg(file: File): boolean {
  return file.type.toLowerCase() === "image/svg+xml" || /\.svg$/i.test(file.name);
}

export function localSafeTitle(file: File | null): string {
  const raw = (file?.name || "lumina").replace(/\.[^.]+$/, "");
  const cleaned = raw
    .replace(/\p{Cc}/gu, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/^[-.\s]+|[-.\s]+$/g, "");
  return `${cleaned || "lumina"}-local`;
}

function lastSegment(directory: string): string {
  const parts = directory.split("/").filter(Boolean);
  return parts[parts.length - 1] || directory;
}

export function inspectLocalWasm(
  state: ConverterState,
  settings: SettingsState,
  pixelScaleMm = DEFAULT_PIXEL_MM,
): LocalWasmPlan {
  const issues: LocalWasmIssue[] = [];
  const warnings: LocalWasmIssue[] = [];
  const resolved = resolveConverterSettings(state, settings);
  const device = resolveLocalBambuDevice(
    resolved.printerModel || "",
    String(resolved.nozzleSize || ""),
    resolved.buildPlateId || "",
    resolved.buildPlateSelections,
  );
  const targetWidthMm = Number(state.target_width_mm);
  const targetHeightMm = Number(state.target_height_mm);
  const mesh = localWasmMeshSize(
    Number.isFinite(targetWidthMm) ? targetWidthMm : 0,
    Number.isFinite(targetHeightMm) ? targetHeightMm : 0,
    pixelScaleMm,
  );
  const requestedColorLayers = Number(state.materialLayerCount);
  const materialDirectories = [...(state.selectedMaterialDirNames || [])];
  const materialCount = materialDirectories.length;
  const maxColorLayers = localMaxColorLayers(materialCount) ?? 10;
  const colorLayers = Number.isInteger(requestedColorLayers) &&
    requestedColorLayers >= MIN_COLOR_LAYERS &&
    requestedColorLayers <= maxColorLayers
    ? requestedColorLayers
    : MIN_COLOR_LAYERS;
  const layerHeightMm = Number(state.materialLayerHeightMm);
  const backingMm = (colorLayers + SUPPORTED_BACKING_LAYERS) * SUPPORTED_LAYER_HEIGHT_MM;
  const requestedQuantizeColors = Number(state.quantize_colors);
  const quantizeColors = localSupportsQuantizeColors(requestedQuantizeColors)
    ? requestedQuantizeColors
    : clampLocalQuantizeColors(requestedQuantizeColors);
  const enableCleanup = state.enable_cleanup !== false;
  const autoDynamicRange = state.auto_dynamic_range === true;
  const backingInfillDensityPercent = normalizeLocalBackingInfillDensityPercent(
    state.backing_infill_density_percent,
  );
  // The backing is a print role, not a second material: a material can appear
  // in both the colour stack and the backing. Both output modes keep the role
  // split; `separate_project` also gives each role its own plate project.
  const separateBacking = state.separate_backing === true;
  const backingOutput = separateBacking
    ? normalizeLocalBackingOutput(state.backingOutput)
    : "same_project";
  const materialNames = materialDirectories.map(lastSegment);
  const backingName = state.materialBackingMaterialDirName
    ? lastSegment(state.materialBackingMaterialDirName)
    : null;
  const backingIndex = state.materialBackingMaterialDirName
    ? materialDirectories.indexOf(state.materialBackingMaterialDirName)
    : null;
  const embedded = boundProjectResources(state).materials;

  if (!state.imageFile) {
    issues.push({ key: "local_wasm_issue_image" });
  } else if (isSvg(state.imageFile)) {
    issues.push({ key: "local_wasm_issue_svg" });
  }
  if (state.source_version !== "material") {
    issues.push({ key: "local_wasm_issue_source" });
  }
  if (!localSupportsMaterialCount(materialCount)) {
    issues.push({
      key: "local_wasm_issue_materials",
      detail: String(materialCount),
    });
  }
  if (!localSupportsQuantizeColors(requestedQuantizeColors)) {
    issues.push({ key: "local_wasm_issue_quantize", detail: String(state.quantize_colors) });
  }
  if (state.materialDynamicLayerCountEnabled ||
      !Number.isInteger(requestedColorLayers) ||
      requestedColorLayers < MIN_COLOR_LAYERS ||
      requestedColorLayers > maxColorLayers) {
    const exceedsMaterialCap = materialCount !== 4 &&
      localSupportsMaterialCount(materialCount) &&
      Number.isInteger(requestedColorLayers) &&
      requestedColorLayers > maxColorLayers;
    issues.push(exceedsMaterialCap
      ? {
          key: "local_wasm_issue_layer_cap",
          detail: `${materialCount}x${requestedColorLayers}`,
        }
      : { key: "local_wasm_issue_layers" });
  }
  if (Math.abs(Number(state.materialLayerHeightMm) - SUPPORTED_LAYER_HEIGHT_MM) > 1e-6) {
    issues.push({
      key: "local_wasm_issue_layer_height",
      detail: String(state.materialLayerHeightMm),
    });
  }
  if (Math.abs(Number(state.spacer_thick) - 1.2) > 1e-6) {
    issues.push({ key: "local_wasm_issue_backing_thickness", detail: String(state.spacer_thick) });
  }
  if (state.structure_mode !== StructureMode.SINGLE_SIDED) {
    issues.push({ key: "local_wasm_issue_structure" });
  }
  if (state.modelSurfaceEnabled) issues.push({ key: "local_wasm_issue_model_surface" });
  if (state.enable_relief || state.model_enable) issues.push({ key: "local_wasm_issue_relief" });
  if (state.enable_outline) issues.push({ key: "local_wasm_issue_outline" });
  if (state.enable_cloisonne) issues.push({ key: "local_wasm_issue_cloisonne" });
  if (state.enable_coating) issues.push({ key: "local_wasm_issue_coating" });
  if (state.add_loop) issues.push({ key: "local_wasm_issue_loop" });
  if (state.enable_fridge_magnet || state.fridge_magnets.length > 0) {
    issues.push({ key: "local_wasm_issue_fridge_magnet" });
  }
  if (state.puzzleEnabled) issues.push({ key: "local_wasm_issue_puzzle" });
  if (state.largeFormatEnabled) issues.push({ key: "local_wasm_issue_large_format" });
  if (
    state.replacement_regions.length > 0 ||
    state.recipe_overrides.length > 0 ||
    state.free_color_set.size > 0 ||
    Object.keys(state.colorRemapMap).length > 0
  ) {
    issues.push({ key: "local_wasm_issue_edits" });
  }
  if (backingIndex != null && backingIndex < 0) {
    issues.push({ key: "local_wasm_issue_backing_missing", detail: backingName || "" });
  }
  if (!Number.isFinite(targetWidthMm) || !Number.isFinite(targetHeightMm) ||
      targetWidthMm < 10 || targetHeightMm < 10) {
    issues.push({ key: "local_wasm_issue_size" });
  } else if (state.aspectRatio != null && state.aspectRatio > 0) {
    const targetAspect = targetWidthMm / targetHeightMm;
    if (Math.abs(targetAspect - state.aspectRatio) / state.aspectRatio > 0.02) {
      issues.push({ key: "local_wasm_issue_aspect" });
    }
  }
  if (!device) {
    issues.push({ key: "local_wasm_issue_printer", detail: resolved.printerModel || "" });
  }
  if (!/^BambuStudio/i.test(resolved.slicerSoftware || "")) {
    issues.push({ key: "local_wasm_issue_slicer", detail: resolved.slicerSoftware || "" });
  }
  if (!embedded) {
    warnings.push({ key: "local_wasm_warning_materials_fetch" });
  }
  warnings.push({ key: "local_wasm_warning_pla" });

  return {
    available: issues.length === 0,
    issues,
    warnings,
    title: localSafeTitle(state.imageFile),
    targetWidthMm,
    targetHeightMm,
    meshWidth: mesh.width,
    meshHeight: mesh.height,
    pixelScaleMm: mesh.pixelScaleMm,
    materialDirectories,
    colorLayers,
    backingLayers: SUPPORTED_BACKING_LAYERS,
    layerHeightMm: Number.isFinite(layerHeightMm) ? layerHeightMm : SUPPORTED_LAYER_HEIGHT_MM,
    backingMm,
    quantizeColors,
    enableCleanup,
    autoDynamicRange,
    backingInfillDensityPercent,
    separateBacking,
    backingOutput,
    materialCount,
    colorMode: localColorModeForMaterialCount(materialCount),
    maxColorLayers,
    materialNames,
    backingIndex: backingIndex != null && backingIndex >= 0 ? backingIndex : null,
    backingName,
    printerModel: device?.printerModel ?? (resolved.printerModel || ""),
    slicerSoftware: resolved.slicerSoftware || "",
    nozzleSize: device?.nozzleSize ?? String(resolved.nozzleSize || "0.4"),
    buildPlateId: device?.buildPlateId ?? (resolved.buildPlateId || ""),
    machineUid: device?.machineUid ?? "",
    nozzleUid: device?.nozzleUid ?? "",
    buildPlateUid: device?.buildPlateUid ?? "",
    usesEmbeddedMaterials: Boolean(embedded),
  };
}

export interface LocalMaterialBundle {
  bytes: Uint8Array;
  filename: string;
  materialTypes: string[];
}

/**
 * Resolve the material archive once per batch. The archive depends on the
 * selected source, not on the individual image, so a multi-image run can reuse
 * the same bytes and let the pipeline worker keep its material/catalog cache.
 */
export async function buildLocalMaterialBundle(
  state: ConverterState,
  materialDirectories: string[],
): Promise<LocalMaterialBundle> {
  const embedded = boundProjectResources(state).materials;
  if (!embedded) {
    return buildSelectedMaterialArchive(state);
  }
  const bytes = new Uint8Array(await embedded.arrayBuffer());
  const materialTypes: string[] = [];
  try {
    const files = unzipSync(bytes);
    const decoder = new TextDecoder();
    for (const directory of materialDirectories) {
      const candidates = [
        `materials/${directory}/material.json`,
        `${directory}/material.json`,
      ];
      const path = candidates.find((candidate) => files[candidate]);
      if (!path) {
        materialTypes.push("");
        continue;
      }
      try {
        const material = JSON.parse(decoder.decode(files[path])) as {
          material_type?: string;
        };
        materialTypes.push(material.material_type || "");
      } catch {
        materialTypes.push("");
      }
    }
  } catch {
    return { bytes, filename: embedded.name, materialTypes: [] };
  }
  return { bytes, filename: embedded.name, materialTypes };
}

/** Combine one validated per-image plan with a material bundle. */
export function buildLocalWasmInputForPlan(
  plan: LocalWasmPlan,
  image: File,
  materials: LocalMaterialBundle,
): LocalWasmInput {
  if (!plan.available || !plan.colorMode) {
    throw new Error(plan.issues[0]?.key || "local_wasm_issue_unavailable");
  }
  return {
    title: plan.title,
    image,
    materialsBytes: materials.bytes,
    materialsFilename: materials.filename,
    materialTypes: materials.materialTypes,
    materialDirectories: plan.materialDirectories,
    backingIndex: plan.backingIndex,
    targetWidthMm: plan.targetWidthMm,
    targetHeightMm: plan.targetHeightMm,
    meshWidth: plan.meshWidth,
    meshHeight: plan.meshHeight,
    pixelScaleMm: plan.pixelScaleMm,
    layerHeightMm: plan.layerHeightMm,
    colorLayers: plan.colorLayers,
    backingLayers: plan.backingLayers,
    colorMode: plan.colorMode,
    quantizeColors: plan.quantizeColors,
    enableCleanup: plan.enableCleanup,
    autoDynamicRange: plan.autoDynamicRange,
    backingInfillDensityPercent: plan.backingInfillDensityPercent,
    separateBacking: plan.separateBacking,
    backingOutput: plan.backingOutput,
    nozzleSizeMm: Number(plan.nozzleSize) || 0.4,
    machineUid: plan.machineUid,
    nozzleUid: plan.nozzleUid,
    buildPlateUid: plan.buildPlateUid,
  };
}

export async function buildLocalWasmInput(
  state: ConverterState,
  settings: SettingsState,
  pixelScaleMm = DEFAULT_PIXEL_MM,
): Promise<{ plan: LocalWasmPlan; input: LocalWasmInput }> {
  const plan = inspectLocalWasm(state, settings, pixelScaleMm);
  if (!plan.available || !state.imageFile || !plan.colorMode) {
    throw new Error(plan.issues[0]?.key || "local_wasm_issue_unavailable");
  }
  const materials = await buildLocalMaterialBundle(state, plan.materialDirectories);
  return {
    plan,
    input: buildLocalWasmInputForPlan(plan, state.imageFile, materials),
  };
}
