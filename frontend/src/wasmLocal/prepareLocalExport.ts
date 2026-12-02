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
import {
  boundProjectResources,
  resolveConverterSettings,
} from "../stores/converter/project";
import { resolveColorMatchingWeights } from "../stores/converter/sources";
import type { LocalWasmInput } from "./localExport";
import {
  LOCAL_MAX_COLOR_LAYERS,
  clampLocalQuantizeColors,
  localColorModeForMaterialCount,
  localMaxColorLayers,
  localSupportsMaterialCount,
  localSupportsQuantizeColors,
  normalizeLocalBackingInfillDensityPercent,
  normalizeLocalBackingOutput,
  type LocalBackingOutput,
} from "./localCapabilities";
import { localSlicerId, resolveLocalDevice } from "./localDevices";
import { buildSelectedMaterialArchive } from "./localMaterials";
import {
  loadLocalLutRuntime as loadLocalLutRuntimeFromBridge,
} from "./localLutBridge";
import {
  localLutChannelCount,
  localLutColorLayers,
  localLutSupportsColorMode,
  type LocalLutRuntime,
} from "./localLutTypes";
import { getLocalLutFile } from "./localLutStorage";
import { getLocal3mfTemplate, type Local3mfTemplateEntry } from "./localTemplateStorage";
import {
  LOCAL_HIGH_FIDELITY_PIXEL_MM,
  localHighFidelityPixelSize,
} from "./localScale";

const SUPPORTED_LAYER_HEIGHT_MM = 0.08;
const SUPPORTED_BACKING_LAYERS = 15;
const MIN_COLOR_LAYERS = 5;

export interface LocalWasmIssue {
  key: string;
  detail?: string;
}

export type LocalWasmSource = "material" | "local-lut";

export interface LocalLutPlan {
  id: string;
  name: string;
  format: string | null;
  rowCount: number | null;
  colorMode: string;
  slotNames: string[];
}

