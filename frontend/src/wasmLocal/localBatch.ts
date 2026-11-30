/*
 * Browser-local batch planning and ZIP assembly.
 *
 * The local page reuses the converter's existing batch file list, but each
 * image runs sequentially through the same Pyodide/Rust worker pair. The
 * original single-image export stays untouched; this module only describes
 * what a batch run produces and how failures are reported.
 */

import { zipSync } from "fflate";
import type { ConverterState } from "../stores/converter/types";
import type { SettingsState } from "../stores/settingsStore";
import type {
  LocalWasmInput,
  LocalWasmProjectSummary,
  LocalWasmProgress,
  LocalWasmResult,
} from "./localExport";
import {
  inspectLocalWasm,
  localSafeTitle,
  type LocalWasmIssue,
  type LocalWasmPlan,
} from "./prepareLocalExport";
import { LOCAL_HIGH_FIDELITY_PIXEL_MM } from "./localScale";

export interface LocalBatchFilePlan {
  index: number;
  file: File;
  /** Unique, filesystem-safe title used for the request and output name. */
  title: string;
  available: boolean;
  issues: LocalWasmIssue[];
  plan: LocalWasmPlan;
}

export interface LocalBatchPlan {
  files: LocalBatchFilePlan[];
  availableCount: number;
}

export type LocalBatchOutcomeStatus = "success" | "failed" | "skipped" | "cancelled";

export interface LocalBatchOutput {
  bytes: Uint8Array;
  filename: string;
  sha256: string;
  package: "3mf" | "zip";
  production: boolean;
  projects: LocalWasmProjectSummary[];
  warnings: string[];
  materialCount: number;
  colorLayers: number;
  separateBacking: boolean;
  backingOutput: string;
}

export interface LocalBatchOutcome {
  file: LocalBatchFilePlan;
  status: LocalBatchOutcomeStatus;
  output?: LocalBatchOutput;
  error?: string;
  issues?: LocalWasmIssue[];
  durationMs?: number;
}

export interface LocalBatchManifestProject {
  role: string;
  filename: string;
  bytes: number;
  production: boolean;
}

export interface LocalBatchManifestFile {
  source: string;
  title: string;
  status: LocalBatchOutcomeStatus;
  output: string | null;
  package: "3mf" | "zip" | null;
  production: boolean;
  bytes: number | null;
  sha256: string | null;
  material_count: number;
  color_layers: number;
  separate_backing: boolean;
  backing_output: string;
  projects: LocalBatchManifestProject[];
  duration_ms: number | null;
  error: string | null;
  issues: LocalWasmIssue[];
  warnings: string[];
}

export interface LocalBatchManifest {
  schema: "lumina-local-batch-v1";
  created_at: string;
  cancelled: boolean;
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    skipped: number;
    cancelled: number;
  };
  settings: {
    pixel_scale_mm: number;
    material_count: number;
    material_directories: string[];
    color_layers: number;
    layer_height_mm: number;
    quantize_colors: number;
    enable_cleanup: boolean;
    auto_dynamic_range: boolean;
    use_lut_constrained: boolean;
    hue_enable: boolean;
    hue_weight: number;
    chroma_gate: number;
    backing_infill_density_percent: number;
    separate_backing: boolean;
    backing_output: string;
    backing_index: number | null;
    printer_model: string;
    nozzle_size_mm: number;
    build_plate_id: string;
  };
  files: LocalBatchManifestFile[];
}

export interface LocalBatchArchive {
  bytes: Uint8Array;
  filename: string;
  manifest: LocalBatchManifest;
  entryNames: string[];
  /** The same entries packed into `bytes`, keyed by their archive name. */
  entries: Record<string, Uint8Array>;
}

export interface LocalBatchRunDeps {
  buildInput: (file: LocalBatchFilePlan) => Promise<LocalWasmInput>;
  generate: (
    input: LocalWasmInput,
    onProgress: (event: LocalWasmProgress) => void,
  ) => Promise<LocalWasmResult>;
  onUpdate?: (index: number, update: LocalBatchFileUpdate) => void;
  isCancelled?: () => boolean;
  now?: () => number;
}

export interface LocalBatchFileUpdate {
  status?: "running";
  progress?: string | null;
}

export interface LocalBatchRunResult {
  outcomes: LocalBatchOutcome[];
  cancelled: boolean;
  durationMs: number;
}

