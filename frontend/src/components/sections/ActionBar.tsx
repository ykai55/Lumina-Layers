import { useMemo, useState, useRef, useEffect } from "react"
import { buildLayerImagesSourceKey, CONVERTER_ERROR_KEYS, resolveConverterSourceSelection, useConverterStore } from "../../stores/converter"
import Button from "../ui/Button"
import Checkbox from "../ui/Checkbox"
import { useSettingsStore } from "../../stores/settingsStore"
import { supportsExternalSpool } from "../../stores/converter/nativeMaterialSelection"
import { cardDividerClass } from "../ui/panelPrimitives"
import BatchResultSummary from "../ui/BatchResultSummary"
import LayerMaskViewerDialog from "../ui/LayerMaskViewerDialog"
import BedSizeSelector from "./BedSizeSelector"
import SlicerSelector from "./SlicerSelector"
import { StatusBanner } from "../ui/panelPrimitives"
import { useI18n } from "../../i18n/context"
import { useProjectExportStore } from "../../project/generationExport"
import { useWorkspaceMode } from "../../hooks/useWorkspaceMode"
import { useWidgetStore } from "../../stores/widgetStore"
import { LOCAL_ONLY } from "../../wasmLocal/localMode"
import { localSupportsMaterialCount } from "../../wasmLocal/localCapabilities"
import LocalDevicePicker from "../../wasmLocal/LocalDevicePicker"
import LocalLutLibrary from "../../wasmLocal/LocalLutLibrary"
import Custom3mfTemplateSettings from "../settings/Custom3mfTemplateSettings"
import LocalBatchPanel from "../../wasmLocal/LocalBatchPanel"
import { useLocalBatchStore } from "../../wasmLocal/localBatchStore"
import { openLocalWasmDialog, useLocalWasmUi } from "../../wasmLocal/uiStore"
import { useLocalWasmPlan } from "../../wasmLocal/useLocalWasmPlan"
import { startLocalPreviewRun } from "../../wasmLocal/localPreview"
import { resolveLocalBridgeCapabilities } from "../../wasmLocal/localBridgeCapabilities"

const EMPTY_LAYER_IMAGES: { layer_index: number; name: string; url: string }[] = []

/**
 * Preview action for the local page. Selected bridge-backed features use the
 * existing store preview action and the generic bridge session; raster output
 * without those features follows the local plan. It stays disabled while a
 * local or bridge run is active.
 */
function LocalPreviewButton({
  bridgePreview,
  canSubmit,
}: {
  bridgePreview: boolean;
  canSubmit: boolean;
}) {
  const { t } = useI18n()
  const { plan } = useLocalWasmPlan()
  const previewRunning = useLocalWasmUi((state) => state.previewRun.running)
  const isLoading = useConverterStore((s) => s.isLoading)
  const isGenerating = useConverterStore((s) => s.isGenerating)
  const submitPreview = useConverterStore((s) => s.submitPreview)
  return (
    <Button
      label={t("local_preview_run")}
      variant="secondary"
      title={t("local_preview_run_hint")}
      onClick={() =>
        bridgePreview ? void submitPreview() : void startLocalPreviewRun()
      }
      disabled={
        bridgePreview
          ? !canSubmit || previewRunning || isLoading || isGenerating
          : !plan.available || previewRunning || isLoading || isGenerating
      }
      loading={bridgePreview ? isLoading : previewRunning}
      className="min-h-9 flex-1 px-4 py-2"
      data-testid="local-wasm-preview"
    />
  )
}

