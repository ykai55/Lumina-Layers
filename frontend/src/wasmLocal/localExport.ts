/*
 * Browser-local Production 3MF runner.
 *
 * This is the app-facing wrapper around the proven integration-app workers:
 * Pyodide builds the project catalog, Rust/WASM searches it, the mesh worker
 * builds the material layers, FatCat composes BambuStudio metadata, and
 * neroued writes the Production package.  No image, label map or mesh is sent
 * to the conversion backend.
 */

import {
  localCoarseBackingLayerHeightMm,
  normalizeLocalBackingInfillDensityPercent,
  type LocalBackingOutput,
} from "./localCapabilities";
import { LOCAL_HIGH_FIDELITY_PIXEL_MM } from "./localScale";

const PIPELINE_WORKER_URL = "/wasm-local/pipeline-worker.js";
const MESH_WORKER_URL = "/wasm-local/mesh-worker.js";
const RUN_TIMEOUT_MS = 15 * 60 * 1000;
const IDLE_TERMINATE_MS = 5 * 60 * 1000;

export interface LocalLutInput {
  name: string;
  fileName: string;
  handle: string;
  format: string;
  colorMode: string;
  rowCount: number;
  layerCount: number;
  rgb: Uint8Array;
  stacks: Int32Array;
  slotNames: string[];
  slotColors: string[];
  backingIndex: number;
}

export interface LocalWasmInput {
  title: string;
  image: File;
  source: "material" | "local-lut";
  localLut: LocalLutInput | null;
  materialsBytes: Uint8Array;
  materialsFilename: string;
  materialTypes: string[];
  materialDirectories: string[];
  backingIndex: number | null;
  targetWidthMm: number;
  targetHeightMm: number;
  layerHeightMm: number;
  colorLayers: number;
  backingLayers: number;
  colorMode: string;
  quantizeColors: number;
  enableCleanup: boolean;
  /** Compress the source L* range into the selected catalog's reachable range. */
  autoDynamicRange: boolean;
  /** LUT-constrained quantization; only LUT sources apply it. */
  useLutConstrained: boolean;
  /** Requested hue protection; the worker applies it only when not constrained. */
  hueEnabled: boolean;
  hueWeight: number;
  chromaGate: number;
  backingInfillDensityPercent: number;
  separateBacking: boolean;
  backingOutput: LocalBackingOutput;
  nozzleSizeMm: number;
  /** Canonical slicer identity selected in the local device panel. */
  slicerId: string;
  /** Lumina printer id used by the shared machine registry lookup. */
  printerId: string;
  /** Registry device profile id for the selected slicer/printer/nozzle. */
  deviceProfileId: string;
  /** Slicer-native build plate id from the registry. */
  buildPlateId: string;
  /** FatCat identity for diagnostics; resolved again by the shared adapter. */
  machineUid: string;
  nozzleUid: string;
  buildPlateUid: string;
  /** Selected browser-local template id; null uses the built-in project path. */
  custom3mfTemplateId: string | null;
  /** Template settings plus `_lumina_template_slicer`; null for built-in output. */
  custom3mfTemplate: Record<string, unknown> | null;
}

export interface LocalWasmProgress {
  text: string;
  phase: "prepare" | "catalog" | "mesh" | "metadata" | "write" | "done";
}

export interface LocalWasmFatCatSummary {
  projectKeys: number;
  customParts: number;
  wallMs: number | null;
  tower: { xMm: number; yMm: number; widthMm: number; depthMm: number } | null;
}

