import { useEffect, useState } from "react";
import Button from "../components/ui/Button";
import { useI18n } from "../i18n/context";
import { useConverterStore } from "../stores/converter";
import LocalWasm3DViewer from "./LocalWasm3DViewer";
import LocalWasmPreviewCanvas from "./LocalWasmPreviewCanvas";
import { useLocalWasmPlan } from "./useLocalWasmPlan";
import { useLocalWasmUi } from "./uiStore";

type LocalPreviewMode = "2d" | "3d";

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

/**
 * Center preview for the local-only converter page. Before generation it
 * shows the uploaded image; afterwards it shows a material map from the
 * retained result with a per-color-layer strip, or a Three.js view of the 3MF
 * that is still in memory. The page still has no backend scene or GLB.
 */
export default function LocalPreviewPanel() {
  const { t } = useI18n();
  const imagePreviewUrl = useConverterStore((state) => state.imagePreviewUrl);
  const openDialog = useLocalWasmUi((state) => state.openDialog);
  const { plan, result } = useLocalWasmPlan();
  const [mode, setMode] = useState<LocalPreviewMode>("2d");
  const [selectedLayer, setSelectedLayer] = useState<number | null>(null);

  useEffect(() => {
    setMode("2d");
    setSelectedLayer(
      result && result.layerPreviews.length > 0
        ? result.layerPreviews[result.layerPreviews.length - 1].layer
        : null,
    );
  }, [result]);

  const layerPreviews = result?.layerPreviews ?? [];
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
    : result?.preview ?? selectedLayerPreview;
  const previewLabel = activeLayer != null && activeLayer !== topLayer
    ? `${t("local_preview_layer_preview")} · ${activeLayer}/${layerPreviews.length}`
    : t("local_preview_top_layer");

  const selectLayer = (layer: number) => {
    setSelectedLayer(layer);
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
          className="flex max-h-full min-h-0 w-full max-w-3xl flex-col items-center gap-2 text-center"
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
              onClick={() => setMode("2d")}
              data-testid="local-preview-mode-2d"
            />
            <Button
              label={t("local_preview_3d")}
              variant="ghost"
              size="sm"
              active={mode === "3d"}
              onClick={() => setMode("3d")}
              data-testid="local-preview-mode-3d"
            />
          </div>
          {mode === "3d" ? (
            <LocalWasm3DViewer
              bytes={result.bytes}
              label={t("local_preview_3d_model")}
              fallback={materialPreview(
                "block h-auto max-h-full w-auto max-w-full rounded-md border border-[var(--surface-card-outline)] bg-[var(--surface-card)] object-contain",
              )}
              loadingLabel={t("local_preview_3d_loading")}
              unavailableLabel={t("local_preview_3d_unavailable")}
              failedLabel={t("local_preview_3d_failed")}
              resetLabel={t("local_preview_3d_reset")}
              hintLabel={t("local_preview_3d_drag_hint")}
            />
          ) : (
            materialPreview(
              "block h-[min(42vh,26rem)] w-auto max-w-full rounded-lg border border-[var(--surface-card-outline)] bg-[var(--surface-card)] object-contain",
            )
          )}
          {layerPreviews.length > 0 && (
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
                    onClick={() => selectLayer(layer.layer)}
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
          )}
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
      ) : imagePreviewUrl ? (
        <div className="flex max-h-full min-h-0 max-w-full flex-col items-center gap-3 text-center">
          <img
            data-testid="local-preview-image"
            src={imagePreviewUrl}
            alt={t("local_preview_image_alt")}
            className="block h-auto max-h-[62vh] w-auto max-w-full rounded-xl border border-[var(--surface-card-outline)] bg-[var(--surface-card)] object-contain"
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
