import Button from "../components/ui/Button";
import { useI18n } from "../i18n/context";
import { useConverterStore } from "../stores/converter";
import LocalWasmPreviewCanvas from "./LocalWasmPreviewCanvas";
import { useLocalWasmPlan } from "./useLocalWasmPlan";
import { useLocalWasmUi } from "./uiStore";

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

/**
 * Center preview for the local-only converter page. Before generation it
 * shows the uploaded image; afterwards it shows the top-layer material map
 * from the retained result, with a link back to the export dialog. This is a
 * 2D preview; the page still has no local 3D scene.
 */
export default function LocalPreviewPanel() {
  const { t } = useI18n();
  const imagePreviewUrl = useConverterStore((state) => state.imagePreviewUrl);
  const openDialog = useLocalWasmUi((state) => state.openDialog);
  const { plan, result } = useLocalWasmPlan();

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
          {result.preview ? (
            <LocalWasmPreviewCanvas
              preview={result.preview}
              label={t("local_preview_top_layer")}
              className="block h-[min(48vh,30rem)] w-auto max-w-full rounded-lg border border-[var(--surface-card-outline)] bg-[var(--surface-card)] object-contain"
            />
          ) : imagePreviewUrl ? (
            <img
              data-testid="local-preview-image"
              src={imagePreviewUrl}
              alt={t("local_preview_image_alt")}
              className="block h-auto max-h-[48vh] w-auto max-w-full rounded-lg border border-[var(--surface-card-outline)] bg-[var(--surface-card)] object-contain"
            />
          ) : null}
          <p className="text-[11px] font-medium leading-4 text-[var(--surface-text-muted)]">
            {result.preview
              ? t("local_preview_top_layer")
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