/** Material map, one RGBA pixel per mesh cell or per downsampled thumbnail cell. */
export interface LocalWasmPreview {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** One material map per colour layer, numbered from the bottom layer (`1`). */
export interface LocalWasmLayerPreview extends LocalWasmPreview {
  layer: number;
}

export interface LocalWasmCleanupStats {
  enabled: boolean;
  isolated: number;
  replaced: number;
  previewIsolated: number;
  previewReplaced: number;
  durationMs: number;
}

export type LocalProjectRole = "combined" | "model" | "backing";

export interface LocalWasmProjectSummary {
  role: LocalProjectRole;
  filename: string;
  bytes: number;
  production: boolean;
  writer: string;
  writerError: string | null;
  vertices: number;
  triangles: number;
  volume: number;
  allWatertight: boolean;
}

/**
 * Geometry the mesh worker already built for the result, in the same arrays it
 * validates and writes. The browser preview converts these into a GLB instead
 * of reading the 3MF archive again.
 */
export interface LocalViewerMesh {
  id: number;
  name: string;
  color: string;
  role: LocalProjectRole;
  positions: Float32Array;
  indices: Uint32Array;
  bbox: { min: [number, number, number]; max: [number, number, number] };
  vertexCount: number;
  triangleCount: number;
}

export interface LocalWasmResult {
  bytes: Uint8Array;
  sha256: string;
  filename: string;
  /** `zip` when separate backing produced two independent plate projects. */
  package: "3mf" | "zip";
  mimeType: string;
  /** One 3MF for a same-project run, or model + backing for a ZIP. */
  projects: LocalWasmProjectSummary[];
  /** Mesh-worker geometry for the in-browser 3D preview; not part of the file. */
  viewerMeshes: LocalViewerMesh[];
  /** Full-resolution top-layer material map, or null when it cannot be built. */
  preview: LocalWasmPreview | null;
  /** One compact map per colour layer, bottom to top. */
  layerPreviews: LocalWasmLayerPreview[];
  warnings: string[];
  stats: {
    production: boolean;
    writer: string;
    writerError: string | null;
    archiveBytes: number;
    vertices: number;
    triangles: number;
    volume: number;
    allWatertight: boolean;
    bbox: { min: [number, number, number]; max: [number, number, number] } | null;
    widthPx: number;
    heightPx: number;
    pixelScaleMm: number;
    layers: number;
    quantizeColors: number;
    cleanup: LocalWasmCleanupStats | null;
    catalogRows: number | null;
    catalogCacheHit: boolean | null;
    fatcat: LocalWasmFatCatSummary | null;
  };
  timings: {
    totalMs: number;
    pipelineMs: number | null;
    catalogMs: number | null;
    meshMs: number | null;
    writeMs: number | null;
    fatcatLoadMs: number | null;
    fatcatComposeMs: number | null;
  };
}

/** A color/label preview that stops before mesh building or 3MF writing. */
export interface LocalWasmPreviewResult {
  /** Full-resolution top-layer material map, or null when it cannot be built. */
  preview: LocalWasmPreview | null;
  /** One compact map per colour layer, bottom to top. */
  layerPreviews: LocalWasmLayerPreview[];
  warnings: string[];
  stats: {
    widthPx: number;
    heightPx: number;
    layers: number;
    quantizeColors: number;
    cleanup: LocalWasmCleanupStats | null;
    catalogRows: number | null;
    catalogCacheHit: boolean | null;
  };
  timings: {
    totalMs: number;
    pipelineMs: number | null;
    catalogMs: number | null;
  };
}

interface CatalogMaterialEntry {
  directory_name?: string;
  name?: string;
  estimated_rgb?: number[] | null;
}

/**
 * Mesh-cell labels are palette indices with ``-1`` for air. Older callers and
 * tests use ``Uint8Array``; the worker now transfers ``Int16Array`` so the
 * sentinel survives without wrapping to palette index 255.
 */
export type LocalLabelGrid = Uint8Array | Int16Array;

interface PipelinePayload {
  runId: string;
  paletteSource: string;
  meshShape: { width: number; height: number };
  meshLabels: LocalLabelGrid;
  meshRecipes: number[] | null;
  settings: {
    quantizeColors: number;
    minCap: number;
    maxCap: number;
    capCount: number;
    enableCleanup?: boolean;
  };
  targetCount?: number;
  cleanup?: {
    enabled: boolean;
    isolated: number;
    replaced: number;
    previewIsolated: number;
    previewReplaced: number;
    durationMs: number;
  } | null;
  catalog: {
    source: string;
    rows: number | null;
    cache_hit?: boolean;
    material_palette?: CatalogMaterialEntry[];
    material_palette_error?: string | null;
  };
  backingMaterial?: number | null;
  stage: { worker_total_ms?: number };
}

interface MeshStats {
  title: string;
  writer: string;
  production: boolean;
  writer_error: string | null;
  writer_meta: Record<string, unknown> | null;
  width: number;
  height: number;
  pixelScaleMm: number;
  layerHeightMm: number;
  layers: number;
  totalVertices: number;
  totalTriangles: number;
  totalVolume: number;
  allWatertight: boolean;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
  archiveBytes: number;
  package?: "3mf" | "zip";
  projects?: LocalWasmProjectSummary[];
}

interface MeshStage {
  build_ms?: number;
  mesh_ms?: number;
  validate_ms?: number;
  write3mf_ms?: number;
  worker_total_ms?: number;
}

interface MeshResultMessage {
  type: "mesh-result";
  runId: string;
  stats: MeshStats;
  archive: Uint8Array;
  meshes: LocalViewerMesh[];
  stage: MeshStage;
}

interface ProductionObject {
  part_id: number;
  material_index: number;
  name: string;
  color: string;
  bbox_min: [number, number, number];
  bbox_max: [number, number, number];
  center: [number, number, number];
  vertex_count: number;
  triangle_count: number;
  volume: number;
}

export interface ProductionMaterial {
  id: number;
  name: string;
  color: string;
}

export interface ProductionFacts {
  assembly_id: number;
  source_file: string;
  materials: ProductionMaterial[];
  objects: ProductionObject[];
  total_vertices: number;
  total_triangles: number;
  total_volume: number;
  bbox_min: [number, number, number];
  bbox_max: [number, number, number];
  layer_ranges: {
    model_index: number;
    ranges: Array<{
      min_z: number;
      max_z: number;
      use_default_extruder?: boolean;
      layer_height_mm?: number;
      infill_density_percent?: number;
    }>;
  };
}

interface FatCatPart {
  path: string;
  content?: string;
  content_base64?: string;
  media_type?: string;
  resource_role?: string;
}

interface FatCatResult {
  model_metadata?: {
    parts?: FatCatPart[];
    root_model?: { metadata?: Array<{ name: string; value: string }>; namespaces?: Array<{ prefix: string; uri: string }> };
  };
  parts?: FatCatPart[];
  root_model?: { metadata?: Array<{ name: string; value: string }>; namespaces?: Array<{ prefix: string; uri: string }> };
  settings?: { project_settings?: Record<string, string> };
  tower?: {
    available?: boolean;
    tower?: { x_mm: number; y_mm: number; width_mm: number; depth_mm: number };
  } | null;
  wall_ms?: number;
  load_ms?: number;
}

interface ActiveRunBase {
  runId: string;
  input: LocalWasmInput;
  title: string;
  startedAt: number;
  timeout: number;
  progress: (event: LocalWasmProgress) => void;
  reject: (error: Error) => void;
  pipeline: PipelinePayload | null;
  preview: LocalWasmPreview | null;
  layerPreviews: LocalWasmLayerPreview[];
  pipelineMs: number | null;
  warnings: string[];
  settled: boolean;
}

interface GenerateRun extends ActiveRunBase {
  mode: "generate";
  resolve: (result: LocalWasmResult) => void;
  fatcat: FatCatResult | null;
  fatcatError: string | null;
  meshMs: number | null;
  writeMs: number | null;
}

interface PreviewRun extends ActiveRunBase {
  mode: "preview";
  resolve: (result: LocalWasmPreviewResult) => void;
}

type ActiveRun = GenerateRun | PreviewRun;

let pipelineWorker: Worker | null = null;
let meshWorker: Worker | null = null;
let active: ActiveRun | null = null;
let lastImageKey: string | null = null;
let lastMaterialsKey: string | null = null;
let idleTimer: number | null = null;

interface PendingLutBridge {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timeout: number;
}

interface PendingLutOperation {
  resolve: (value: LocalLutOperationResponse) => void;
  reject: (error: Error) => void;
  timeout: number;
}

interface PendingTemplateImport {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timeout: number;
}

export interface LocalTemplateImportResponse {
  metadata: Record<string, unknown>;
  settings: Record<string, unknown>;
}

export interface LocalLutOperationFile {
  fileName: string;
  bytes: ArrayBuffer;
}

export interface LocalLutOperationResponse {
  result: Record<string, unknown>;
  fileBytes: Uint8Array | null;
}

const LUT_BRIDGE_TIMEOUT_MS = 5 * 60 * 1000;
const lutBridgeRequests = new Map<string, PendingLutBridge>();
const lutOperationRequests = new Map<string, PendingLutOperation>();
const templateImportRequests = new Map<string, PendingTemplateImport>();

function rejectLutBridgeRequests(error: Error): void {
  for (const pending of lutBridgeRequests.values()) {
    window.clearTimeout(pending.timeout);
    pending.reject(error);
  }
  lutBridgeRequests.clear();
  for (const pending of lutOperationRequests.values()) {
    window.clearTimeout(pending.timeout);
    pending.reject(error);
  }
  lutOperationRequests.clear();
  for (const pending of templateImportRequests.values()) {
    window.clearTimeout(pending.timeout);
    pending.reject(error);
  }
  templateImportRequests.clear();
}

function clearIdleTimer(): void {
  if (idleTimer != null) {
    window.clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function terminateWorkers(): void {
  rejectLutBridgeRequests(new Error("The local LUT worker stopped"));
  pipelineWorker?.terminate();
  meshWorker?.terminate();
  pipelineWorker = null;
  meshWorker = null;
  lastImageKey = null;
  lastMaterialsKey = null;
}

function scheduleIdleTermination(): void {
  clearIdleTimer();
  idleTimer = window.setTimeout(() => {
    idleTimer = null;
    if (!active) terminateWorkers();
  }, IDLE_TERMINATE_MS);
}

function now(): number {
  return performance.now();
}

function round(value: number, digits = 1): number {
  return Math.round(value * 10 ** digits) / 10 ** digits;
}

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) return "";
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sendProgress(run: ActiveRun, text: string, phase: LocalWasmProgress["phase"]): void {
  run.progress({ text, phase });
}

function fail(run: ActiveRun, error: unknown): void {
  if (run.settled) return;
  run.settled = true;
  clearTimeout(run.timeout);
  active = null;
  // Force the next run to resend the image/materials: a failure may have
  // happened after one was accepted and before the other was cached.
  lastImageKey = null;
  lastMaterialsKey = null;
  scheduleIdleTermination();
  run.reject(error instanceof Error ? error : new Error(String(error)));
}

/**
 * Four colors may still fall back to a core 3MF with a warning. A multi-color
 * file without Production metadata has no filament slot mapping, so 6+
 * materials fail closed instead of shipping an unvalidated file.
 */
export function localProductionFallbackError(
  materialCount: number,
  production: boolean,
): string | null {
  if (production || materialCount <= 4) return null;
  return `${materialCount}-color generation requires Production metadata; the core 3MF fallback is disabled.`;
}

function succeed(run: GenerateRun, message: MeshResultMessage, sha256: string): void {
  if (run.settled) return;
  const fallbackError = localProductionFallbackError(
    run.input.materialDirectories.length,
    message.stats.production,
  );
  if (fallbackError) {
    fail(run, new Error(fallbackError));
    return;
  }
  if (run.input.custom3mfTemplate && !message.stats.production) {
    fail(
      run,
      new Error(
        "The selected 3MF template requires Production metadata; the core 3MF fallback is disabled.",
      ),
    );
    return;
  }
  // A core package has no filament slots, so a standalone backing project
  // would not be a usable second plate. Fail closed instead of shipping it.
  if (run.input.backingOutput === "separate_project" && !message.stats.production) {
    fail(
      run,
      new Error(
        "Separate backing projects require Production metadata for both plate projects.",
      ),
    );
    return;
  }
  run.settled = true;
  clearTimeout(run.timeout);
  active = null;
  const stats = message.stats;
  const writerError = stats.writer_error;
  if (!stats.production) {
    run.warnings.push(
      writerError
        ? `Production metadata failed; a core 3MF was produced instead: ${writerError}`
        : "Production metadata was unavailable; a core 3MF was produced instead.",
    );
  }
  if (stats.allWatertight === false) {
    run.warnings.push("The mesh is not watertight; inspect it before printing.");
  }
  scheduleIdleTermination();
  const fatcat = run.fatcat;
  const projectKeys = fatcat?.settings?.project_settings
    ? Object.keys(fatcat.settings.project_settings).length
    : 0;
  const parts = fatcat?.model_metadata?.parts || fatcat?.parts || [];
  const tower = fatcat?.tower?.tower
    ? {
        xMm: fatcat.tower.tower.x_mm,
        yMm: fatcat.tower.tower.y_mm,
        widthMm: fatcat.tower.tower.width_mm,
        depthMm: fatcat.tower.tower.depth_mm,
      }
    : null;
  const packageKind = stats.package === "zip" ? "zip" : "3mf";
  const projects = stats.projects ?? [];
  if (packageKind === "zip") {
    for (const project of projects) {
      if (!project.production) {
        run.warnings.push(
          `${project.filename} has no Production metadata; the independent plate projects should be sliced with a Production build.`,
        );
      }
    }
  }
  run.resolve({
    bytes: message.archive,
    sha256,
    filename:
      packageKind === "zip"
        ? `${stats.title || run.title}-separate-backing${
            stats.production ? "-production" : ""
          }.zip`
        : `${stats.title || run.title}${stats.production ? "-production" : "-core"}.3mf`,
    package: packageKind,
    mimeType: packageKind === "zip" ? "application/zip" : "model/3mf",
    projects,
    viewerMeshes: Array.isArray(message.meshes) ? message.meshes : [],
    preview: run.preview,
    layerPreviews: run.layerPreviews,
    warnings: run.warnings,
    stats: {
      production: stats.production,
      writer: stats.writer,
      writerError,
      archiveBytes: stats.archiveBytes,
      vertices: stats.totalVertices,
      triangles: stats.totalTriangles,
      volume: round(stats.totalVolume, 3),
      allWatertight: stats.allWatertight,
      bbox: stats.bbox,
      widthPx: stats.width,
      heightPx: stats.height,
      pixelScaleMm: stats.pixelScaleMm,
      layers: stats.layers,
      quantizeColors: run.pipeline?.settings.quantizeColors ?? run.input.quantizeColors,
      cleanup: run.pipeline?.cleanup ?? null,
      catalogRows: run.pipeline?.catalog.rows ?? null,
      catalogCacheHit: run.pipeline?.catalog.cache_hit ?? null,
      fatcat: fatcat
        ? {
            projectKeys,
            customParts: parts.length,
            wallMs: fatcat.wall_ms ?? null,
            tower,
          }
        : null,
    },
    timings: {
      totalMs: round(now() - run.startedAt),
      pipelineMs: run.pipelineMs,
      catalogMs: run.pipeline?.stage.worker_total_ms ?? null,
      meshMs: run.meshMs,
      writeMs: run.writeMs,
      fatcatLoadMs: fatcat?.load_ms ?? null,
      fatcatComposeMs: fatcat?.wall_ms ?? null,
    },
  });
}

function meshMaterials(payload: PipelinePayload): Array<{ name: string; color: string }> {
  const palette = payload.catalog.material_palette;
  if (!Array.isArray(palette) || palette.length === 0) {
    throw new Error("Project catalog returned no material palette");
  }
  return palette.map((item, index) => {
    const rgb = item?.estimated_rgb;
    const color =
      Array.isArray(rgb) && rgb.length >= 3
        ? `#${rgb
            .slice(0, 3)
            .map((value) => Math.max(0, Math.min(255, Number(value))).toString(16).padStart(2, "0"))
            .join("")
            .toUpperCase()}`
        : "#FFFFFF";
    return {
      name: item?.name || item?.directory_name || `Material ${index + 1}`,
      color,
    };
  });
}

const PREVIEW_FALLBACK_RGB: readonly [number, number, number] = [255, 255, 255];

function previewRgb(entry: CatalogMaterialEntry | undefined): readonly [number, number, number] {
  const rgb = entry?.estimated_rgb;
  if (!Array.isArray(rgb) || rgb.length < 3) return PREVIEW_FALLBACK_RGB;
  const channels = [Number(rgb[0]), Number(rgb[1]), Number(rgb[2])];
  if (!channels.every(Number.isFinite)) return PREVIEW_FALLBACK_RGB;
  return [
    Math.max(0, Math.min(255, Math.round(channels[0]))),
    Math.max(0, Math.min(255, Math.round(channels[1]))),
    Math.max(0, Math.min(255, Math.round(channels[2]))),
  ];
}

/**
 * The pipeline data needed to paint material maps. Keeping this narrow lets
 * the layer-preview builder run without a worker or a full pipeline payload.
 */
export interface MaterialPreviewPayload {
  meshShape: { width: number; height: number };
  meshLabels: LocalLabelGrid;
  meshRecipes: ArrayLike<number> | null;
  catalog: { material_palette?: Array<{ estimated_rgb?: number[] | null }> | null };
}

/** Keep one thumbnail per layer in a few hundred KiB even for large prints. */
const LAYER_PREVIEW_MAX_EDGE = 300;

/**
 * Paint each mesh cell with the material of one colour layer. The labels are
 * target indices, and the recipes store one material index per target and
 * layer; both map directly to the catalog's user-ordered material palette.
 */
function paintMaterialLayer(
  payload: MaterialPreviewPayload,
  colorLayers: number,
  layerOffset: number,
  maxEdge = Number.POSITIVE_INFINITY,
  fallbackToBelow = false,
): LocalWasmPreview | null {
  const sourceWidth = Math.round(Number(payload.meshShape?.width));
  const sourceHeight = Math.round(Number(payload.meshShape?.height));
  const labels = payload.meshLabels;
  const recipes = payload.meshRecipes;
  const palette = payload.catalog.material_palette;
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    return null;
  }
  if (!(labels instanceof Uint8Array) && !(labels instanceof Int16Array)) return null;
  if (labels.length !== sourceWidth * sourceHeight) return null;
  if (!Number.isInteger(colorLayers) || colorLayers <= 0) return null;
  if (!Number.isInteger(layerOffset) || layerOffset < 0 || layerOffset >= colorLayers) return null;
  if (!recipes || recipes.length === 0) return null;
  if (!Array.isArray(palette) || palette.length === 0) return null;
  const colors = palette.map(previewRgb);
  const scale = Number.isFinite(maxEdge) && maxEdge > 0
    ? Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight))
    : 1;
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(
      sourceHeight - 1,
      Math.floor(((y + 0.5) * sourceHeight) / height),
    );
    const sourceRow = sourceY * sourceWidth;
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(
        sourceWidth - 1,
        Math.floor(((x + 0.5) * sourceWidth) / width),
      );
      const label = labels[sourceRow + sourceX];
      const offset = (y * width + x) * 4;
      if (label < 0) {
        // Air cells have no material. Leave RGB at zero and make the map
        // transparent instead of painting palette index 0.
        continue;
      }
      const recipeIndex = label * colorLayers + layerOffset;
      let material = recipeIndex >= 0 && recipeIndex < recipes.length ? recipes[recipeIndex] : -1;
      if (fallbackToBelow) {
        // A top-layer map can land on an Air recipe member (for example the
        // 5-Color Extended air-padded rows); use the nearest real material
        // below it instead of painting a transparent hole.
        for (let probe = layerOffset - 1; probe >= 0 && material < 0; probe -= 1) {
          material = recipes[label * colorLayers + probe];
        }
      }
      if (!Number.isInteger(material) || material < 0) {
        // Air has no material; leave the cell transparent instead of painting
        // a palette colour.
        continue;
      }
      const color = material < colors.length ? colors[material] : PREVIEW_FALLBACK_RGB;
      rgba[offset] = color[0];
      rgba[offset + 1] = color[1];
      rgba[offset + 2] = color[2];
      rgba[offset + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function buildMaterialPreview(
  payload: MaterialPreviewPayload,
  colorLayers: number,
): LocalWasmPreview | null {
  return paintMaterialLayer(
    payload,
    colorLayers,
    colorLayers - 1,
    Number.POSITIVE_INFINITY,
    true,
  );
}

/**
 * Build one small material map per colour layer, bottom to top. Every entry is
 * downsampled to `LAYER_PREVIEW_MAX_EDGE`; the full-resolution top-layer map
 * stays in `preview`. Any structural problem returns an empty list and leaves
 * the top-layer preview as the only 2D map.
 */
export function buildMaterialLayerPreviews(
  payload: MaterialPreviewPayload,
  colorLayers: number,
): LocalWasmLayerPreview[] {
  if (!Number.isInteger(colorLayers) || colorLayers <= 0) return [];
  const previews: LocalWasmLayerPreview[] = [];
  for (let layer = 1; layer <= colorLayers; layer += 1) {
    const preview = paintMaterialLayer(
      payload,
      colorLayers,
      layer - 1,
      LAYER_PREVIEW_MAX_EDGE,
    );
    if (!preview) return [];
    previews.push({
      layer,
      width: preview.width,
      height: preview.height,
      rgba: preview.rgba,
    });
  }
  return previews;
}

function fatcatMaterialType(raw: string | undefined): string {
  const value = (raw || "").trim();
  if (!value) return "PLA Basic";
  const upper = value.toUpperCase();
  if (upper === "PLA") return "PLA Basic";
  if (upper === "PETG") return "PETG Basic";
  if (upper === "ABS") return "ABS";
  if (upper === "ASA") return "ASA";
  if (upper === "TPU") return "TPU";
  return value;
}

/**
 * FatCat writes one filament_settings_id per source material, so duplicate
 * display names would produce duplicate slot identities. Keep the palette
 * order and make every duplicate unambiguous with its 1-based slot.
 */
function uniqueSourceMaterialNames(materials: ProductionMaterial[]): string[] {
  const counts = new Map<string, number>();
  for (const material of materials) {
    counts.set(material.name, (counts.get(material.name) ?? 0) + 1);
  }
  return materials.map((material, index) =>
    (counts.get(material.name) ?? 0) > 1
      ? `${material.name} (slot ${index + 1})`
      : material.name);
}

/**
 * Worker settings that depend on the local plan. Both `config.settings` and
 * `config.project.settings` use the same values so the catalog run and the
 * saved project metadata cannot disagree.
 */
export function localPipelineSettings(input: LocalWasmInput): {
  quantizeColors: number;
  minLayerCount: number;
  maxLayerCount: number;
  colorLayers: number;
  colorMode: string;
  layerHeightMm: number;
  enableCleanup: boolean;
  autoDynamicRange: boolean;
  useLutConstrained: boolean;
  hueWeight: number;
  chromaGate: number;
} {
  return {
    quantizeColors: input.quantizeColors,
    minLayerCount: input.colorLayers,
    maxLayerCount: input.colorLayers,
    colorLayers: input.colorLayers,
    colorMode: input.colorMode,
    layerHeightMm: input.layerHeightMm,
    enableCleanup: input.enableCleanup,
    autoDynamicRange: input.autoDynamicRange,
    useLutConstrained: input.source === "local-lut" && input.useLutConstrained,
    hueWeight: input.source === "local-lut" ? input.hueWeight : 0,
    chromaGate: input.source === "local-lut" ? input.chromaGate : 0,
  };
}

/** Provenance written into the Production 3MF as `Metadata/lumina_local_generation.json`. */
export function buildLocalGenerationConfig(
  input: LocalWasmInput,
  quantizeColors = input.quantizeColors,
  projectRole: LocalProjectRole = "combined",
): {
  schema: "lumina-local-generation-v1";
  project_role: LocalProjectRole;
  separate_backing: boolean;
  backing_output: LocalBackingOutput;
  quantize_colors: number;
  enable_cleanup: boolean;
  auto_dynamic_range: boolean;
  color_layers: number;
  backing_layers: number;
  backing_infill_density_percent: number;
  layer_height_mm: number;
  material_count: number;
  custom_3mf_template_id: string | null;
  local_lut: {
    name: string;
    file_name: string;
    format: string;
    color_mode: string;
    row_count: number;
    layer_count: number;
  } | null;
} {
  return {
    schema: "lumina-local-generation-v1",
    project_role: projectRole,
    separate_backing: input.separateBacking,
    backing_output: input.backingOutput,
    quantize_colors: quantizeColors,
    enable_cleanup: input.enableCleanup,
    auto_dynamic_range: input.autoDynamicRange,
    color_layers: input.colorLayers,
    backing_layers: input.backingLayers,
    backing_infill_density_percent: normalizeLocalBackingInfillDensityPercent(
      input.backingInfillDensityPercent,
    ),
    layer_height_mm: input.layerHeightMm,
    material_count: input.materialDirectories.length,
    custom_3mf_template_id: input.custom3mfTemplateId,
    local_lut: input.localLut
      ? {
          name: input.localLut.name,
          file_name: input.localLut.fileName,
          format: input.localLut.format,
          color_mode: input.localLut.colorMode,
          row_count: input.localLut.rowCount,
          layer_count: input.localLut.layerCount,
        }
      : null,
  };
}

/**
 * Mirrors `PrinterConfig.VIEWING_SURFACE_SOLID_DEPTH_MM`. The local mesh prints
 * the colour stack on the build plate with the backing above it, so every
 * local object exposes its viewing surface as the slicer's "down" face.
 */
const VIEWING_SURFACE_SOLID_DEPTH_MM = 3.0;

type LayerRange = ProductionFacts["layer_ranges"]["ranges"][number];
type LayerRangeOptions = Omit<LayerRange, "min_z" | "max_z">;

/**
 * Keep the viewing side solid while the global sparse-infill density still
 * records the requested value. The backend adds the same 100-percent ranges
 * next to each viewing surface; for the 1.2 mm local backing the protected
 * range covers the whole object, so the sliced result stays solid.
 */
function buildLocalLayerRanges(
  layerRanges: ProductionFacts["layer_ranges"],
  colorHeightMm: number,
  backingHeightMm: number,
  backingInfillDensityPercent: number,
): ProductionFacts["layer_ranges"] {
  if (backingInfillDensityPercent >= 100) return layerRanges;

  const protectedDepthMm = Math.min(backingHeightMm, VIEWING_SURFACE_SOLID_DEPTH_MM);
  if (protectedDepthMm <= 0) return layerRanges;
  const overrides: Array<{
    min_z: number;
    max_z: number;
    options: LayerRangeOptions;
  }> = layerRanges.ranges.map((range) => ({
    min_z: range.min_z,
    max_z: range.max_z,
    options: {
      ...(range.use_default_extruder === undefined
        ? {}
        : { use_default_extruder: range.use_default_extruder }),
      ...(range.layer_height_mm === undefined
        ? {}
        : { layer_height_mm: range.layer_height_mm }),
      ...(range.infill_density_percent === undefined
        ? {}
        : { infill_density_percent: range.infill_density_percent }),
    },
  }));
  overrides.push({
    min_z: 0,
    max_z: colorHeightMm + protectedDepthMm,
    options: { infill_density_percent: 100 },
  });

  const boundaries = [
    ...new Set(
      overrides.flatMap((override) => [override.min_z, override.max_z]),
    ),
  ].sort((a, b) => a - b);
  const merged: LayerRange[] = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const minZ = boundaries[index];
    const maxZ = boundaries[index + 1];
    if (maxZ <= minZ + 1e-9) continue;
    const options: LayerRangeOptions = {};
    for (const override of overrides) {
      if (minZ >= override.min_z - 1e-9 && maxZ <= override.max_z + 1e-9) {
        Object.assign(options, override.options);
      }
    }
    if (Object.keys(options).length === 0) continue;
    const previous = merged[merged.length - 1];
    if (
      previous &&
      Math.abs(previous.max_z - minZ) <= 1e-9 &&
      previous.use_default_extruder === options.use_default_extruder &&
      previous.layer_height_mm === options.layer_height_mm &&
      previous.infill_density_percent === options.infill_density_percent
    ) {
      previous.max_z = maxZ;
      continue;
    }
    merged.push({ min_z: minZ, max_z: maxZ, ...options });
  }
  return {
    model_index: layerRanges.model_index,
    ranges: merged,
  };
}