function uniqueTitle(base: string, used: Set<string>): string {
  let title = base;
  let suffix = 2;
  while (used.has(title.toLowerCase())) {
    title = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(title.toLowerCase());
  return title;
}

/**
 * Plan every file in the existing batch list against one converter snapshot.
 * Each image shares the current materials and settings; only the image and its
 * safe title differ. An unsupported image stays in the plan and is reported,
 * so a batch with one bad file still produces the other images.
 */
export function planLocalBatch(
  state: ConverterState,
  settings: SettingsState,
): LocalBatchPlan {
  const usedTitles = new Set<string>();
  const files = state.batchFiles.map((file, index) => {
    const title = uniqueTitle(localSafeTitle(file), usedTitles);
    const plan = inspectLocalWasm(
      { ...state, imageFile: file, aspectRatio: null },
      settings,
    );
    return {
      index,
      file,
      title,
      available: plan.available,
      issues: plan.issues,
      plan: { ...plan, title },
    };
  });
  return {
    files,
    availableCount: files.filter((item) => item.available).length,
  };
}

/** Stable identity for the current batch inputs and shared plan settings. */
export function localBatchPlanSignature(plan: LocalBatchPlan): string {
  const first = plan.files[0]?.plan;
  return JSON.stringify([
    plan.files.map((item) => [
      item.file.name,
      item.file.size,
      item.file.lastModified,
      item.title,
    ]),
    first
      ? [
          first.targetWidthMm,
          first.targetHeightMm,
          first.source,
          first.localLut?.id ?? "",
          first.localLut?.colorMode ?? "",
          first.meshWidth,
          first.meshHeight,
          first.pixelScaleMm,
          first.colorLayers,
          first.backingLayers,
          first.layerHeightMm,
          first.quantizeColors,
          first.enableCleanup,
          first.autoDynamicRange,
          first.useLutConstrained,
          first.hueEnabled,
          first.hueWeight,
          first.chromaGate,
          first.backingInfillDensityPercent,
          first.separateBacking,
          first.backingOutput,
          first.backingIndex,
          first.materialDirectories,
          first.printerModel,
          first.nozzleSize,
          first.buildPlateId,
          first.custom3mfTemplateId,
        ]
      : null,
  ]);
}

function outputFromResult(result: LocalWasmResult, input: LocalWasmInput): LocalBatchOutput {
  return {
    bytes: result.bytes,
    filename: result.filename,
    sha256: result.sha256,
    package: result.package,
    production: result.stats.production,
    projects: result.projects,
    warnings: result.warnings,
    materialCount: input.materialDirectories.length,
    colorLayers: input.colorLayers,
    separateBacking: input.separateBacking,
    backingOutput: input.backingOutput,
  };
}

/**
 * Run the planned files one after another on the shared worker pair. A failed
 * image does not stop the queue; cancellation stops before the next file and
 * marks the current and remaining files.
 */
export async function runLocalBatchPlan(
  plan: LocalBatchPlan,
  deps: LocalBatchRunDeps,
): Promise<LocalBatchRunResult> {
  const now = deps.now ?? (() => performance.now());
  const startedAt = now();
  const outcomes: LocalBatchOutcome[] = [];
  let cancelled = false;

  for (const file of plan.files) {
    if (cancelled || deps.isCancelled?.()) {
      cancelled = true;
      outcomes.push({ file, status: "cancelled" });
      continue;
    }
    if (!file.available) {
      outcomes.push({ file, status: "skipped", issues: file.issues });
      continue;
    }
    const fileStartedAt = now();
    deps.onUpdate?.(file.index, { status: "running", progress: null });
    try {
      const input = await deps.buildInput(file);
      const result = await deps.generate(input, (event) => {
        deps.onUpdate?.(file.index, { progress: event.text });
      });
      outcomes.push({
        file,
        status: "success",
        output: outputFromResult(result, input),
        durationMs: now() - fileStartedAt,
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (cancelled || message === "local_wasm_cancelled" || deps.isCancelled?.()) {
        cancelled = true;
        outcomes.push({
          file,
          status: "cancelled",
          error: message,
          durationMs: now() - fileStartedAt,
        });
        continue;
      }
      outcomes.push({
        file,
        status: "failed",
        error: message,
        durationMs: now() - fileStartedAt,
      });
    }
  }

  return {
    outcomes,
    cancelled,
    durationMs: now() - startedAt,
  };
}

function sanitizeEntryName(raw: string, fallback: string): string {
  const leaf = raw.replace(/\\/g, "/").split("/").pop() || "";
  const cleaned = leaf
    .replace(/\p{Cc}/gu, "")
    .replace(/[<>:"|?*]/g, "-")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/g, "")
    .trim();
  return cleaned || fallback;
}

function appendSuffix(name: string, suffix: number): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name}-${suffix}`;
  return `${name.slice(0, dot)}-${suffix}${name.slice(dot)}`;
}

function uniqueEntryName(
  raw: string,
  fallback: string,
  used: Set<string>,
): string {
  const base = sanitizeEntryName(raw, fallback);
  let name = base;
  let suffix = 2;
  while (used.has(name.toLowerCase())) {
    name = appendSuffix(base, suffix);
    suffix += 1;
  }
  used.add(name.toLowerCase());
  return name;
}

function manifestProject(project: LocalWasmProjectSummary): LocalBatchManifestProject {
  return {
    role: project.role,
    filename: project.filename,
    bytes: project.bytes,
    production: project.production,
  };
}

/**
 * Build the batch ZIP. Every successful image contributes its own file:
 * a combined Production 3MF stays a `.3mf` entry, while a separate-backing
 * result stays a nested `.zip` entry with its `plate_1_model.3mf` and
 * `plate_2_backing.3mf`. The nested ZIP is never flattened into the batch root,
 * so two images cannot replace each other's plate files.
 */
export function buildLocalBatchArchive(input: {
  outcomes: LocalBatchOutcome[];
  createdAt: string;
  cancelled?: boolean;
}): LocalBatchArchive {
  const firstPlan = input.outcomes[0]?.file.plan;
  if (!firstPlan) {
    throw new Error("local_batch_no_files");
  }
  const used = new Set<string>(["manifest.json"]);
  const entries: Record<string, Uint8Array> = {};
  const files: LocalBatchManifestFile[] = [];
  const summary = {
    total: input.outcomes.length,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
  };

  input.outcomes.forEach((outcome, index) => {
    const output = outcome.status === "success" ? outcome.output : undefined;
    let entryName: string | null = null;
    if (output) {
      entryName = uniqueEntryName(
        output.filename,
        `image-${index + 1}.3mf`,
        used,
      );
      entries[entryName] = output.bytes;
      summary.succeeded += 1;
    } else if (outcome.status === "failed") {
      summary.failed += 1;
    } else if (outcome.status === "skipped") {
      summary.skipped += 1;
    } else {
      summary.cancelled += 1;
    }
    files.push({
      source: outcome.file.file.name,
      title: outcome.file.title,
      status: outcome.status,
      output: entryName,
      package: output?.package ?? null,
      production: output?.production ?? false,
      bytes: output?.bytes.length ?? null,
      sha256: output?.sha256 ?? null,
      material_count: output?.materialCount ?? outcome.file.plan.materialCount,
      color_layers: output?.colorLayers ?? outcome.file.plan.colorLayers,
      separate_backing: output?.separateBacking ?? outcome.file.plan.separateBacking,
      backing_output: output?.backingOutput ?? outcome.file.plan.backingOutput,
      projects: output?.projects.map(manifestProject) ?? [],
      duration_ms: outcome.durationMs == null ? null : Math.round(outcome.durationMs),
      error: outcome.error ?? null,
      issues: outcome.issues ?? [],
      warnings: output?.warnings ?? [],
    });
  });

  const manifest: LocalBatchManifest = {
    schema: "lumina-local-batch-v1",
    created_at: input.createdAt,
    cancelled: input.cancelled === true,
    summary,
    settings: {
      pixel_scale_mm: LOCAL_HIGH_FIDELITY_PIXEL_MM,
      material_count: firstPlan.materialCount,
      material_directories: firstPlan.materialDirectories,
      color_layers: firstPlan.colorLayers,
      layer_height_mm: firstPlan.layerHeightMm,
      quantize_colors: firstPlan.quantizeColors,
      enable_cleanup: firstPlan.enableCleanup,
      auto_dynamic_range: firstPlan.autoDynamicRange,
      use_lut_constrained: firstPlan.useLutConstrained,
      hue_enable: firstPlan.hueEnabled,
      hue_weight: firstPlan.hueWeight,
      chroma_gate: firstPlan.chromaGate,
      backing_infill_density_percent: firstPlan.backingInfillDensityPercent,
      separate_backing: firstPlan.separateBacking,
      backing_output: firstPlan.backingOutput,
      backing_index: firstPlan.backingIndex,
      printer_model: firstPlan.printerModel,
      nozzle_size_mm: Number(firstPlan.nozzleSize) || 0.4,
      build_plate_id: firstPlan.buildPlateId,
    },
    files,
  };
  const encoder = new TextEncoder();
  entries["manifest.json"] = encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`);
  return {
    bytes: zipSync(entries, { level: 6 }),
    filename: localBatchArchiveFilename(input.createdAt),
    manifest,
    entryNames: Object.keys(entries),
    entries,
  };
}

/** `lumina-local-batch-20261129-123456.zip` from an ISO timestamp. */
export function localBatchArchiveFilename(createdAt: string): string {
  const match = createdAt.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/,
  );
  if (!match) return "lumina-local-batch.zip";
  return `lumina-local-batch-${match[1]}${match[2]}${match[3]}-${match[4]}${match[5]}${match[6]}.zip`;
}
