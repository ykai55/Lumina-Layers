import { useEffect, useMemo } from "react";
import { useConverterStore } from "../stores/converter";
import type { ConverterState } from "../stores/converter/types";
import { useSettingsStore } from "../stores/settingsStore";
import type { LocalWasmResult } from "./localExport";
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
    plan.backingInfillDensityPercent,
    plan.backingIndex,
    plan.materialDirectories,
    plan.printerModel,
    plan.nozzleSize,
    plan.buildPlateId,
  ]);
}

export interface LocalWasmPlanState {
  plan: LocalWasmPlan;
  planKey: string;
  /** Last result for the current plan; a result from an older plan is dropped. */
  result: LocalWasmResult | null;
}

/**
 * Current local plan and its retained result. The dialog and the center
 * preview panel both use this, so neither can show a result built from an
 * image, material set or geometry that has since changed.
 */
export function useLocalWasmPlan(): LocalWasmPlanState {
  const converter = useConverterStore();
  const settings = useSettingsStore();
  const highFidelity = useLocalWasmUi((state) => state.highFidelity);
  const lastResult = useLocalWasmUi((state) => state.lastResult);
  const setLastResult = useLocalWasmUi((state) => state.setLastResult);
  const pixelScaleMm = highFidelity ? 0.2 : 0.4;
  const plan = useMemo(
    () => inspectLocalWasm(converter, settings, pixelScaleMm),
    [converter, settings, pixelScaleMm],
  );
  const planKey = useMemo(
    () => localWasmPlanKey(converter, plan),
    [converter, plan],
  );

  useEffect(() => {
    if (lastResult && lastResult.planKey !== planKey) setLastResult(null);
  }, [lastResult, planKey, setLastResult]);

  return {
    plan,
    planKey,
    result: lastResult?.planKey === planKey ? lastResult.result : null,
  };
}
