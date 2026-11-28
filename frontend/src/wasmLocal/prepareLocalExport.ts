/*
 * Translate the current converter state into the browser-local worker input.
 * The local path is deliberately narrow: it covers the validated 4-colour
 * PLA stack and refuses modes whose geometry/metadata it does not reproduce.
 */

import { unzipSync, zipSync } from "fflate";
import { StructureMode } from "../api/types";
import type { ColorMode } from "../api/types";
import { listGradientCardMaterials } from "../api/extractor";
import type { SettingsState } from "../stores/settingsStore";
import type { ConverterState } from "../stores/converter/types";
import { boundProjectResources, resolveConverterSettings } from "../stores/converter/project";
import { localWasmMeshSize, type LocalWasmInput } from "./localExport";
import {
  localColorModeForMaterialCount,
  localMaxColorLayers,
  localSupportsMaterialCount,
} from "./localCapabilities";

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

function normalizedBambuId(printerModel: string): string {
  return printerModel.replace(/^bambu-(?!lab-)/, "bambu-lab-");
}

function machineUid(printerModel: string): string {
  return normalizedBambuId(printerModel).replace(/^bambu-lab-/, "bambu-lab:");
}

function buildPlateUid(buildPlateId: string): string {
  const value = buildPlateId || "textured-pei-plate";
  return `plate:${value.replace(/-plate$/, "")}`;
}

function isSvg(file: File): boolean {
  return file.type.toLowerCase() === "image/svg+xml" || /\.svg$/i.test(file.name);
}

function safeTitle(file: File | null): string {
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
      key: materialCount === 8
        ? "local_wasm_issue_materials_8"
        : "local_wasm_issue_materials",
      detail: String(materialCount),
    });
  }
  if (state.quantize_colors !== 48) {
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
  if (state.separate_backing || state.backingOutput === "separate_project") {
    issues.push({ key: "local_wasm_issue_separate_backing" });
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
  if (state.batchMode) issues.push({ key: "local_wasm_issue_batch" });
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
  if (!/^bambu-(?:lab-)?/.test(resolved.printerModel || "")) {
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
    title: safeTitle(state.imageFile),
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
    materialCount,
    colorMode: localColorModeForMaterialCount(materialCount),
    maxColorLayers,
    materialNames,
    backingIndex: backingIndex != null && backingIndex >= 0 ? backingIndex : null,
    backingName,
    printerModel: normalizedBambuId(resolved.printerModel || ""),
    slicerSoftware: resolved.slicerSoftware || "",
    nozzleSize: resolved.nozzleSize || "0.4",
    buildPlateId: resolved.buildPlateId || "",
    machineUid: machineUid(resolved.printerModel || ""),
    nozzleUid: `nozzle:${resolved.nozzleSize || "0.4"}mm`,
    buildPlateUid: buildPlateUid(resolved.buildPlateId || ""),
    usesEmbeddedMaterials: Boolean(embedded),
  };
}

async function buildSelectedMaterials(state: ConverterState): Promise<{
  bytes: Uint8Array;
  filename: string;
  materialTypes: string[];
}> {
  // Read the same saved-material JSON files the material picker already
  // exposes. This keeps the browser-local path independent of the
  // local-only library export endpoint (which rejects public origins).
  const response = await listGradientCardMaterials({ includeFileUrls: true });
  const byDirectory = new Map(
    (response.materials ?? []).map((item) => [item.directory_name, item]),
  );
  const directories = [...state.selectedMaterialDirNames];
  const materialTypes: string[] = new Array(directories.length).fill("");
  const entries: Record<string, Uint8Array> = {};
  await Promise.all(directories.map(async (directory, index) => {
    const item = byDirectory.get(directory);
    if (!item?.material_file_url || !item.stage_a_params_url) {
      throw new Error("local_wasm_issue_material_missing");
    }
    materialTypes[index] = item.material_type || "";
    const [materialResponse, stageResponse] = await Promise.all([
      fetch(item.material_file_url),
      fetch(item.stage_a_params_url),
    ]);
    if (!materialResponse.ok || !stageResponse.ok) {
      throw new Error("local_wasm_issue_material_fetch_failed");
    }
    entries[`materials/${directory}/material.json`] = new Uint8Array(
      await materialResponse.arrayBuffer(),
    );
    entries[`materials/${directory}/stage_A_parameters.json`] = new Uint8Array(
      await stageResponse.arrayBuffer(),
    );
  }));
  const exportedAt = new Date().toISOString();
  const encoder = new TextEncoder();
  entries["lumina_material_export.json"] = encoder.encode(JSON.stringify({
    schema_version: "1.0",
    kind: "lumina_material_export",
    exported_at: exportedAt,
    directory_names: directories,
    material_count: directories.length,
  }, null, 2));
  entries["lumina_material_bundle.json"] = encoder.encode(JSON.stringify({
    schema_version: "1.0",
    kind: "lumina_material_bundle",
    exported_at: exportedAt,
    material_count: directories.length,
    packages: [],
  }, null, 2));
  return {
    bytes: zipSync(entries, { level: 6 }),
    filename: `lumina_materials_${directories.length}.zip`,
    materialTypes,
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
  const colorMode = plan.colorMode;
  const embedded = boundProjectResources(state).materials;
  let materialsBytes: Uint8Array;
  let materialsFilename: string;
  let materialTypes: string[] = [];
  if (embedded) {
    materialsBytes = new Uint8Array(await embedded.arrayBuffer());
    materialsFilename = embedded.name;
    try {
      const files = unzipSync(materialsBytes);
      const decoder = new TextDecoder();
      for (const directory of plan.materialDirectories) {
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
      materialTypes = [];
    }
  } else {
    const exported = await buildSelectedMaterials(state);
    materialsBytes = exported.bytes;
    materialsFilename = exported.filename;
    materialTypes = exported.materialTypes;
  }
  return {
    plan,
    input: {
      title: plan.title,
      image: state.imageFile,
      materialsBytes,
      materialsFilename,
      materialTypes,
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
      colorMode,
      machineUid: plan.machineUid,
      nozzleUid: plan.nozzleUid,
      buildPlateUid: plan.buildPlateUid,
    },
  };
}