export interface LocalWasmPlan {
  available: boolean;
  issues: LocalWasmIssue[];
  warnings: LocalWasmIssue[];
  source: LocalWasmSource;
  localLut: LocalLutPlan | null;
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
  /** LUT-constrained quantization; only LUT sources apply it. */
  useLutConstrained: boolean;
  hueEnabled: boolean;
  /** Effective hue weight; 0 for material sources and LUT-constrained matching. */
  hueWeight: number;
  chromaGate: number;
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
  slicerId: string;
  slicerSoftware: string;
  printerId: string;
  deviceProfileId: string;
  nozzleSize: string;
  buildPlateId: string;
  machineUid: string;
  nozzleUid: string;
  buildPlateUid: string;
  custom3mfTemplateId: string | null;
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
  options: { allowBridgeFeatures?: boolean } = {},
): LocalWasmPlan {
  const allowBridgeFeatures = options.allowBridgeFeatures === true;
  const issues: LocalWasmIssue[] = [];
  const warnings: LocalWasmIssue[] = [];
  const resolved = resolveConverterSettings(state, settings);
  const slicerId = localSlicerId(resolved.slicerSoftware || "");
  const device = slicerId
    ? resolveLocalDevice(
        slicerId,
        resolved.printerModel || "",
        String(resolved.nozzleSize || ""),
        resolved.buildPlateId || "",
        resolved.buildPlateSelections,
      )
    : null;
  const targetWidthMm = Number(state.target_width_mm);
  const targetHeightMm = Number(state.target_height_mm);
  const mesh = localHighFidelityPixelSize(
    Number.isFinite(targetWidthMm) ? targetWidthMm : 0,
    Number.isFinite(targetHeightMm) ? targetHeightMm : 0,
  );
  const requestedColorLayers = Number(state.materialLayerCount);
  const source: LocalWasmSource =
    state.source_version === "legacy" &&
    (Boolean(state.localLutId) || state.projectLutFile !== null)
      ? "local-lut"
      : "material";
  const lutChannelCount =
    source === "local-lut" ? localLutChannelCount(state.color_mode) : null;
  const lutSupported =
    source === "local-lut" &&
    lutChannelCount !== null &&
    localLutSupportsColorMode(state.color_mode);
  const lutSlots =
    lutSupported && lutChannelCount !== null
      ? Array.from({ length: lutChannelCount }, (_value, index) => `Slot ${index + 1}`)
      : null;
  const localLut: LocalLutPlan | null =
    source === "local-lut"
      ? {
          id: state.localLutId || "project-lut",
          name: state.lut_name || state.projectLutFile?.name || "",
          format: state.projectLutFile
            ? state.projectLutFile.name.split(".").pop()?.toUpperCase() ?? null
            : null,
          rowCount: null,
          colorMode: state.color_mode,
          slotNames: lutSlots ?? [],
        }
      : null;
  const materialDirectories =
    source === "local-lut"
      ? (lutSlots ?? ["Slot 1", "Slot 2", "Slot 3", "Slot 4"]).map(
          (slot) =>
            `local-lut/${slot
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-+|-+$/g, "")}`,
        )
      : [...(state.selectedMaterialDirNames || [])];
  const materialCount = materialDirectories.length;
  const maxColorLayers =
    source === "local-lut"
      ? localLutColorLayers(state.color_mode)
      : localMaxColorLayers(materialCount) ?? LOCAL_MAX_COLOR_LAYERS;
  const colorLayers =
    source === "local-lut"
      ? localLutColorLayers(state.color_mode)
      : Number.isInteger(requestedColorLayers) &&
          requestedColorLayers >= MIN_COLOR_LAYERS &&
          requestedColorLayers <= maxColorLayers
        ? requestedColorLayers
        : MIN_COLOR_LAYERS;
  const layerHeightMm =
    source === "local-lut" ? SUPPORTED_LAYER_HEIGHT_MM : Number(state.materialLayerHeightMm);
  const backingMm = (colorLayers + SUPPORTED_BACKING_LAYERS) * SUPPORTED_LAYER_HEIGHT_MM;
  const requestedQuantizeColors = Number(state.quantize_colors);
  const quantizeColors = localSupportsQuantizeColors(requestedQuantizeColors)
    ? requestedQuantizeColors
    : clampLocalQuantizeColors(requestedQuantizeColors);
  const enableCleanup = state.enable_cleanup !== false;
  const autoDynamicRange = state.auto_dynamic_range === true;
  // Precision and hue only affect the LUT processor branch. LUT-constrained
  // matching disables hue protection exactly like LuminaImageProcessor, so the
  // worker receives a zero weight in that mode.
  const matchingWeights = resolveColorMatchingWeights(state);
  const useLutConstrained =
    source === "local-lut" && state.use_lut_constrained === true;
  const hueEnabled = source === "local-lut" && state.hue_enable === true;
  const hueWeight =
    source === "local-lut" && !useLutConstrained
      ? matchingWeights.hue_weight
      : 0;
  const chromaGate =
    source === "local-lut" ? matchingWeights.chroma_gate : 0;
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
  const backingName =
    source === "local-lut"
      ? lutSlots?.[0] ?? "Slot 1"
      : state.materialBackingMaterialDirName
        ? lastSegment(state.materialBackingMaterialDirName)
        : null;
  const backingIndex =
    source === "local-lut"
      ? 0
      : state.materialBackingMaterialDirName
        ? materialDirectories.indexOf(state.materialBackingMaterialDirName)
        : null;
  const embedded =
    source === "material" ? boundProjectResources(state).materials : null;

  if (!state.imageFile) {
    issues.push({ key: "local_wasm_issue_image" });
  } else if (isSvg(state.imageFile) && !allowBridgeFeatures) {
    issues.push({ key: "local_wasm_issue_svg" });
  }
  if (state.source_version === "material") {
    // Material-archive source: the existing validation stays unchanged.
  } else if (source === "local-lut") {
    if (!lutSlots) {
      issues.push({
        key: "local_wasm_issue_lut_mode",
        detail: state.color_mode || "",
      });
    }
  } else {
    issues.push({ key: "local_wasm_issue_source" });
  }
  if (source === "material" && !localSupportsMaterialCount(materialCount)) {
    issues.push({
      key: "local_wasm_issue_materials",
      detail: String(materialCount),
    });
  }
  if (!localSupportsQuantizeColors(requestedQuantizeColors)) {
    issues.push({ key: "local_wasm_issue_quantize", detail: String(state.quantize_colors) });
  }
  if (
    source === "material" &&
    (state.materialDynamicLayerCountEnabled ||
      !Number.isInteger(requestedColorLayers) ||
      requestedColorLayers < MIN_COLOR_LAYERS ||
      requestedColorLayers > maxColorLayers)
  ) {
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
  if (
    source === "material" &&
    Math.abs(Number(state.materialLayerHeightMm) - SUPPORTED_LAYER_HEIGHT_MM) > 1e-6
  ) {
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
  if (state.modelSurfaceEnabled && !allowBridgeFeatures) issues.push({ key: "local_wasm_issue_model_surface" });
  if (state.enable_relief || state.model_enable) {
    if (!allowBridgeFeatures || state.model_enable) issues.push({ key: "local_wasm_issue_relief" });
  }
  if (state.enable_outline && !allowBridgeFeatures) issues.push({ key: "local_wasm_issue_outline" });
  if (state.enable_cloisonne && !allowBridgeFeatures) issues.push({ key: "local_wasm_issue_cloisonne" });
  if (state.enable_coating && !allowBridgeFeatures) issues.push({ key: "local_wasm_issue_coating" });
  if (state.add_loop && !allowBridgeFeatures) issues.push({ key: "local_wasm_issue_loop" });
  if (
    !allowBridgeFeatures &&
    (state.enable_fridge_magnet || state.fridge_magnets.length > 0)
  ) {
    issues.push({ key: "local_wasm_issue_fridge_magnet" });
  }
  if (state.puzzleEnabled && !allowBridgeFeatures) issues.push({ key: "local_wasm_issue_puzzle" });
  if (state.largeFormatEnabled && !allowBridgeFeatures) issues.push({ key: "local_wasm_issue_large_format" });
  if (
    state.replacement_regions.length > 0 ||
    state.recipe_overrides.length > 0 ||
    state.free_color_set.size > 0 ||
    Object.keys(state.colorRemapMap).length > 0
  ) {
    issues.push({ key: "local_wasm_issue_edits" });
  }
  if (source === "material" && backingIndex != null && backingIndex < 0) {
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
  if (!slicerId) {
    issues.push({ key: "local_wasm_issue_slicer", detail: resolved.slicerSoftware || "" });
  } else if (!device) {
    issues.push({ key: "local_wasm_issue_printer", detail: resolved.printerModel || "" });
  }
  if (source === "material") {
    if (!embedded) {
      warnings.push({ key: "local_wasm_warning_materials_fetch" });
    }
    warnings.push({ key: "local_wasm_warning_pla" });
  } else {
    warnings.push({ key: "local_wasm_warning_lut_palette" });
  }

  return {
    available: issues.length === 0,
    issues,
    warnings,
    source,
    localLut,
    title: localSafeTitle(state.imageFile),
    targetWidthMm,
    targetHeightMm,
    meshWidth: mesh.width,
    meshHeight: mesh.height,
    pixelScaleMm: LOCAL_HIGH_FIDELITY_PIXEL_MM,
    materialDirectories,
    colorLayers,
    backingLayers: SUPPORTED_BACKING_LAYERS,
    layerHeightMm: Number.isFinite(layerHeightMm) ? layerHeightMm : SUPPORTED_LAYER_HEIGHT_MM,
    backingMm,
    quantizeColors,
    enableCleanup,
    autoDynamicRange,
    useLutConstrained,
    hueEnabled,
    hueWeight,
    chromaGate,
    backingInfillDensityPercent,
    separateBacking,
    backingOutput,
    materialCount,
    colorMode:
      source === "local-lut"
        ? (lutSupported ? state.color_mode : null)
        : localColorModeForMaterialCount(materialCount),
    maxColorLayers,
    materialNames,
    backingIndex: backingIndex != null && backingIndex >= 0 ? backingIndex : null,
    backingName,
    printerModel: device?.printerModel ?? (resolved.printerModel || ""),
    slicerId: slicerId ?? "",
    slicerSoftware: resolved.slicerSoftware || "",
    printerId: device?.printerModel ?? (resolved.printerModel || ""),
    deviceProfileId: device?.deviceProfileId ?? "",
    nozzleSize: device?.nozzleSize ?? String(resolved.nozzleSize || "0.4"),
    buildPlateId: device?.buildPlateId ?? (resolved.buildPlateId || ""),
    machineUid: device?.machineUid ?? "",
    nozzleUid: device?.nozzleUid ?? "",
    buildPlateUid: device?.buildPlateUid ?? "",
    custom3mfTemplateId: settings.custom3mfTemplateId ?? null,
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

/** Resolve the selected local LUT bytes without any backend request. */
export async function loadSelectedLocalLutFile(
  state: ConverterState,
): Promise<{ fileName: string; bytes: ArrayBuffer }> {
  const embedded = boundProjectResources(state).lut;
  if (embedded) {
    return { fileName: embedded.name, bytes: await embedded.arrayBuffer() };
  }
  if (!state.localLutId) {
    throw new Error("local_wasm_issue_lut_selection");
  }
  const stored = await getLocalLutFile(state.localLutId);
  if (!stored) {
    throw new Error("local_wasm_issue_lut_selection");
  }
  return { fileName: stored.entry.fileName, bytes: stored.bytes };
}

/** Resolve the selected local LUT bytes without any backend request. */
export async function loadLocalLutRuntime(
  state: ConverterState,
  plan: LocalWasmPlan,
): Promise<LocalLutRuntime> {
  const source = await loadSelectedLocalLutFile(state);
  try {
    return await loadLocalLutRuntimeFromBridge(source.fileName, source.bytes, {
      expectedColorMode: plan.colorMode ?? undefined,
    });
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error));
  }
}

/** Combine one validated per-image plan with a material bundle or local LUT. */
export function buildLocalWasmInputForPlan(
  plan: LocalWasmPlan,
  image: File,
  materials: LocalMaterialBundle,
  localLut: LocalLutRuntime | null = null,
  template: Local3mfTemplateEntry | null = null,
): LocalWasmInput {
  if (!plan.available || !plan.colorMode) {
    throw new Error(plan.issues[0]?.key || "local_wasm_issue_unavailable");
  }
  const lut = plan.source === "local-lut" ? localLut : null;
  if (plan.source === "local-lut" && !lut) {
    throw new Error("local_wasm_issue_lut_selection");
  }
  if (plan.custom3mfTemplateId && template?.id !== plan.custom3mfTemplateId) {
    throw new Error("local_wasm_issue_template_missing");
  }
  return {
    title: plan.title,
    image,
    source: plan.source,
    localLut: lut
      ? {
          name: lut.name,
          fileName: lut.fileName,
          handle: lut.handle,
          format: lut.format,
          colorMode: lut.colorMode,
          rowCount: lut.rowCount,
          layerCount: lut.layerCount,
          rgb: lut.rgb,
          stacks: lut.stacks,
          slotNames: lut.slotNames,
          slotColors: lut.slotColors,
          backingIndex: lut.backingIndex,
        }
      : null,
    materialsBytes: lut ? new Uint8Array() : materials.bytes,
    materialsFilename: lut ? "" : materials.filename,
    materialTypes: lut
      ? lut.slotNames.map(() => "PLA Basic")
      : materials.materialTypes,
    materialDirectories: plan.materialDirectories,
    backingIndex: lut ? lut.backingIndex : plan.backingIndex,
    targetWidthMm: plan.targetWidthMm,
    targetHeightMm: plan.targetHeightMm,
    layerHeightMm: plan.layerHeightMm,
    colorLayers: lut ? lut.layerCount : plan.colorLayers,
    backingLayers: plan.backingLayers,
    colorMode: lut ? lut.colorMode : plan.colorMode,
    quantizeColors: plan.quantizeColors,
    enableCleanup: plan.enableCleanup,
    autoDynamicRange: plan.autoDynamicRange,
    useLutConstrained: plan.useLutConstrained,
    hueEnabled: plan.hueEnabled,
    hueWeight: plan.hueWeight,
    chromaGate: plan.chromaGate,
    backingInfillDensityPercent: plan.backingInfillDensityPercent,
    separateBacking: plan.separateBacking,
    backingOutput: plan.backingOutput,
    nozzleSizeMm: Number(plan.nozzleSize) || 0.4,
    slicerId: plan.slicerId,
    printerId: plan.printerId,
    deviceProfileId: plan.deviceProfileId,
    buildPlateId: plan.buildPlateId,
    machineUid: plan.machineUid,
    nozzleUid: plan.nozzleUid,
    buildPlateUid: plan.buildPlateUid,
    custom3mfTemplateId: template?.id ?? null,
    custom3mfTemplate: template
      ? { ...template.settings, _lumina_template_slicer: template.slicer }
      : null,
  };
}

async function loadSelectedLocalTemplate(
  plan: LocalWasmPlan,
): Promise<Local3mfTemplateEntry | null> {
  if (!plan.custom3mfTemplateId) return null;
  const template = await getLocal3mfTemplate(plan.custom3mfTemplateId);
  if (!template) throw new Error("local_wasm_issue_template_missing");
  return template;
}

export async function buildLocalWasmInput(
  state: ConverterState,
  settings: SettingsState,
): Promise<{ plan: LocalWasmPlan; input: LocalWasmInput }> {
  const plan = inspectLocalWasm(state, settings);
  if (!plan.available || !state.imageFile || !plan.colorMode) {
    throw new Error(plan.issues[0]?.key || "local_wasm_issue_unavailable");
  }
  const template = await loadSelectedLocalTemplate(plan);
  if (plan.source === "local-lut") {
    const lut = await loadLocalLutRuntime(state, plan);
    const materials: LocalMaterialBundle = {
      bytes: new Uint8Array(),
      filename: "",
      materialTypes: lut.slotNames.map(() => "PLA Basic"),
    };
    return {
      plan,
      input: buildLocalWasmInputForPlan(
        plan, state.imageFile, materials, lut, template,
      ),
    };
  }
  const materials = await buildLocalMaterialBundle(state, plan.materialDirectories);
  return {
    plan,
    input: buildLocalWasmInputForPlan(
      plan, state.imageFile, materials, null, template,
    ),
  };
}