function buildProjectLayerRanges(
  facts: ProductionFacts,
  input: LocalWasmInput,
  projectRole: LocalProjectRole,
  backingInfillDensityPercent: number,
): ProductionFacts["layer_ranges"] {
  const modelIndex = facts.layer_ranges.model_index;
  if (projectRole === "combined") {
    return buildLocalLayerRanges(
      facts.layer_ranges,
      input.colorLayers * input.layerHeightMm,
      input.backingLayers * input.layerHeightMm,
      backingInfillDensityPercent,
    );
  }
  if (projectRole === "model") {
    // A standalone model project has no backing range. Pin the 0.08 mm colour
    // band explicitly, but never force the default extruder: every colour
    // layer must keep its own material.
    return {
      model_index: modelIndex,
      ranges: [{
        min_z: 0,
        max_z: input.colorLayers * input.layerHeightMm,
        layer_height_mm: input.layerHeightMm,
      }],
    };
  }
  const backingHeightMm = input.backingLayers * input.layerHeightMm;
  const coarseLayerHeightMm = localCoarseBackingLayerHeightMm(
    backingHeightMm,
    input.layerHeightMm,
    input.nozzleSizeMm,
  );
  const ranges: ProductionFacts["layer_ranges"]["ranges"] = coarseLayerHeightMm
    ? [{
        min_z: 0,
        max_z: backingHeightMm,
        use_default_extruder: true,
        layer_height_mm: coarseLayerHeightMm,
      }]
    : [];
  // A standalone backing starts at the build plate, so the protected solid
  // range covers its whole height while the global density keeps the request.
  return buildLocalLayerRanges(
    { model_index: modelIndex, ranges },
    0,
    backingHeightMm,
    backingInfillDensityPercent,
  );
}

