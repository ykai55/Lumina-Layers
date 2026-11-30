import { create } from "zustand";
import { translations } from "../i18n/translations";
import { useConverterStore } from "../stores/converter";
import { useSettingsStore } from "../stores/settingsStore";
import {
  cancelLocalWasm,
  generateLocalProduction3mf,
  isLocalWasmRunning,
} from "./localExport";
import {
  buildLocalBatchArchive,
  localBatchPlanSignature,
  planLocalBatch,
  runLocalBatchPlan,
  type LocalBatchFilePlan,
  type LocalBatchOutcome,
} from "./localBatch";
import {
  presentLocalBatchResult,
  type LocalBatchPresentation,
} from "./localBatchResult";
import {
  buildLocalMaterialBundle,
  buildLocalWasmInputForPlan,
  loadLocalLutRuntime,
  type LocalWasmIssue,
} from "./prepareLocalExport";
import { getLocal3mfTemplate } from "./localTemplateStorage";

export type LocalBatchStatus =
  | "pending"
  | "running"
  | "success"
  | "failed"
  | "skipped"
  | "cancelled";

export interface LocalBatchFileState {
  index: number;
  sourceName: string;
  title: string;
  status: LocalBatchStatus;
  progress: string | null;
  error: string | null;
  issues: LocalWasmIssue[];
  output: string | null;
  bytes: number | null;
}

interface LocalBatchUiState {
  running: boolean;
  cancelRequested: boolean;
  signature: string;
  files: LocalBatchFileState[];
  presentation: LocalBatchPresentation | null;
  error: string | null;
  start: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
  releaseResult: () => void;
}

let batchToken = 0;

function translateLocalBatch(key: string): string {
  const entry = translations[key];
  if (!entry) return key;
  return entry[useSettingsStore.getState().language] ?? entry.zh ?? key;
}

function idleState(): Pick<
  LocalBatchUiState,
  "running" | "cancelRequested" | "files" | "error"
> {
  return {
    running: false,
    cancelRequested: false,
    files: [],
    error: null,
  };
}

function initialFiles(plan: LocalBatchFilePlan[]): LocalBatchFileState[] {
  return plan.map((item) => ({
    index: item.index,
    sourceName: item.file.name,
    title: item.title,
    status: item.available ? "pending" : "skipped",
    progress: null,
    error: null,
    issues: item.issues,
    output: null,
    bytes: null,
  }));
}

function applyOutcomes(
  files: LocalBatchFileState[],
  outcomes: LocalBatchOutcome[],
): LocalBatchFileState[] {
  return files.map((file, index) => {
    const outcome = outcomes[index];
    if (!outcome) return file;
    if (outcome.status === "success" && outcome.output) {
      return {
        ...file,
        status: "success",
        progress: null,
        error: null,
        output: outcome.output.filename,
        bytes: outcome.output.bytes.length,
        issues: [],
      };
    }
    return {
      ...file,
      status: outcome.status,
      progress: null,
      error: outcome.error ?? null,
      issues: outcome.issues ?? file.issues,
    };
  });
}

/**
 * Shared batch state for the local action bar. The queue snapshot is taken
 * when the run starts; files and plan settings that change during a run are
 * applied by the next start, while the panel drops a stale completed result.
 */
export const useLocalBatchStore = create<LocalBatchUiState>((set, get) => ({
  running: false,
  cancelRequested: false,
  signature: "",
  files: [],
  presentation: null,
  error: null,
  start: async () => {
    if (get().running) return;
    const state = useConverterStore.getState();
    const settings = useSettingsStore.getState();
    const plan = planLocalBatch(state, settings);
    if (plan.files.length === 0) {
      set({ error: "local_batch_no_files" });
      return;
    }
    if (isLocalWasmRunning()) {
      set({ error: "local_batch_busy" });
      return;
    }
    const token = ++batchToken;
    get().presentation?.revoke();
    set({
      running: true,
      cancelRequested: false,
      signature: localBatchPlanSignature(plan),
      files: initialFiles(plan.files),
      presentation: null,
      error: null,
    });
    try {
      const firstPlan = plan.files[0].plan;
      const lut =
        firstPlan.source === "local-lut"
          ? await loadLocalLutRuntime(state, firstPlan)
          : null;
      const materials = lut
        ? {
            bytes: new Uint8Array(),
            filename: "",
            materialTypes: lut.slotNames.map(() => "PLA Basic"),
          }
        : await buildLocalMaterialBundle(
            state,
            firstPlan.materialDirectories,
          );
      const template = settings.custom3mfTemplateId
        ? await getLocal3mfTemplate(settings.custom3mfTemplateId)
        : null;
      if (settings.custom3mfTemplateId && !template) {
        throw new Error("local_wasm_issue_template_missing");
      }
      if (token !== batchToken) return;
      if (get().cancelRequested) {
        set((current) => ({
          ...idleState(),
          files: current.files.map((file) =>
            file.status === "pending" ? { ...file, status: "cancelled" } : file,
          ),
          signature: current.signature,
        }));
        return;
      }
      const run = await runLocalBatchPlan(plan, {
        buildInput: async (file) =>
          buildLocalWasmInputForPlan(
            file.plan, file.file, materials, lut, template,
          ),
        generate: generateLocalProduction3mf,
        isCancelled: () => token !== batchToken || get().cancelRequested,
        onUpdate: (index, update) => {
          if (token !== batchToken) return;
          set((current) => ({
            files: current.files.map((file) =>
              file.index === index
                ? {
                    ...file,
                    status: update.status ?? file.status,
                    progress: update.progress === undefined
                      ? file.progress
                      : update.progress,
                  }
                : file,
            ),
          }));
        },
      });
      if (token !== batchToken) return;
      const files = applyOutcomes(get().files, run.outcomes);
      set({ files });
      if (run.cancelled || get().cancelRequested) {
        set({
          running: false,
          cancelRequested: false,
          presentation: null,
          error: null,
        });
        return;
      }
      const succeeded = run.outcomes.some((outcome) => outcome.status === "success");
      if (!succeeded) {
        set({
          running: false,
          cancelRequested: false,
          files,
          error: "local_batch_all_failed",
        });
        return;
      }
      const archive = buildLocalBatchArchive({
        outcomes: run.outcomes,
        createdAt: new Date().toISOString(),
      });
      const presentation = presentLocalBatchResult(archive, {
        translate: translateLocalBatch,
      });
      set({
        running: false,
        cancelRequested: false,
        files,
        presentation,
        error: null,
      });
    } catch (cause) {
      if (token !== batchToken) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      set((current) => ({
        running: false,
        cancelRequested: false,
        error: message,
        files: current.files.map((file) =>
          file.status === "pending" || file.status === "running"
            ? { ...file, status: "failed", progress: null, error: message }
            : file,
        ),
      }));
    }
  },
  cancel: () => {
    if (!get().running) return;
    set({ cancelRequested: true });
    cancelLocalWasm();
  },
  reset: () => {
    if (get().running) return;
    batchToken += 1;
    get().presentation?.revoke();
    set({ ...idleState(), signature: "", presentation: null });
  },
  releaseResult: () => {
    get().presentation?.revoke();
    set({ presentation: null });
  },
}));