export default function ActionBar() {
  const { t } = useI18n()
  const workspace = useWorkspaceMode()
  const embedProject = useProjectExportStore((state) => state.embed)
  const [zoomedLayerIdx, setZoomedLayerIdx] = useState<number | null>(null)
  const fetchedLayerSourceRef = useRef<string | null>(null)

  const imageFile = useConverterStore((s) => s.imageFile)
  const lut_name = useConverterStore((s) => s.lut_name)
  const lut_names = useConverterStore((s) => s.lut_names)
  const lutListFull = useConverterStore((s) => s.lutListFull)
  const legacyCatalogGroups = useConverterStore((s) => s.legacyCatalogGroups)
  const sourceVersion = useConverterStore((s) => s.source_version)
  const autoReplaceGradientBanding = useSettingsStore((s) => s.autoReplaceGradientBanding)
  const setAutoReplaceGradientBanding = useSettingsStore((s) => s.setAutoReplaceGradientBanding)
  const selectedNativeBrandKey = useConverterStore((s) => s.selectedNativeBrandKey)
  const selectedNativeDbNames = useConverterStore((s) => s.selectedNativeDbNames)
  const nativeBrandGroups = useConverterStore((s) => s.nativeBrandGroups)
  const nativeColorLayers = useConverterStore((s) => s.color_layers)
  const nativeLayerHeightMm = useConverterStore((s) => s.layer_height_mm)
  const selectedMaterialDirNames = useConverterStore((s) => s.selectedMaterialDirNames)
  const materialLayerCount = useConverterStore((s) => s.materialLayerCount)
  const materialLayerHeightMm = useConverterStore((s) => s.materialLayerHeightMm)
  const isLoading = useConverterStore((s) => s.isLoading)
  const isGenerating = useConverterStore((s) => s.isGenerating)
  const replacePreviewLoading = useConverterStore((s) => s.replacePreviewLoading)
  const contentCommitStatus = useConverterStore((s) => s.contentCommitStatus)
  const reconcileUnknownContentCommit = useConverterStore((s) => s.reconcileUnknownContentCommit)
  const error = useConverterStore((s) => s.error)
  const previewImageUrl = useConverterStore((s) => s.previewImageUrl)
  const previewBaseImageUrl = useConverterStore((s) => s.previewBaseImageUrl)
  const puzzleOverlayUrl = useConverterStore((s) => s.puzzleOverlayUrl)
  const submitPreview = useConverterStore((s) => s.submitPreview)
  const openNativeMaterialSelection = useConverterStore((s) => s.openNativeMaterialSelection)
  const projectSettings = useConverterStore((s) => s.projectSettings)
  const setProjectSettings = useConverterStore((s) => s.setProjectSettings)
  const hasCustomTemplate = useSettingsStore((defaults) => Boolean((projectSettings ?? defaults).custom3mfTemplateId))
  const hasExternalSpool = useSettingsStore((defaults) => supportsExternalSpool(projectSettings ?? defaults))
  const nativeMaterialSelectionLoading = useConverterStore((s) => s.nativeMaterialSelectionLoading)
  const submitFullPipeline = useConverterStore((s) => s.submitFullPipeline)
  const threemfDiskPath = useConverterStore((s) => s.threemfDiskPath)
  const downloadUrl = useConverterStore((s) => s.downloadUrl)
  const backingOutput = useConverterStore((s) => s.backingOutput)
  const separatedBacking = useConverterStore((s) => s.separate_backing)
  const generateWarnings = useConverterStore((s) => s.generateWarnings)
  const sessionId = useConverterStore((s) => s.sessionId)
  const largeFormatEnabled = useConverterStore((s) => s.largeFormatEnabled)
  const puzzleEnabled = useConverterStore((s) => s.puzzleEnabled)
  const puzzleResolvedPieceCount = useConverterStore((s) => s.puzzleResolvedPieceCount)
  const modelSurfaceEnabled = useConverterStore((s) => s.modelSurfaceEnabled)
  const enableOutline = useConverterStore((s) => s.enable_outline)
  const enableCoating = useConverterStore((s) => s.enable_coating)
  const enableCloisonne = useConverterStore((s) => s.enable_cloisonne)
  const enableRelief = useConverterStore((s) => s.enable_relief)
  const addLoop = useConverterStore((s) => s.add_loop)
  const enableFridgeMagnet = useConverterStore((s) => s.enable_fridge_magnet)
  const fridgeMagnets = useConverterStore((s) => s.fridge_magnets)

  const batchMode = useConverterStore((s) => s.batchMode)
  const batchFiles = useConverterStore((s) => s.batchFiles)
  const batchLoading = useConverterStore((s) => s.batchLoading)
  const batchResult = useConverterStore((s) => s.batchResult)
  const submitBatch = useConverterStore((s) => s.submitBatch)
  const localBatchRunning = useLocalBatchStore((s) => s.running)
  const { plan: localPlan } = useLocalWasmPlan()
  const openColor2DOverlay = useWidgetStore((s) => s.openColor2DOverlay)

  const fetchLayerImages = useConverterStore((s) => s.fetchLayerImages)
  const layerImagesLoading = useConverterStore((s) => s.layerImagesLoading)
  const layerImages = useConverterStore((s) => s.layerImages)
  const layerImagesSourceKey = useConverterStore((s) => s.layerImagesSourceKey)
  const layerImagesCurrentKey = useConverterStore(buildLayerImagesSourceKey)
  const sourceSelection = useMemo(
    () =>
      resolveConverterSourceSelection({
        source_version: sourceVersion,
        lut_name,
        lut_names,
        nativeBrandGroups,
        selectedNativeBrandKey,
        selectedNativeDbNames,
        color_layers: nativeColorLayers,
        layer_height_mm: nativeLayerHeightMm,
        selectedMaterialDirNames,
        materialLayerCount,
        materialLayerHeightMm,
        lutListFull,
        legacyCatalogGroups,
      }),
    [
      sourceVersion,
      lut_name,
      lut_names,
      nativeBrandGroups,
      selectedNativeBrandKey,
      selectedNativeDbNames,
      nativeColorLayers,
      nativeLayerHeightMm,
      selectedMaterialDirNames,
      materialLayerCount,
      materialLayerHeightMm,
      lutListFull,
      legacyCatalogGroups,
    ],
  )

  const canSubmit = !!imageFile && sourceSelection.isReady
  const largeFormatModelSurfaceConflict = largeFormatEnabled && modelSurfaceEnabled
  // Retained downloads remain available when the current modes cannot generate.
  const canSubmitSlicerOutput = canSubmit && (!largeFormatModelSurfaceConflict || !!downloadUrl)
  const batchInputsReady = batchFiles.length > 0 && sourceSelection.isReady
  const canBatchSubmit = batchInputsReady && !hasCustomTemplate
  const singleSourceHintKey =
    sourceVersion === "material"
      ? "action_select_material_hint"
      : sourceVersion === "native"
        ? "action_select_native_hint"
        : "action_select_lut_hint"
  const singleCombinedHintKey =
    sourceVersion === "material"
      ? "action_upload_hint_material"
      : sourceVersion === "native"
        ? "action_upload_hint_native"
        : "action_upload_hint"
  const singleSubmitHintKey = canSubmit
    ? null
    : imageFile
      ? singleSourceHintKey
      : sourceSelection.isReady
        ? "action_upload_image_hint"
        : singleCombinedHintKey
  const batchUploadHintKey =
    sourceVersion === "material"
      ? "action_batch_upload_hint_material"
      : sourceVersion === "native"
        ? "action_batch_upload_hint_native"
        : "action_batch_upload_hint"
  const previewDisplayUrl = puzzleOverlayUrl
    ? (previewBaseImageUrl ?? previewImageUrl)
    : previewImageUrl
  const activeLayerImages =
    layerImagesSourceKey === layerImagesCurrentKey ? layerImages : EMPTY_LAYER_IMAGES
  const hasPreview = !!previewDisplayUrl && !!sessionId

  useEffect(() => {
    if (!sessionId) {
      fetchedLayerSourceRef.current = null
      return
    }

    if (
      !hasPreview ||
      isLoading ||
      !layerImagesCurrentKey ||
      layerImagesLoading ||
      activeLayerImages.length > 0
    ) {
      return
    }

    if (fetchedLayerSourceRef.current === layerImagesCurrentKey) {
      return
    }

    fetchedLayerSourceRef.current = layerImagesCurrentKey
    void fetchLayerImages(layerImagesCurrentKey)
  }, [
    activeLayerImages.length,
    fetchLayerImages,
    hasPreview,
    isLoading,
    layerImagesCurrentKey,
    layerImagesLoading,
    sessionId,
  ])

  useEffect(() => {
    setZoomedLayerIdx(null)
  }, [sessionId])

  useEffect(() => {
    setZoomedLayerIdx((previous) => {
      if (previous === null) {
        return previous
      }
      return activeLayerImages[previous] ? previous : null
    })
  }, [activeLayerImages])

  if (LOCAL_ONLY) {
    const bridgeCapabilities = resolveLocalBridgeCapabilities({
      imageFile,
      puzzleEnabled,
      largeFormatEnabled,
      modelSurfaceEnabled,
      enable_outline: enableOutline,
      enable_coating: enableCoating,
      enable_cloisonne: enableCloisonne,
      enable_relief: enableRelief,
      add_loop: addLoop,
      enable_fridge_magnet: enableFridgeMagnet,
      fridge_magnets: fridgeMagnets,
    });
    const bridgeGenerate = bridgeCapabilities.requiresBridge && !batchFiles.length;
    const localMaterialCount = selectedMaterialDirNames.length;
    const localMaterialsReady = localSupportsMaterialCount(localMaterialCount);
    const localLutSource = sourceVersion === "legacy";
    const localSourceReady = bridgeGenerate
      ? canSubmit && !largeFormatModelSurfaceConflict
      : localLutSource
        ? localPlan.available
        : canSubmit && localMaterialsReady;
    const localBatchActive = batchFiles.length > 0;
    const localIssueKey = bridgeGenerate
      ? largeFormatModelSurfaceConflict
        ? "large_format_model_surface_conflict"
        : singleSubmitHintKey
      : localLutSource
        ? localPlan.issues[0]?.key ?? "local_wasm_issue_lut_selection"
        : localMaterialCount > 0 && !localMaterialsReady
          ? "local_only_need_materials"
          : singleSubmitHintKey;
    return (
      <div className="flex flex-col gap-3">
        <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">
          {t("local_only_action_hint")}
        </p>
        <LocalDevicePicker />
        <Custom3mfTemplateSettings />
        <LocalLutLibrary />
        {!localSourceReady && !localBatchActive && (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {localIssueKey ? t(localIssueKey) : null}
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-red-500 dark:text-red-400">{t(error)}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            label={t("slicer_generate_download_3mf")}
            variant="primary"
            onClick={() =>
              bridgeGenerate
                ? void submitFullPipeline()
                : openLocalWasmDialog(true)
            }
            disabled={
              !localSourceReady ||
              isLoading ||
              isGenerating ||
              localBatchRunning
            }
            loading={bridgeGenerate && (isLoading || isGenerating)}
            className="min-h-9 flex-1 px-4 py-2"
            data-testid="local-wasm-open"
          />
          <LocalPreviewButton
            bridgePreview={bridgeGenerate}
            canSubmit={canSubmit}
          />
          <Button
            label={t("tab.converterColor")}
            variant="secondary"
            title={t("local_color_edit_hint")}
            onClick={openColor2DOverlay}
            disabled={!imageFile || !localSourceReady || isLoading || isGenerating}
            className="min-h-9 px-4 py-2"
            data-testid="local-color-edit"
          />
        </div>
        {bridgeGenerate && downloadUrl && (
          <section
            data-testid="local-bridge-result"
            data-bridge-features={bridgeCapabilities.features.join(",")}
            className="flex flex-col gap-2 rounded-xl border border-[var(--surface-card-outline)] bg-[var(--surface-card)] p-3"
          >
            {puzzleEnabled && (
              <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
                {t("puzzle_summary_piece_count")}: {puzzleResolvedPieceCount ?? "—"}
              </p>
            )}
            {generateWarnings.includes("wipe_tower_manual_adjustment_required") && (
              <StatusBanner tone="warning" title={t("wipe_tower_manual_adjustment_title")}>
                {t("wipe_tower_manual_adjustment_warning")}
              </StatusBanner>
            )}
            <a
              data-testid="local-puzzle-download"
              href={downloadUrl}
              download
              className="inline-flex min-h-9 items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700"
            >
              {t("slicer_download_3mf")}
            </a>
          </section>
        )}
        {localBatchActive && <LocalBatchPanel />}
        <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">
          {t("local_only_action_note")}
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {batchMode ? (
        <>
          {hasCustomTemplate && (
            <StatusBanner tone="warning" title={t(CONVERTER_ERROR_KEYS.batchCustomTemplateUnsupported)}>
              <Button
                label={t("action_batch_use_builtin_configuration")}
                variant="secondary"
                onClick={() => setProjectSettings({ custom3mfTemplateId: null })}
                disabled={batchLoading || nativeMaterialSelectionLoading}
              />
            </StatusBanner>
          )}
          {!batchInputsReady && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t(batchUploadHintKey)}
            </p>
          )}

          <div className={`gap-2 ${workspace.isCompact ? "grid grid-cols-1" : "flex flex-wrap"}`}>
            <Button
              label={t("action_batch_generate")}
              variant="primary"
              onClick={() => void submitBatch()}
              disabled={!canBatchSubmit || batchLoading || nativeMaterialSelectionLoading}
              loading={batchLoading}
            />
            {hasExternalSpool && (
              <Button
                label={t("native_material_edit_button")}
                variant="secondary"
                onClick={() => void openNativeMaterialSelection()}
                disabled={hasCustomTemplate || !sourceSelection.isReady || isGenerating || batchLoading}
                loading={nativeMaterialSelectionLoading}
              />
            )}
          </div>

          {batchResult && <BatchResultSummary result={batchResult} />}
        </>
      ) : (
        <>
          {contentCommitStatus === "unknown" && (
            <StatusBanner tone="warning" title={t("action_sync_editor_commit") }>
              <div className="flex flex-col gap-2">
                <span>{t("action_sync_editor_commit_hint")}</span>
                <Button
                  label={t("action_sync_editor_commit")}
                  variant="secondary"
                  onClick={() => void reconcileUnknownContentCommit()}
                  disabled={replacePreviewLoading || isGenerating}
                  className="w-full"
                />
              </div>
            </StatusBanner>
          )}
          {!canSubmit && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {singleSubmitHintKey ? t(singleSubmitHintKey) : null}
            </p>
          )}

          <div className="grid grid-cols-1 gap-2">
            <div data-tutorial="preview-button" className="grid">
              <Button
                label={t(isLoading && sourceSelection.isMaterial && autoReplaceGradientBanding ? "action_preview_with_gradient" : "action_preview")}
                variant="primary"
                onClick={submitPreview}
                disabled={!canSubmit || isLoading}
                loading={isLoading}
                className="w-full"
              />
            </div>
            {sourceSelection.isMaterial && (
              <div>
                <Checkbox
                  label={t("settings.auto_replace_gradient_heading")}
                  checked={autoReplaceGradientBanding}
                  onChange={setAutoReplaceGradientBanding}
                  disabled={isLoading || isGenerating || replacePreviewLoading}
                  tooltip={t("settings.auto_replace_gradient_description")}
                />
                {autoReplaceGradientBanding && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t("action_auto_gradient_hint")}
                  </p>
                )}
              </div>
            )}
            {largeFormatModelSurfaceConflict && error !== CONVERTER_ERROR_KEYS.largeFormatModelSurfaceConflict && (
              <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
                {t("large_format_model_surface_conflict")}
              </p>
            )}
            <Button
              label={t("native_material_edit_button")}
              variant="secondary"
              onClick={() => void openNativeMaterialSelection()}
              disabled={!hasPreview || !sourceSelection.isReady || isLoading || isGenerating || batchLoading || replacePreviewLoading || contentCommitStatus === "unknown"}
              loading={nativeMaterialSelectionLoading}
              className="w-full min-h-9 px-4 py-2"
            />
          </div>
        </>
      )}

      {error && error !== CONVERTER_ERROR_KEYS.batchCustomTemplateUnsupported && (
        <div className="text-xs text-red-500 dark:text-red-400">{t(error)}</div>
      )}

      <BedSizeSelector />

      <LayerMaskViewerDialog
        open={zoomedLayerIdx !== null && !!activeLayerImages[zoomedLayerIdx]}
        layers={activeLayerImages}
        activeIndex={zoomedLayerIdx}
        onChangeIndex={setZoomedLayerIdx}
        onClose={() => setZoomedLayerIdx(null)}
        isCompact={workspace.isCompact}
      />

      {activeLayerImages.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className={cardDividerClass} aria-hidden="true" />
          <h4 className="text-xs font-medium text-slate-600 dark:text-slate-400">
            {t("action_layers_title")}
          </h4>
          <div
            className={`grid gap-2 ${workspace.isCompact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-3 sm:grid-cols-4 md:grid-cols-5"}`}
          >
            {activeLayerImages.map((layer, idx) => (
              <div
                key={layer.layer_index}
                className="group flex cursor-pointer flex-col items-center gap-1"
                onClick={() => setZoomedLayerIdx(idx)}
              >
                <div className="relative w-full overflow-hidden rounded-lg border border-slate-200/70 dark:border-slate-700/70">
                  <img
                    src={layer.url}
                    alt={`${t("action_layer_nth")}${idx + 1}${t("action_layer_unit")}`}
                    className="w-full transition-transform group-hover:scale-105"
                    draggable={false}
                  />
                  <div className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/20">
                    <span className="text-sm text-white opacity-0 transition-opacity group-hover:opacity-100">
                      {t("action_zoom_icon")}
                    </span>
                  </div>
                </div>
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  {t("action_layer_nth")}{idx + 1}{t("action_layer_unit")}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {downloadUrl &&
        generateWarnings.includes("wipe_tower_manual_adjustment_required") && (
          <StatusBanner
            tone="warning"
            title={t("wipe_tower_manual_adjustment_title")}
          >
            {t("wipe_tower_manual_adjustment_warning")}
          </StatusBanner>
        )}

      <div data-tutorial="print-output">
        <Checkbox
          label={t("project_embed")}
          checked={embedProject}
          onChange={(embed) => useProjectExportStore.setState({ embed })}
          disabled={isGenerating || batchLoading}
          tooltip={t("project_embed_detail")}
        />
        <SlicerSelector
          threemfDiskPath={threemfDiskPath}
          downloadUrl={downloadUrl}
          generationPending={batchMode ? batchLoading : isGenerating}
          canSubmit={!nativeMaterialSelectionLoading && (batchMode ? canBatchSubmit && !batchLoading : canSubmitSlicerOutput && !isLoading && !replacePreviewLoading && contentCommitStatus !== "unknown")}
          largeFormat={batchMode ? false : largeFormatEnabled || (separatedBacking && backingOutput === "separate_project")}
          onAutoGenerate={async () => {
            if (batchMode) {
              await submitBatch()
              const state = useConverterStore.getState()
              return state.downloadUrl ?? state.threemfDiskPath ?? null
            }
            await submitFullPipeline()
            const state = useConverterStore.getState()
            return state.downloadUrl ?? state.threemfDiskPath ?? null
          }}
        />
      </div>
    </div>
  )
}