export interface LocalProductionPlan {
  project_role: LocalProjectRole;
  process_settings: Record<string, string>;
  layer_height_mm: number;
  /** Full selected palette in palette order; unused slots still own a slot. */
  source_materials: Array<{ name: string; colour: string; material_type: string }>;
  plate_summary: { bbox_all: [number, number, number, number]; name: string };
  layer_ranges: ProductionFacts["layer_ranges"];
}

/**
 * Build the product-owned facts for one plate. FatCat target identity and the
 * project/model request are composed by the shared adapter in the pipeline
 * worker; this function only supplies geometry-backed ranges and the local
 * print policy.
 */
export function buildLocalProductionPlan(
  facts: ProductionFacts,
  input: LocalWasmInput,
  projectRole: LocalProjectRole = "combined",
): LocalProductionPlan {
  if (!Array.isArray(facts.materials) || facts.materials.length === 0) {
    throw new Error("Production facts did not include the selected material palette");
  }
  const sourceNames = uniqueSourceMaterialNames(facts.materials);
  const backingInfillDensityPercent = normalizeLocalBackingInfillDensityPercent(
    input.backingInfillDensityPercent,
  );
  // The model project has no backing, so its thin colour stack is solid. The
  // combined and backing projects record the requested backing density; the
  // 1.2 mm backing then adds a protected 100-percent range over its full
  // height, matching the existing local backing-infill behaviour.
  const projectDensityPercent =
    projectRole === "model" ? 100 : backingInfillDensityPercent;
  // The color band is five 0.08 mm layers. A palette can use a material only
  // in the bottom-most color layer; the profile's 0.2 mm first layer would
  // merge that layer into the one above it and the slicer drops the material
  // from the toolpath. Pin the first layer to the color layer height for every
  // local palette, including the four-color baseline.
  const processSettings: Record<string, string> = {
    initial_layer_height: String(input.layerHeightMm),
    initial_layer_print_height: String(input.layerHeightMm),
    sparse_infill_density: `${projectDensityPercent}%`,
    // Both BambuStudio and OrcaSlicer reject the template's default grid
    // pattern at 100 percent; the backend's solid-backing export uses zig-zag.
    ...(projectDensityPercent >= 100
      ? { sparse_infill_pattern: "zig-zag" }
      : {}),
  };
  const layerRanges = buildProjectLayerRanges(
    facts,
    input,
    projectRole,
    backingInfillDensityPercent,
  );
  return {
    project_role: projectRole,
    process_settings: processSettings,
    layer_height_mm: input.layerHeightMm,
    source_materials: facts.materials.map((material, index) => ({
      name: sourceNames[index],
      material_type: fatcatMaterialType(input.materialTypes[material.id]),
      colour: material.color,
    })),
    plate_summary: {
      bbox_all: [
        facts.bbox_min[0],
        facts.bbox_min[1],
        facts.bbox_max[0],
        facts.bbox_max[1],
      ],
      name: input.title,
    },
    layer_ranges: layerRanges,
  };
}

