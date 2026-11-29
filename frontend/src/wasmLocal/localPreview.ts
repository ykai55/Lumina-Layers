import { useConverterStore } from "../stores/converter";
import { useSettingsStore } from "../stores/settingsStore";
import {
  cancelLocalPreview,
  generateLocalPreview,
  isLocalWasmRunning,
} from "./localExport";
import { buildLocalWasmInput, inspectLocalWasm } from "./prepareLocalExport";
import { useLocalWasmUi } from "./uiStore";
import { localWasmPlanKey } from "./useLocalWasmPlan";

/** Pixel scale shared with the export dialog and the preview panel. */
function currentPixelScaleMm(): number {
  return useLocalWasmUi.getState().highFidelity ? 0.2 : 0.4;
}

function currentPlan() {
  const state = useConverterStore.getState();
  const settings = useSettingsStore.getState();
  const pixelScaleMm = currentPixelScaleMm();
  const plan = inspectLocalWasm(state, settings, pixelScaleMm);
  return {
    state,
    settings,
    pixelScaleMm,
    plan,
    planKey: localWasmPlanKey(state, plan),
  };
}

let previewStarting = false;
let previewToken = 0;

/**
 * Compute the local color/label preview without writing a 3MF. The run shares
 * the pipeline worker with generation, so a later generate call reuses the
 * image, material and catalog caches unless the workers were stopped.
 */
export async function startLocalPreviewRun(): Promise<void> {
  if (previewStarting || isLocalWasmRunning()) return;
  const initial = currentPlan();
  if (!initial.plan.available) {
    useLocalWasmUi.getState().setPreviewError("local_wasm_issue_unavailable");
    return;
  }
  const token = ++previewToken;
  previewStarting = true;
  useLocalWasmUi.getState().beginPreviewRun(initial.planKey);
  try {
    const { input } = await buildLocalWasmInput(
      initial.state,
      initial.settings,
      initial.pixelScaleMm,
    );
    if (token !== previewToken) {
      useLocalWasmUi.getState().resetPreview();
      return;
    }
    const afterBuild = currentPlan();
    if (afterBuild.planKey !== initial.planKey || !afterBuild.plan.available) {
      useLocalWasmUi.getState().resetPreview();
      return;
    }
    const result = await generateLocalPreview(input, (event) => {
      useLocalWasmUi.getState().pushPreviewProgress(event);
    });
    // A plan edit during the run invalidates the result instead of showing a
    // preview for settings that are no longer current.
    if (token !== previewToken || currentPlan().planKey !== initial.planKey) {
      useLocalWasmUi.getState().resetPreview();
      return;
    }
    useLocalWasmUi.getState().setPreviewResult({ result, planKey: initial.planKey });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (message === "local_wasm_cancelled" || token !== previewToken) {
      useLocalWasmUi.getState().resetPreview();
    } else {
      useLocalWasmUi.getState().setPreviewError(message);
    }
  } finally {
    previewStarting = false;
  }
}

/** Cancel a running preview (or an input build) without touching generation. */
export function cancelLocalPreviewRun(): void {
  previewToken += 1;
  cancelLocalPreview();
  useLocalWasmUi.getState().resetPreview();
}
