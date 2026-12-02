import { useEffect, useMemo } from "react";
import { useConverterStore } from "../stores/converter";
import type { ConverterState } from "../stores/converter/types";
import { useSettingsStore } from "../stores/settingsStore";
import type { LocalWasmPreviewResult, LocalWasmResult } from "./localExport";
import { cancelLocalPreview } from "./localExport";
import { resolveLocalBridgeCapabilities } from "./localBridgeCapabilities";
import { inspectLocalWasm, type LocalWasmPlan } from "./prepareLocalExport";
import { useLocalWasmUi } from "./uiStore";

function fileIdentity(file: File | null): string {
  return file ? `${file.name}:${file.size}:${file.lastModified}` : "";
}

/** Identifies everything the local output depends on. */
export function localWasmPlanKey(state: ConverterState, plan: LocalWasmPlan): string {
  return JSON.stringify([
    state.projectSourceKey,
    fileIdentity(state.imageFile),
    fileIdentity(state.projectMaterialArchiveFile),
    fileIdentity(state.projectLutFile),
    state.localLutId,
    state.lut_name,
    resolveLocalBridgeCapabilities(state).features,
    plan.source,
    plan.localLut?.id ?? "",
    plan.localLut?.colorMode ?? "",
    plan.title,
    plan.targetWidthMm,
    plan.targetHeightMm,
    plan.meshWidth,
    plan.meshHeight,
    plan.pixelScaleMm,
    plan.colorLayers,
    plan.backingLayers,
    plan.layerHeightMm,
    plan.quantizeColors,
    plan.enableCleanup,
    plan.autoDynamicRange,
    plan.useLutConstrained,
    plan.hueEnabled,
    plan.hueWeight,
    plan.chromaGate,
    plan.backingInfillDensityPercent,
    plan.separateBacking,
    plan.backingOutput,
    plan.backingIndex,
    plan.materialDirectories,
    plan.printerModel,
    plan.nozzleSize,
    plan.buildPlateId,
    plan.custom3mfTemplateId,
  ]);
}

export interface LocalWasmPlanState {
  plan: LocalWasmPlan;
  planKey: string;
  /** Last generated result for the current plan; a result from an older plan is dropped. */
  result: LocalWasmResult | null;
  /** Last preview-only result for the current plan; a preview from an older plan is dropped. */
  preview: LocalWasmPreviewResult | null;
}

/**
 * Current local plan with its retained generated result and preview. The
 * dialog and the center preview panel both use this, so neither can show a
 * result built from an image, material set or geometry that has since changed.
 */
export function useLocalWasmPlan(): LocalWasmPlanState {
  const converter = useConverterStore();
  const settings = useSettingsStore();
  const lastResult = useLocalWasmUi((state) => state.lastResult);
  const setLastResult = useLocalWasmUi((state) => state.setLastResult);
  const lastPreview = useLocalWasmUi((state) => state.preview);
  const previewRunPlanKey = useLocalWasmUi((state) => state.previewRun.planKey);
  const resetPreview = useLocalWasmUi((state) => state.resetPreview);
  const plan = useMemo(
    () => inspectLocalWasm(converter, settings),
    [converter, settings],
  );
  const planKey = useMemo(
    () => localWasmPlanKey(converter, plan),
    [converter, plan],
  );

  useEffect(() => {
    if (lastResult && lastResult.planKey !== planKey) setLastResult(null);
  }, [lastResult, planKey, setLastResult]);

  useEffect(() => {
    if (lastPreview && lastPreview.planKey !== planKey) resetPreview();
  }, [lastPreview, planKey, resetPreview]);

  useEffect(() => {
    if (previewRunPlanKey != null && previewRunPlanKey !== planKey) {
      // Stop the worker if the run is still active; the runner also rechecks
      // the plan after the pipeline finishes before publishing its result.
      cancelLocalPreview();
      resetPreview();
    }
  }, [planKey, previewRunPlanKey, resetPreview]);

  return {
    plan,
    planKey,
    result: lastResult?.planKey === planKey ? lastResult.result : null,
    preview: lastPreview?.planKey === planKey ? lastPreview.result : null,
  };
}
