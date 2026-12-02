import { useEffect, useRef, useState } from "react";
import Button from "../components/ui/Button";
import Scene3D from "../components/Scene3D";
import { useI18n } from "../i18n/context";
import { buildLayerImagesSourceKey, useConverterStore } from "../stores/converter";
import LocalScene3DPreview from "./LocalScene3DPreview";
import LocalWasmPreviewCanvas from "./LocalWasmPreviewCanvas";
import type { LocalWasmLayerPreview } from "./localExport";
import { cancelLocalPreviewRun, startLocalPreviewRun } from "./localPreview";
import { useLocalWasmPlan } from "./useLocalWasmPlan";
import { useLocalWasmUi } from "./uiStore";

type LocalPreviewMode = "2d" | "3d";

const PREVIEW_IMAGE_CLASS =
  "block h-auto max-h-[62vh] w-auto max-w-full rounded-xl border border-[var(--surface-card-outline)] bg-[var(--surface-card)] object-contain";
const PREVIEW_MATERIAL_CLASS =
  "block h-[min(42vh,26rem)] w-auto max-w-full rounded-lg border border-[var(--surface-card-outline)] bg-[var(--surface-card)] object-contain";

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function LayerStrip({
  layerPreviews,
  activeLayer,
  onSelect,
}: {
  layerPreviews: LocalWasmLayerPreview[];
  activeLayer: number | null;
  onSelect: (layer: number) => void;
}) {
  const { t } = useI18n();
  if (layerPreviews.length === 0) return null;
  return (
    <div
      data-testid="local-preview-layer-strip"
      role="group"
      aria-label={t("local_preview_layer_strip")}
      title={t("local_preview_layer_order_hint")}
      className="flex max-w-full flex-wrap items-center justify-center gap-1"
    >
      {layerPreviews.map((layer) => {
        const active = layer.layer === activeLayer;
        const label = `${t("local_preview_layer")} ${layer.layer}/${layerPreviews.length}`;
        return (
          <button
            key={layer.layer}
            type="button"
            aria-pressed={active}
            aria-label={label}
            title={`${label} · ${t("local_preview_layer_order_hint")}`}
            data-testid={`local-preview-layer-${layer.layer}`}
            onClick={() => onSelect(layer.layer)}
            className={`flex flex-col items-center gap-0.5 rounded-md border p-0.5 transition-colors ${
              active
                ? "border-blue-500 bg-[var(--nav-chip-hover)]"
                : "border-[var(--surface-card-outline)] hover:border-blue-300 hover:bg-[var(--nav-chip-hover)]"
            }`}
          >
            <LocalWasmPreviewCanvas
              preview={layer}
              label={label}
              className="block h-9 w-9 rounded-[4px] bg-[var(--surface-card)] object-contain"
            />
            <span className="font-mono text-[10px] leading-none text-[var(--surface-text-muted)]">
              {layer.layer}/{layerPreviews.length}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function BridgeLayerStrip({
  layers,
  activeLayer,
  onSelect,
}: {
  layers: Array<{ layer_index: number; name: string; url: string }>;
  activeLayer: number | null;
  onSelect: (layer: number) => void;
}) {
  const { t } = useI18n();
  if (layers.length === 0) return null;
  return (
    <div
      data-testid="local-preview-layer-strip"
      role="group"
      aria-label={t("local_preview_layer_strip")}
      title={t("local_preview_layer_order_hint")}
      className="flex max-w-full flex-wrap items-center justify-center gap-1"
    >
      {layers.map((item) => {
        const layer = item.layer_index + 1;
        const active = layer === activeLayer;
        const label = `${t("local_preview_layer")} ${layer}/${layers.length}`;
        return (
          <button
            key={item.layer_index}
            type="button"
            aria-pressed={active}
            aria-label={label}
            title={`${label} · ${item.name}`}
            data-testid={`local-preview-layer-${layer}`}
            onClick={() => onSelect(layer)}
            className={`flex flex-col items-center gap-0.5 rounded-md border p-0.5 transition-colors ${
              active
                ? "border-blue-500 bg-[var(--nav-chip-hover)]"
                : "border-[var(--surface-card-outline)] hover:border-blue-300 hover:bg-[var(--nav-chip-hover)]"
            }`}
          >
            <img
              src={item.url}
              alt={label}
              className="block h-9 w-9 rounded-[4px] bg-[var(--surface-card)] object-contain"
            />
            <span className="font-mono text-[10px] leading-none text-[var(--surface-text-muted)]">
              {layer}/{layers.length}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function PreviewRunStatus() {
  const { t } = useI18n();
  const previewRun = useLocalWasmUi((state) => state.previewRun);
  const previewError = previewRun.error
    ? (t(previewRun.error) === previewRun.error ? previewRun.error : t(previewRun.error))
    : null;
  if (!previewRun.running && !previewError) return null;
  return (
    <>
      {previewRun.running && (
        <div
          data-testid="local-preview-run-status"
          role="status"
          className="flex max-w-full flex-col items-center gap-1 rounded-xl border border-[var(--surface-card-outline)] bg-[var(--surface-card)] px-3 py-2 text-[11px] leading-5 text-[var(--surface-text-muted)]"
        >
          <p className="font-semibold">{t("local_preview_running")}</p>
          {previewRun.progress.length > 0 && (
            <ol
              data-testid="local-preview-progress"
              className="max-w-full space-y-0.5 font-mono text-[10px]"
            >
              {previewRun.progress.slice(-4).map((event, index) => (
                <li
                  key={`${index}:${event.text}`}
                  className={
                    index === Math.min(previewRun.progress.length, 4) - 1
                      ? "font-semibold"
                      : ""
                  }
                >
                  {event.text}
                </li>
              ))}
            </ol>
          )}
          <Button
            label={t("local_wasm_cancel")}
            variant="secondary"
            size="sm"
            onClick={cancelLocalPreviewRun}
            data-testid="local-preview-cancel"
          />
        </div>
      )}
      {previewError && (
        <div
          data-testid="local-preview-error"
          role="alert"
          className="max-w-full rounded-xl border border-red-300/70 bg-red-50/80 px-3 py-2 text-[11px] leading-5 text-red-800 dark:border-red-800/60 dark:bg-red-950/30 dark:text-red-200"
        >
          <p className="font-semibold">{t("local_preview_failed")}</p>
          <p className="break-words">{previewError}</p>
          <Button
            label={t("local_preview_retry")}
            variant="secondary"
            size="sm"
            onClick={() => void startLocalPreviewRun()}
            data-testid="local-preview-retry"
          />
        </div>
      )}
    </>
  );
}

/**
 * Center preview for the local-only converter page. Before generation it
 * shows the uploaded image while a bridge preview runs, then the bridge's 2D
 * preview or the async preview GLB in the shared Scene3D viewer, with the
 * bridge layer-image strip. Afterwards it shows the generated result with a
 * per-color-layer strip and a Three.js view of the 3MF that is still in
 * memory.
 */
export default function LocalPreviewPanel() {
  const { t } = useI18n();
  const imagePreviewUrl = useConverterStore((state) => state.imagePreviewUrl);
  const puzzleEnabled = useConverterStore((state) => state.puzzleEnabled);
  const modelSurfaceEnabled = useConverterStore((state) => state.modelSurfaceEnabled);
  const bridgeSessionId = useConverterStore((state) => state.sessionId);
  const bridgePreviewBaseUrl = useConverterStore(
    (state) => state.previewBaseImageUrl ?? state.previewImageUrl,
  );
  const bridgePreviewGlbUrl = useConverterStore((state) => state.previewGlbUrl);
  const previewGlbError = useConverterStore((state) => state.previewGlbError);
  const puzzleOverlayUrl = useConverterStore((state) => state.puzzleOverlayUrl);
  const layerImages = useConverterStore((state) => state.layerImages);
  const layerImagesSourceKey = useConverterStore((state) => state.layerImagesSourceKey);
  const layerImagesCurrentKey = useConverterStore(buildLayerImagesSourceKey);
  const openDialog = useLocalWasmUi((state) => state.openDialog);
  const previewRun = useLocalWasmUi((state) => state.previewRun);
  const { plan, result, preview } = useLocalWasmPlan();
  const [mode, setMode] = useState<LocalPreviewMode>("2d");
  const userChoseMode = useRef(false);
  const chooseMode = (next: LocalPreviewMode) => {
    userChoseMode.current = true;
    setMode(next);
  };
  const [selectedLayer, setSelectedLayer] = useState<number | null>(null);
  const [selectedBridgeLayer, setSelectedBridgeLayer] = useState<number | null>(null);
  useEffect(() => {
    setSelectedBridgeLayer(null);
  }, [bridgeSessionId]);
  const bridgePreviewActive = Boolean(bridgeSessionId && bridgePreviewBaseUrl);
  const bridgeLayerImages =
    layerImagesSourceKey === layerImagesCurrentKey ? layerImages : [];
  const selectedBridgeImage = selectedBridgeLayer != null
    ? bridgeLayerImages.find((layer) => layer.layer_index + 1 === selectedBridgeLayer) ?? null
    : null;
  const bridgeDisplayUrl = selectedBridgeImage?.url ?? bridgePreviewBaseUrl;
  const bridgePreviewLabel = selectedBridgeImage
    ? `${t("local_preview_layer_preview")} · ${selectedBridgeLayer}/${bridgeLayerImages.length}`
    : t("local_preview_top_layer");
  const glbErrorText = previewGlbError
    ? t(previewGlbError) === previewGlbError
      ? previewGlbError
      : t(previewGlbError)
    : null;

  const has3dPreview = Boolean(result?.viewerMeshes?.length || bridgePreviewGlbUrl);
  useEffect(() => {
    const previews = result?.layerPreviews ?? preview?.layerPreviews ?? [];
    setSelectedLayer(
      previews.length > 0 ? previews[previews.length - 1].layer : null,
    );
    if (!userChoseMode.current) {
      setMode(has3dPreview ? "3d" : "2d");
    }
  }, [result, preview, has3dPreview]);

  const layerPreviews = result?.layerPreviews ?? preview?.layerPreviews ?? [];
  const topLayer = layerPreviews.length > 0
    ? layerPreviews[layerPreviews.length - 1].layer
    : null;
  const activeLayer = selectedLayer != null &&
    layerPreviews.some((layer) => layer.layer === selectedLayer)
    ? selectedLayer
    : topLayer;
  const selectedLayerPreview = activeLayer != null
    ? layerPreviews.find((layer) => layer.layer === activeLayer) ?? null
    : null;
  // Keep the full-resolution top map for the default view; other layers and
  // the strip use the compact per-layer maps.
  const activeLayerPreview = activeLayer != null && activeLayer !== topLayer
    ? selectedLayerPreview
    : result?.preview ?? preview?.preview ?? selectedLayerPreview;
  const previewLabel = activeLayer != null && activeLayer !== topLayer
    ? `${t("local_preview_layer_preview")} · ${activeLayer}/${layerPreviews.length}`
    : t("local_preview_top_layer");

  const selectLayer = (layer: number) => {
    setSelectedLayer(layer);
    setMode("2d");
  };

  const selectBridgeLayer = (layer: number) => {
    setSelectedBridgeLayer(layer);
    setMode("2d");
  };

  const materialPreview = (className: string) => {
    if (activeLayerPreview) {
      return (
        <LocalWasmPreviewCanvas
          preview={activeLayerPreview}
          label={previewLabel}
          className={className}
        />
      );
    }
    if (imagePreviewUrl) {
      return (
        <img
          data-testid="local-preview-image"
          src={imagePreviewUrl}
          alt={t("local_preview_image_alt")}
          className={className}
        />
      );
    }
    return null;
  };

  const previewActive = preview != null || previewRun.running || previewRun.error != null;

  // Model surface uses the existing full 3D selector, which owns face picking,
  // artwork placement and rotation. Its upload/select routes run through the
  // same generic bridge as the rest of the local page.
  if (modelSurfaceEnabled) {
    return (
      <div
        data-testid="local-model-surface-scene"
        className="absolute inset-0"
      >
        <Scene3D />
      </div>
    );
  }

  return (
    <div
      data-testid="local-preview-panel"
      className="absolute inset-0 flex items-center justify-center overflow-hidden py-4"
      style={{
        paddingLeft: "calc(var(--lumina-left-dock-width, 0px) + 1rem)",
        paddingRight: "calc(var(--lumina-right-dock-width, 0px) + 1rem)",
      }}
    >
      {result ? (
        <section
          aria-label={t("local_preview_result_title")}
          className="flex h-full max-h-full min-h-0 w-full max-w-3xl flex-col items-center gap-2 overflow-y-auto text-center"
        >
          <div
            role="group"
            aria-label={t("local_preview_mode_label")}
            className="flex items-center gap-1 rounded-full border border-[var(--surface-card-outline)] bg-[var(--surface-card)] p-0.5"
          >
            <Button
              label={t("local_preview_2d")}
              variant="ghost"
              size="sm"
              active={mode === "2d"}
              onClick={() => chooseMode("2d")}
              data-testid="local-preview-mode-2d"
            />
            <Button
              label={t("local_preview_3d")}
              variant="ghost"
              size="sm"
              active={mode === "3d"}
              onClick={() => chooseMode("3d")}
              data-testid="local-preview-mode-3d"
            />
          </div>
          {mode === "3d" ? (
            <LocalScene3DPreview
              result={result}
              label={t("local_preview_3d_model")}
              fallback={materialPreview(
                "block h-auto max-h-full w-auto max-w-full rounded-md border border-[var(--surface-card-outline)] bg-[var(--surface-card)] object-contain",
              )}
              loadingLabel={t("local_preview_3d_loading")}
              unavailableLabel={t("local_preview_3d_unavailable")}
              failedLabel={t("local_preview_3d_failed")}
            />
          ) : (
            materialPreview(PREVIEW_MATERIAL_CLASS)
          )}
          <PreviewRunStatus />
          <LayerStrip
            layerPreviews={layerPreviews}
            activeLayer={activeLayer}
            onSelect={selectLayer}
          />
          <p className="text-[11px] font-medium leading-4 text-[var(--surface-text-muted)]">
            {mode === "3d"
              ? t("local_preview_3d_model")
              : activeLayerPreview
                ? previewLabel
                : t("local_preview_no_material_map")}
          </p>
          <div
            data-testid="local-preview-metadata"
            className="flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] leading-4 text-[var(--surface-text-muted)]"
          >
            <span>{result.stats.widthPx} × {result.stats.heightPx} {t("local_preview_pixels")}</span>
            <span>{t("local_preview_color_layers")}: {plan.colorLayers}</span>
            <span className="break-words">
              {t("local_wasm_materials")}: {plan.materialNames.join(" · ") || t("local_wasm_none")}
            </span>
            <span>{t("local_preview_file_size")}: {formatBytes(result.stats.archiveBytes)}</span>
          </div>
          <Button
            label={t("local_preview_view_result")}
            variant="secondary"
            size="sm"
            onClick={() => openDialog(false)}
            data-testid="local-preview-view-result"
          />
        </section>
      ) : bridgePreviewActive ? (
        <section
          aria-label={t("local_preview_preview_title")}
          data-testid="local-preview-bridge"
          className="flex max-h-full min-h-0 w-full max-w-3xl flex-col items-center gap-2 text-center"
        >
          <p className="text-xs font-semibold tracking-wide text-[var(--surface-text-muted)]">
            {puzzleEnabled
              ? t("puzzle_enable")
              : t("local_preview_preview_title")}
          </p>
          {bridgePreviewGlbUrl && (
            <div
              role="group"
              aria-label={t("local_preview_mode_label")}
              className="flex items-center gap-1 rounded-full border border-[var(--surface-card-outline)] bg-[var(--surface-card)] p-0.5"
            >
              <Button
                label={t("local_preview_2d")}
                variant="ghost"
                size="sm"
                active={mode === "2d"}
                onClick={() => chooseMode("2d")}
                data-testid="local-preview-bridge-mode-2d"
              />
              <Button
                label={t("local_preview_3d")}
                variant="ghost"
                size="sm"
                active={mode === "3d"}
                onClick={() => chooseMode("3d")}
                data-testid="local-preview-bridge-mode-3d"
              />
            </div>
          )}
          {mode === "3d" && bridgePreviewGlbUrl ? (
            <LocalScene3DPreview
              sourceModelUrl={bridgePreviewGlbUrl}
              label={t("local_preview_3d_model")}
              fallback={
                <img
                  data-testid="local-preview-bridge-base-3d-fallback"
                  src={bridgeDisplayUrl ?? undefined}
                  alt={bridgePreviewLabel}
                  className={PREVIEW_IMAGE_CLASS}
                />
              }
              loadingLabel={t("local_preview_3d_loading")}
              unavailableLabel={t("local_preview_3d_unavailable")}
              failedLabel={t("local_preview_3d_failed")}
            />
          ) : (
            <div className="relative block max-h-[62vh] max-w-full">
              <img
                data-testid="local-preview-bridge-base"
                src={bridgeDisplayUrl ?? undefined}
                alt={bridgePreviewLabel}
                className={PREVIEW_IMAGE_CLASS}
              />
              {puzzleOverlayUrl && !selectedBridgeImage && (
                <img
                  data-testid="local-preview-bridge-overlay"
                  src={puzzleOverlayUrl}
                  alt=""
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                />
              )}
            </div>
          )}
          <BridgeLayerStrip
            layers={bridgeLayerImages}
            activeLayer={selectedBridgeLayer}
            onSelect={selectBridgeLayer}
          />
          <p className="text-[11px] font-medium leading-4 text-[var(--surface-text-muted)]">
            {mode === "3d" && bridgePreviewGlbUrl
              ? t("local_preview_3d_model")
              : bridgeLayerImages.length > 0
                ? bridgePreviewLabel
                : t("local_preview_top_layer")}
          </p>
          {glbErrorText && (
            <p
              data-testid="local-preview-3d-error"
              role="status"
              className="max-w-xl text-[11px] leading-4 text-amber-700 dark:text-amber-300"
            >
              {previewGlbError === "local_preview_3d_failed"
                ? glbErrorText
                : `${t("local_preview_3d_failed")} ${glbErrorText}`}
            </p>
          )}
          {!bridgePreviewGlbUrl && !glbErrorText && (
            <p
              data-testid="local-preview-3d-pending"
              role="status"
              className="max-w-xl text-[11px] leading-4 text-[var(--surface-text-muted)]"
            >
              {t("local_preview_3d_loading")}
            </p>
          )}
          <p className="max-w-xl text-[11px] leading-4 text-[var(--surface-text-muted)]">
            {t("local_preview_image_hint")}
          </p>
        </section>
      ) : previewActive ? (
        <section
          aria-label={t("local_preview_preview_title")}
          data-testid="local-preview-run"
          className="flex max-h-full min-h-0 w-full max-w-3xl flex-col items-center gap-2 text-center"
        >
          <p className="text-xs font-semibold tracking-wide text-[var(--surface-text-muted)]">
            {t("local_preview_preview_title")}
          </p>
          {materialPreview(
            preview
              ? PREVIEW_MATERIAL_CLASS
              : PREVIEW_IMAGE_CLASS,
          )}
          <LayerStrip
            layerPreviews={layerPreviews}
            activeLayer={activeLayer}
            onSelect={selectLayer}
          />
          {preview && (
            <>
              <p className="text-[11px] font-medium leading-4 text-[var(--surface-text-muted)]">
                {activeLayerPreview ? previewLabel : t("local_preview_no_material_map")}
              </p>
              <div
                data-testid="local-preview-preview-metadata"
                className="flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] leading-4 text-[var(--surface-text-muted)]"
              >
                <span>
                  {preview.stats.widthPx} × {preview.stats.heightPx} {t("local_preview_pixels")}
                </span>
                <span>{t("local_preview_color_layers")}: {preview.stats.layers}</span>
                <span className="break-words">
                  {t("local_wasm_materials")}: {plan.materialNames.join(" · ") || t("local_wasm_none")}
                </span>
                <span>{t("local_wasm_quantize")}: {preview.stats.quantizeColors}</span>
              </div>
              <p className="max-w-xl text-[11px] leading-4 text-[var(--surface-text-muted)]">
                {t("local_preview_preview_note")}
              </p>
            </>
          )}
          <PreviewRunStatus />
        </section>
      ) : imagePreviewUrl ? (
        <div className="flex max-h-full min-h-0 max-w-full flex-col items-center gap-3 text-center">
          <img
            data-testid="local-preview-image"
            src={imagePreviewUrl}
            alt={t("local_preview_image_alt")}
            className={PREVIEW_IMAGE_CLASS}
          />
          <p className="text-xs leading-5 text-[var(--surface-text-muted)]">
            {t("local_preview_image_hint")}
          </p>
        </div>
      ) : (
        <div className="max-w-md rounded-2xl border border-[var(--surface-card-outline)] bg-[var(--surface-card)] px-5 py-4 text-center text-sm text-[var(--surface-text-muted)] backdrop-blur">
          {t("local_only_action_hint")}
        </div>
      )}
    </div>
  );
}