/**
 * Settle a preview-only run after the pipeline result: paint the material
 * maps and resolve without posting labels to the mesh worker or writing a
 * 3MF. The pipeline worker keeps its image/material/catalog caches for the
 * next generation run.
 */
function settlePreview(run: PreviewRun, payload: PipelinePayload): void {
  if (run.settled) return;
  run.pipeline = payload;
  run.pipelineMs = payload.stage?.worker_total_ms ?? round(now() - run.startedAt);
  const compatReason = !payload.meshRecipes || payload.meshRecipes.length === 0
    ? `Project catalog did not provide ${run.input.colorLayers}-layer recipes`
    : payload.catalog.source !== "project" && payload.catalog.source !== "lut"
      ? "Project catalog is unavailable"
      : null;
  if (compatReason) {
    fail(run, new Error(compatReason));
    return;
  }
  try {
    // A palette is required for both the top-layer map and the layer strip.
    meshMaterials(payload);
    run.preview = buildMaterialPreview(payload, run.input.colorLayers);
    run.layerPreviews = buildMaterialLayerPreviews(payload, run.input.colorLayers);
    if (!run.preview && run.layerPreviews.length === 0) {
      throw new Error("The pipeline returned no material preview");
    }
  } catch (error) {
    fail(run, error);
    return;
  }
  run.settled = true;
  clearTimeout(run.timeout);
  active = null;
  scheduleIdleTermination();
  run.resolve({
    preview: run.preview,
    layerPreviews: run.layerPreviews,
    warnings: run.warnings,
    stats: {
      widthPx: Math.max(0, Math.round(Number(payload.meshShape?.width) || 0)),
      heightPx: Math.max(0, Math.round(Number(payload.meshShape?.height) || 0)),
      layers: run.input.colorLayers,
      quantizeColors: payload.settings.quantizeColors ?? run.input.quantizeColors,
      cleanup: payload.cleanup ?? null,
      catalogRows: payload.catalog.rows ?? null,
      catalogCacheHit: payload.catalog.cache_hit ?? null,
    },
    timings: {
      totalMs: round(now() - run.startedAt),
      pipelineMs: run.pipelineMs,
      catalogMs: payload.stage.worker_total_ms ?? null,
    },
  });
}

function onPipelineMessage(event: MessageEvent): void {
  const message = event.data as Record<string, unknown> | null;
  if (!message) return;
  const type = String(message.type || "");
  if (type === "lut-result" || type === "lut-error") {
    const requestId = String(message.requestId || "");
    const pending = lutBridgeRequests.get(requestId);
    if (!pending) return;
    lutBridgeRequests.delete(requestId);
    window.clearTimeout(pending.timeout);
    if (type === "lut-error") {
      pending.reject(new Error(String(message.error || "pipeline worker LUT bridge failed")));
    } else {
      pending.resolve(
        (message.result && typeof message.result === "object"
          ? message.result
          : {}) as Record<string, unknown>,
      );
    }
    scheduleIdleTermination();
    return;
  }
  if (type === "lut-op-result" || type === "lut-op-error") {
    const requestId = String(message.requestId || "");
    const pending = lutOperationRequests.get(requestId);
    if (!pending) return;
    lutOperationRequests.delete(requestId);
    window.clearTimeout(pending.timeout);
    if (type === "lut-op-error") {
      pending.reject(new Error(String(message.error || "pipeline worker LUT operation failed")));
    } else {
      pending.resolve({
        result:
          message.result && typeof message.result === "object"
            ? (message.result as Record<string, unknown>)
            : {},
        fileBytes: message.fileBytes instanceof Uint8Array ? message.fileBytes : null,
      });
    }
    scheduleIdleTermination();
    return;
  }
  if (type === "template-import-result" || type === "template-import-error") {
    const requestId = String(message.requestId || "");
    const pending = templateImportRequests.get(requestId);
    if (!pending) return;
    templateImportRequests.delete(requestId);
    window.clearTimeout(pending.timeout);
    if (type === "template-import-error") {
      pending.reject(new Error(String(message.error || "3MF template import failed")));
    } else {
      pending.resolve(
        message.result && typeof message.result === "object"
          ? (message.result as Record<string, unknown>)
          : {},
      );
    }
    scheduleIdleTermination();
    return;
  }
  const run = active;
  if (!run) return;
  if (!message || message.runId !== run.runId) return;
  if (type === "progress") {
    sendProgress(run, String(message.text || ""), "catalog");
    return;
  }
  if (type === "error") {
    fail(run, new Error(String(message.error || "pipeline worker failed")));
    return;
  }
  if (type === "result") {
    const payload = message as unknown as PipelinePayload;
    if (run.mode === "preview") {
      settlePreview(run, payload);
      return;
    }
    run.pipeline = payload;
    run.pipelineMs = payload.stage?.worker_total_ms ?? round(now() - run.startedAt);
    const compatReason = !payload.meshRecipes || payload.meshRecipes.length === 0
      ? `Project catalog did not provide ${run.input.colorLayers}-layer recipes`
      : payload.catalog.source !== "project" && payload.catalog.source !== "lut"
        ? "Project catalog is unavailable"
        : null;
    if (compatReason) {
      fail(run, new Error(compatReason));
      return;
    }
    try {
      const materials = meshMaterials(payload);
      // Build the previews before the labels buffer is transferred to the mesh worker.
      run.preview = buildMaterialPreview(payload, run.input.colorLayers);
      run.layerPreviews = buildMaterialLayerPreviews(payload, run.input.colorLayers);
      const backingMaterial = payload.backingMaterial ?? run.input.backingIndex;
      if (backingMaterial == null) {
        throw new Error("Project catalog did not provide a backing material index");
      }
      sendProgress(
        run,
        `mesh: building ${run.input.materialDirectories.length}-material layers…`,
        "mesh",
      );
      meshWorker?.postMessage(
        {
          type: "mesh",
          runId: run.runId,
          title: run.input.title,
          width: payload.meshShape.width,
          height: payload.meshShape.height,
          labels: payload.meshLabels,
          paletteRecipes: payload.meshRecipes,
          targetCount: payload.targetCount ?? payload.settings.quantizeColors,
          materials,
          colorLayers: run.input.colorLayers,
          backingLayers: run.input.backingLayers,
          backingMaterial,
          separateBacking: run.input.separateBacking,
          backingOutput: run.input.backingOutput,
          pixelScaleMm: LOCAL_HIGH_FIDELITY_PIXEL_MM,
          layerHeightMm: run.input.layerHeightMm,
          writerMode: "auto",
          production: true,
        },
        [payload.meshLabels.buffer],
      );
    } catch (error) {
      fail(run, error);
    }
    return;
  }
  if (type === "fatcat-result") {
    if (run.mode !== "generate") return;
    const result = message.result as FatCatResult;
    const requestKey = String(message.requestKey || run.runId);
    const projectRole = (message.projectRole || "combined") as LocalProjectRole;
    if (projectRole === "combined") run.fatcat = result;
    const parts = result.model_metadata?.parts || result.parts || [];
    const rootModel = result.model_metadata?.root_model || result.root_model || {};
    const encoder = new TextEncoder();
    const customParts = parts.map((part) => ({
      path: part.path,
      data: part.content_base64
        ? base64ToBytes(part.content_base64)
        : encoder.encode(part.content || ""),
      contentType: part.media_type || "text/xml",
    }));
    // Keep the local generation inputs next to the FatCat metadata so the
    // produced 3MF remains self-describing after the browser session ends.
    const generationConfig = buildLocalGenerationConfig(
      run.input,
      run.pipeline?.settings.quantizeColors ?? run.input.quantizeColors,
      projectRole,
    );
    customParts.push({
      path: "Metadata/lumina_local_generation.json",
      data: encoder.encode(`${JSON.stringify(generationConfig, null, 2)}\n`),
      contentType: "application/json",
    });
    const projectSettings = result.settings?.project_settings || {};
    sendProgress(run, `metadata: ${Object.keys(projectSettings).length} project keys · ${customParts.length} parts`, "metadata");
    meshWorker?.postMessage(
      {
        type: "production-parts",
        runId: run.runId,
        requestKey,
        projectRole,
        customParts,
        rootModel,
        fatcat: {
          project_keys: Object.keys(projectSettings).length,
          tower: result.tower || null,
        },
      },
      customParts.map((part) => part.data.buffer),
    );
    return;
  }
  if (type === "fatcat-error") {
    if (run.mode !== "generate") return;
    const requestKey = String(message.requestKey || run.runId);
    run.fatcatError = String(message.error || "FatCat metadata failed");
    if (run.input.custom3mfTemplate) {
      // A user template must never fall back to a core 3MF: the file would
      // lose the printer/material settings the user selected.
      meshWorker?.postMessage({
        type: "production-skip",
        runId: run.runId,
        requestKey,
        error: run.fatcatError,
      });
      fail(run, new Error(run.fatcatError));
      return;
    }
    run.warnings.push(`Production metadata failed: ${run.fatcatError}`);
    sendProgress(
      run,
      run.input.materialDirectories.length > 4
        ? "metadata: FatCat failed; multi-color generation will stop…"
        : "metadata: FatCat failed; writing core 3MF fallback…",
      "metadata",
    );
    meshWorker?.postMessage({
      type: "production-skip",
      runId: run.runId,
      requestKey,
      error: run.fatcatError,
    });
  }
}

function onMeshMessage(event: MessageEvent): void {
  const run = active;
  if (!run) return;
  const message = event.data as Record<string, unknown> | null;
  if (!message || message.runId !== run.runId) return;
  if (run.mode !== "generate") return;
  const type = String(message.type || "");
  if (type === "mesh-progress") {
    sendProgress(run, String(message.text || ""), "write");
    return;
  }
  if (type === "mesh-error") {
    fail(run, new Error(String(message.error || "mesh worker failed")));
    return;
  }
  if (type === "production-request") {
    const facts = message.facts as ProductionFacts;
    const requestKey = String(message.requestKey || run.runId);
    const projectRole = (message.projectRole || "combined") as LocalProjectRole;
    sendProgress(
      run,
      projectRole === "combined"
        ? `metadata: composing ${run.input.slicerId} Production data…`
        : `metadata: composing ${projectRole} plate Production data…`,
      "metadata",
    );
    let plan: LocalProductionPlan;
    try {
      plan = buildLocalProductionPlan(facts, run.input, projectRole);
    } catch (error) {
      fail(run, error);
      return;
    }
    pipelineWorker?.postMessage({
      type: "fatcat",
      runId: run.runId,
      requestKey,
      projectRole,
      facts,
      plan,
      source: run.input.source,
      custom3mfTemplate: run.input.custom3mfTemplate,
      target: {
        slicerId: run.input.slicerId,
        printerId: run.input.printerId,
        deviceProfileId: run.input.deviceProfileId,
        buildPlateId: run.input.buildPlateId,
        nozzleSize: String(run.input.nozzleSizeMm),
      },
    });
    return;
  }
  if (type === "mesh-result") {
    const result = message as unknown as MeshResultMessage;
    if (!(result.archive instanceof Uint8Array) || result.archive.length !== result.stats.archiveBytes) {
      fail(run, new Error("Mesh worker returned a missing or truncated 3MF archive"));
      return;
    }
    run.meshMs = result.stage?.worker_total_ms ?? null;
    run.writeMs = result.stage?.write3mf_ms ?? null;
    sendProgress(run, "hashing and finishing…", "done");
    sha256Hex(result.archive)
      .then((sha256) => succeed(run, result, sha256))
      .catch((error) => fail(run, error));
  }
}

function wirePipelineWorker(): void {
  if (pipelineWorker) return;
  pipelineWorker = new Worker(PIPELINE_WORKER_URL);
  pipelineWorker.onmessage = onPipelineMessage;
  pipelineWorker.onerror = (event) => {
    const error = new Error(event.message || "pipeline worker failed to load");
    rejectLutBridgeRequests(error);
    if (active) fail(active, error);
  };
  lastImageKey = null;
  lastMaterialsKey = null;
}

function wireMeshWorker(): void {
  if (meshWorker) return;
  // The mesh worker is classic so Pyodide can initialize with importScripts;
  // its writer modules are loaded with dynamic import().
  meshWorker = new Worker(MESH_WORKER_URL);
  meshWorker.onmessage = onMeshMessage;
  meshWorker.onerror = (event) => {
    if (active) fail(active, new Error(event.message || "mesh worker failed to load"));
  };
}

function wireWorkers(): void {
  wirePipelineWorker();
  wireMeshWorker();
}

/**
 * Load one LUT through the shared Python manager in the pipeline worker.
 * The bytes and the returned RGB/recipe tables stay typed arrays; no LUT
 * table is serialized through JSON.
 */
export function requestLocalLutBridge(
  fileName: string,
  bytes: ArrayBuffer,
  requireRuntime: boolean,
): Promise<Record<string, unknown>> {
  clearIdleTimer();
  wirePipelineWorker();
  const worker = pipelineWorker;
  if (!worker) {
    return Promise.reject(new Error("Browser-local workers are unavailable"));
  }
  const requestId =
    globalThis.crypto?.randomUUID?.() ||
    `lut-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      lutBridgeRequests.delete(requestId);
      reject(new Error("The local LUT bridge timed out"));
      scheduleIdleTermination();
    }, LUT_BRIDGE_TIMEOUT_MS);
    lutBridgeRequests.set(requestId, { resolve, reject, timeout });
    worker.postMessage(
      { type: "lut", requestId, fileName, bytes, requireRuntime },
      [bytes],
    );
  });
}

/**
 * Parse one project 3MF into template metadata/settings in the pipeline worker.
 * The shared Python template parser reads the archive; nothing is written to
 * the desktop user-data directory.
 */
export function requestLocalTemplateImport(
  fileName: string,
  name: string,
  bytes: Uint8Array,
  slicerHint: string | null,
): Promise<LocalTemplateImportResponse> {
  clearIdleTimer();
  wirePipelineWorker();
  const worker = pipelineWorker;
  if (!worker) {
    return Promise.reject(new Error("Browser-local workers are unavailable"));
  }
  const requestId =
    globalThis.crypto?.randomUUID?.() ||
    `template-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return new Promise<LocalTemplateImportResponse>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      templateImportRequests.delete(requestId);
      reject(new Error("The local 3MF template import timed out"));
      scheduleIdleTermination();
    }, LUT_BRIDGE_TIMEOUT_MS);
    templateImportRequests.set(requestId, {
      resolve: (result) =>
        resolve({
          metadata: (result.metadata && typeof result.metadata === "object"
            ? result.metadata
            : {}) as Record<string, unknown>,
          settings: (result.settings && typeof result.settings === "object"
            ? result.settings
            : {}) as Record<string, unknown>,
        }),
      reject,
      timeout,
    });
    worker.postMessage(
      { type: "template-import", requestId, fileName, name, slicerHint, bytes },
      [bytes.buffer],
    );
  });
}

/** Run one shared-Python LUT management operation in the pipeline worker. */
export function requestLocalLutOperation(
  op:
    | "smoke"
    | "info"
    | "merge"
    | "compare"
    | "details"
    | "five-base"
    | "five-query"
    | "five-match"
    | "five-swatch",
  files: LocalLutOperationFile[],
  options: Record<string, unknown> = {},
): Promise<LocalLutOperationResponse> {
  clearIdleTimer();
  wirePipelineWorker();
  const worker = pipelineWorker;
  if (!worker) {
    return Promise.reject(new Error("Browser-local workers are unavailable"));
  }
  const requestId =
    globalThis.crypto?.randomUUID?.() ||
    `lut-op-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return new Promise<LocalLutOperationResponse>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      lutOperationRequests.delete(requestId);
      reject(new Error("The local LUT operation timed out"));
      scheduleIdleTermination();
    }, LUT_BRIDGE_TIMEOUT_MS);
    lutOperationRequests.set(requestId, { resolve, reject, timeout });
    worker.postMessage(
      { type: "lut-op", requestId, op, files, options },
      files.map((file) => file.bytes),
    );
  });
}

export function isLocalWasmRunning(): boolean {
  return active !== null;
}

export function cancelLocalWasm(): void {
  const run = active;
  if (!run) return;
  active = null;
  run.settled = true;
  clearTimeout(run.timeout);
  clearIdleTimer();
  terminateWorkers();
  run.reject(new Error("local_wasm_cancelled"));
}

/** Cancel only a preview run so a generation run is never interrupted. */
export function cancelLocalPreview(): void {
  if (active?.mode !== "preview") return;
  cancelLocalWasm();
}

interface ImageMaterialCache {
  imageKey: string;
  materialsKey: string;
  sendImage: boolean;
  sendMaterials: boolean;
}

function imageMaterialCache(input: LocalWasmInput): ImageMaterialCache {
  const imageKey = `${input.image.name}:${input.image.size}:${input.image.lastModified}`;
  const materialsKey =
    input.source === "local-lut"
      ? `lut:${input.localLut?.name ?? ""}:${input.localLut?.rowCount ?? 0}:${input.localLut?.stacks.length ?? 0}`
      : `${input.materialsFilename}:${input.materialsBytes.length}:${input.materialDirectories.join("|")}`;
  return {
    imageKey,
    materialsKey,
    sendImage: imageKey !== lastImageKey,
    sendMaterials: input.source !== "local-lut" && materialsKey !== lastMaterialsKey,
  };
}

/**
 * Start the pipeline worker with the project image and material archive. Both
 * preview and generation share this request, so a preview warms the image,
 * material and catalog caches that a later generation reuses.
 */
function postPipelineRun(
  worker: Worker,
  runId: string,
  input: LocalWasmInput,
  cache: ImageMaterialCache,
  imageBytes: ArrayBuffer,
  materialsBytes: Uint8Array | null,
): void {
  const transfer: Transferable[] = [];
  if (cache.sendImage) transfer.push(imageBytes);
  if (materialsBytes) transfer.push(materialsBytes.buffer);
  if (cache.sendImage) lastImageKey = cache.imageKey;
  if (cache.sendMaterials) lastMaterialsKey = cache.materialsKey;
  worker.postMessage(
    {
      type: "run",
      runId,
      mode: "lumina-local",
      config: {
        paletteSource: "browser",
        catalogSource: input.source === "local-lut" ? "lut" : "project",
        referenceAllowed: false,
        imageKey: cache.imageKey,
        imageMime: input.image.type || "image/png",
        imageBytes: cache.sendImage ? imageBytes : undefined,
        materialsKey: cache.materialsKey,
        materialsBytes: materialsBytes ? materialsBytes.buffer : undefined,
        selectedMaterialDirectories: input.materialDirectories,
        backingIndex: input.backingIndex,
        previewMaxWidth: 300,
        previewMaxHeight: 375,
        targetWidthMm: input.targetWidthMm,
        settings: localPipelineSettings(input),
        ...(input.source === "local-lut" && input.localLut
          ? {
              lutHandle: input.localLut.handle,
              lutRgb: input.localLut.rgb,
              lutStacks: input.localLut.stacks,
              lutSlotNames: input.localLut.slotNames,
              lutSlotColors: input.localLut.slotColors,
              lutColorMode: input.localLut.colorMode,
              lutName: input.localLut.name,
              lutBackingIndex: input.localLut.backingIndex,
              lutLayerCount: input.localLut.layerCount,
              lutRowCount: input.localLut.rowCount,
            }
          : {}),
        project: {
          name: input.title,
          colorMode: input.colorMode,
          settings: {
            ...localPipelineSettings(input),
            selectedMaterialDirectories: input.materialDirectories,
          },
        },
      },
    },
    transfer,
  );
}

export function generateLocalProduction3mf(
  input: LocalWasmInput,
  onProgress: (event: LocalWasmProgress) => void = () => {},
): Promise<LocalWasmResult> {
  if (active) {
    return Promise.reject(new Error("A browser-local generation is already running"));
  }
  clearIdleTimer();
  wireWorkers();
  if (!pipelineWorker || !meshWorker) {
    return Promise.reject(new Error("Browser-local workers are unavailable"));
  }
  const runId = globalThis.crypto?.randomUUID?.() || `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const cache = imageMaterialCache(input);
  return new Promise((resolve, reject) => {
    const run: GenerateRun = {
      mode: "generate",
      runId,
      input,
      title: input.title,
      startedAt: now(),
      timeout: 0,
      progress: onProgress,
      resolve,
      reject,
      pipeline: null,
      preview: null,
      layerPreviews: [],
      fatcat: null,
      fatcatError: null,
      pipelineMs: null,
      meshMs: null,
      writeMs: null,
      warnings: [],
      settled: false,
    };
    active = run;
    run.timeout = window.setTimeout(() => {
      fail(run, new Error(`Browser-local generation timed out after ${Math.round(RUN_TIMEOUT_MS / 1000)} s`));
    }, RUN_TIMEOUT_MS);
    sendProgress(
      run,
      input.source === "local-lut"
        ? "fetching image + local LUT…"
        : "fetching image + material archive…",
      "prepare",
    );
    void input.image.arrayBuffer().then((imageBytes) => {
      const materialsCopy = cache.sendMaterials ? input.materialsBytes.slice() : null;
      sendProgress(run, "starting Pyodide catalog + WASM search…", "catalog");
      postPipelineRun(pipelineWorker!, runId, input, cache, imageBytes, materialsCopy);
    }).catch((error) => fail(run, error));
  });
}

/**
 * Run only the color/label half of the local pipeline. It returns the same
 * material maps the result panel uses, but never creates the mesh worker,
 * builds geometry or writes a 3MF.
 */
export function generateLocalPreview(
  input: LocalWasmInput,
  onProgress: (event: LocalWasmProgress) => void = () => {},
): Promise<LocalWasmPreviewResult> {
  if (active) {
    return Promise.reject(new Error("A browser-local run is already in progress"));
  }
  clearIdleTimer();
  wirePipelineWorker();
  if (!pipelineWorker) {
    return Promise.reject(new Error("Browser-local pipeline worker is unavailable"));
  }
  const runId = globalThis.crypto?.randomUUID?.() || `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const cache = imageMaterialCache(input);
  return new Promise((resolve, reject) => {
    const run: PreviewRun = {
      mode: "preview",
      runId,
      input,
      title: input.title,
      startedAt: now(),
      timeout: 0,
      progress: onProgress,
      resolve,
      reject,
      pipeline: null,
      preview: null,
      layerPreviews: [],
      pipelineMs: null,
      warnings: [],
      settled: false,
    };
    active = run;
    run.timeout = window.setTimeout(() => {
      fail(run, new Error(`Browser-local preview timed out after ${Math.round(RUN_TIMEOUT_MS / 1000)} s`));
    }, RUN_TIMEOUT_MS);
    sendProgress(
      run,
      input.source === "local-lut"
        ? "fetching image + local LUT…"
        : "fetching image + material archive…",
      "prepare",
    );
    void input.image.arrayBuffer().then((imageBytes) => {
      const materialsCopy = cache.sendMaterials ? input.materialsBytes.slice() : null;
      sendProgress(run, "starting Pyodide catalog + WASM search…", "catalog");
      postPipelineRun(pipelineWorker!, runId, input, cache, imageBytes, materialsCopy);
    }).catch((error) => fail(run, error));
  });
}
