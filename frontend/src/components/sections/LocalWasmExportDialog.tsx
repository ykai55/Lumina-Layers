import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../i18n/context";
import { useConverterStore } from "../../stores/converter";
import { useSettingsStore } from "../../stores/settingsStore";
import Button from "../ui/Button";
import Checkbox from "../ui/Checkbox";
import CloseButton from "../ui/CloseButton";
import {
  buildLocalWasmInput,
  inspectLocalWasm,
  type LocalWasmIssue,
} from "../../wasmLocal/prepareLocalExport";
import {
  cancelLocalWasm,
  generateLocalProduction3mf,
  isLocalWasmRunning,
  type LocalWasmPreview,
  type LocalWasmProgress,
} from "../../wasmLocal/localExport";
import { useLocalWasmUi } from "../../wasmLocal/uiStore";

interface LocalWasmExportDialogProps {
  open: boolean;
  onClose: () => void;
  autoStart?: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function issueText(issue: LocalWasmIssue, t: (key: string) => string): string {
  const text = t(issue.key);
  return issue.detail ? `${text} (${issue.detail})` : text;
}

function fileIdentity(file: File | null): string {
  return file ? `${file.name}:${file.size}:${file.lastModified}` : "";
}

function MaterialPreview({ preview, label }: { preview: LocalWasmPreview; label: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    if (preview.width <= 0 || preview.height <= 0) return;
    if (preview.rgba.length !== preview.width * preview.height * 4) return;
    const image = context.createImageData(preview.width, preview.height);
    image.data.set(preview.rgba);
    context.putImageData(image, 0, 0);
  }, [preview]);

  return (
    <canvas
      ref={canvasRef}
      width={preview.width}
      height={preview.height}
      role="img"
      aria-label={label}
      className="block h-44 w-full rounded-lg border border-emerald-900/10 bg-white object-contain dark:border-emerald-200/10"
      style={{ imageRendering: "pixelated" }}
    />
  );
}

const PRINTER_LABELS: Record<string, string> = {
  "bambu-lab-a1-mini": "Bambu Lab A1 mini",
  "bambu-lab-a1": "Bambu Lab A1",
  "bambu-lab-a2l": "Bambu Lab A2L",
  "bambu-lab-p1p": "Bambu Lab P1P",
  "bambu-lab-p1s": "Bambu Lab P1S",
  "bambu-lab-p2s": "Bambu Lab P2S",
  "bambu-lab-x1": "Bambu Lab X1",
  "bambu-lab-x1-carbon": "Bambu Lab X1 Carbon",
  "bambu-lab-x1e": "Bambu Lab X1E",
  "bambu-lab-x2d": "Bambu Lab X2D",
  "bambu-lab-h2c": "Bambu Lab H2C",
  "bambu-lab-h2d": "Bambu Lab H2D",
  "bambu-lab-h2d-pro": "Bambu Lab H2D Pro",
  "bambu-lab-h2s": "Bambu Lab H2S",
  "bambu-lab-h3c": "Bambu Lab H3C",
};

function printerLabel(id: string): string {
  const normalized = id.replace(/^bambu-(?!lab-)/, "bambu-lab-");
  return PRINTER_LABELS[normalized] || id;
}

export default function LocalWasmExportDialog({ open, onClose, autoStart = false }: LocalWasmExportDialogProps) {
  const { t } = useI18n();
  const converter = useConverterStore();
  const settings = useSettingsStore();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<LocalWasmProgress[]>([]);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastResult = useLocalWasmUi((state) => state.lastResult);
  const setLastResult = useLocalWasmUi((state) => state.setLastResult);
  const [runtimeReady, setRuntimeReady] = useState<boolean | null>(null);
  const [highFidelity, setHighFidelity] = useState(() => {
    try {
      return localStorage.getItem("lumina_localWasmHighFidelity") === "1";
    } catch {
      return false;
    }
  });
  const dialogRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const autoStarted = useRef(false);

  const pixelScaleMm = highFidelity ? 0.2 : 0.4;
  const plan = useMemo(
    () => inspectLocalWasm(converter, settings, pixelScaleMm),
    [converter, settings, pixelScaleMm],
  );
  const planKey = useMemo(
    () => JSON.stringify([
      converter.projectSourceKey,
      fileIdentity(converter.imageFile),
      fileIdentity(converter.projectMaterialArchiveFile),
      plan.title,
      plan.targetWidthMm,
      plan.targetHeightMm,
      plan.meshWidth,
      plan.meshHeight,
      plan.pixelScaleMm,
      plan.colorLayers,
      plan.backingLayers,
      plan.layerHeightMm,
      plan.backingIndex,
      plan.materialDirectories,
      plan.printerModel,
      plan.nozzleSize,
      plan.buildPlateId,
    ]),
    [converter, plan],
  );
  const result = lastResult?.planKey === planKey ? lastResult.result : null;

  useEffect(() => {
    if (lastResult && lastResult.planKey !== planKey) setLastResult(null);
  }, [lastResult, planKey, setLastResult]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setProgress([]);
    setRuntimeReady(null);
    let active = true;
    fetch("/wasm-local/manifest.json")
      .then(async (response) => {
        if (!response.ok) return null;
        return await response.json() as { schema?: string; syncedAt?: string } | null;
      })
      .then((manifest) => {
        const ready = manifest?.schema === "lumina-wasm-local-v1";
        if (active) setRuntimeReady(ready);
        if (ready && "serviceWorker" in navigator) {
          const version = manifest?.syncedAt || "v1";
          navigator.serviceWorker
            .register(`/sw.js?runtime=${encodeURIComponent(version)}`, { scope: "/" })
            .catch(() => {
              // Runtime caching is best-effort; the local path still works online.
            });
        }
      })
      .catch(() => { if (active) setRuntimeReady(false); });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (!open || !result) {
      setDownloadUrl(null);
      return;
    }
    const copy = result.bytes.buffer.slice(
      result.bytes.byteOffset,
      result.bytes.byteOffset + result.bytes.byteLength,
    ) as ArrayBuffer;
    const url = URL.createObjectURL(new Blob([copy], { type: "model/3mf" }));
    setDownloadUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [open, result]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, [open, busy, onClose]);

  const updateHighFidelity = useCallback((value: boolean) => {
    setHighFidelity(value);
    try {
      localStorage.setItem("lumina_localWasmHighFidelity", value ? "1" : "0");
    } catch {
      // localStorage is best-effort.
    }
  }, []);

  const start = useCallback(async () => {
    if (busy || !plan.available || runtimeReady !== true) return;
    setBusy(true);
    setError(null);
    setLastResult(null);
    setProgress([{ text: t("local_wasm_progress_reading_materials"), phase: "prepare" }]);
    try {
      const state = useConverterStore.getState();
      const currentSettings = useSettingsStore.getState();
      const { input } = await buildLocalWasmInput(state, currentSettings, pixelScaleMm);
      if (!mounted.current) return;
      setProgress((items) => [
        ...items,
        { text: t("local_wasm_progress_starting"), phase: "catalog" },
      ]);
      const generated = await generateLocalProduction3mf(input, (event) => {
        if (!mounted.current) return;
        setProgress((items) => {
          const next = [...items, event];
          return next.length > 12 ? next.slice(-12) : next;
        });
      });
      // Keep the finished file even if the dialog unmounted while it was writing.
      setLastResult({ result: generated, planKey });
      if (!mounted.current) return;
      setProgress((items) => [
        ...items,
        { text: `${t("local_wasm_progress_done")} · ${formatBytes(generated.bytes.length)}`, phase: "done" },
      ]);
    } catch (cause) {
      if (!mounted.current) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(t(message) === message ? message : t(message));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [busy, plan.available, planKey, pixelScaleMm, runtimeReady, setLastResult, t]);

  useEffect(() => {
    if (!open) {
      autoStarted.current = false;
      return;
    }
    // Reopening shows the last completed file for this plan; a new run still
    // needs an explicit "Generate again" (or a plan change).
    if (result) {
      autoStarted.current = true;
      return;
    }
    if (!autoStart || autoStarted.current || busy || runtimeReady !== true || !plan.available) {
      return;
    }
    if (isLocalWasmRunning()) return;
    autoStarted.current = true;
    void start();
  }, [autoStart, busy, open, plan.available, result, runtimeReady, start]);

  const download = useCallback(() => {
    if (!downloadUrl || !result) return;
    const anchor = document.createElement("a");
    anchor.href = downloadUrl;
    anchor.download = result.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }, [downloadUrl, result]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ background: "var(--surface-scrim)" }}
      onClick={() => { if (!busy) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="local-wasm-title"
        aria-busy={busy}
        tabIndex={-1}
        data-testid="local-wasm-dialog"
        className="panel-card flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl text-slate-800 outline-none dark:text-slate-100"
        style={{ background: "var(--surface-panel-strong)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-4 px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="local-wasm-title" className="text-base font-semibold">
                {t("local_wasm_title")}
              </h2>
            </div>
            <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
              {t("local_wasm_intro")}
            </p>
          </div>
          <CloseButton label={t("local_wasm_close")} onClick={onClose} disabled={busy} />
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-xl border border-slate-200/70 bg-slate-50/70 p-4 text-xs dark:border-slate-700/70 dark:bg-slate-900/40">
            <dt className="text-slate-500 dark:text-slate-400">{t("local_wasm_size")}</dt>
            <dd className="font-medium">
              {plan.targetWidthMm.toFixed(1)} × {plan.targetHeightMm.toFixed(1)} mm
              <span className="ml-2 font-normal text-slate-500 dark:text-slate-400">
                {plan.meshWidth} × {plan.meshHeight} px · {plan.pixelScaleMm.toFixed(2)} mm/px
              </span>
            </dd>
            <dt className="text-slate-500 dark:text-slate-400">{t("local_wasm_layers")}</dt>
            <dd className="font-medium">
              {plan.colorLayers} × {plan.layerHeightMm} mm +{" "}
              {plan.backingLayers} × {plan.layerHeightMm} mm
              <span className="ml-2 font-normal text-slate-500 dark:text-slate-400">
                {plan.backingMm.toFixed(2)} mm
              </span>
            </dd>
            <dt className="text-slate-500 dark:text-slate-400">{t("local_wasm_materials")}</dt>
            <dd className="font-medium break-words">
              {plan.materialNames.length > 0 ? plan.materialNames.join(" · ") : t("local_wasm_none")}
            </dd>
            <dt className="text-slate-500 dark:text-slate-400">{t("local_wasm_backing")}</dt>
            <dd className="font-medium">{plan.backingName || t("local_wasm_backing_inferred")}</dd>
            <dt className="text-slate-500 dark:text-slate-400">{t("local_wasm_device")}</dt>
            <dd className="font-medium">
              {printerLabel(plan.printerModel)} · {plan.nozzleSize} mm · BambuStudio 02.09.01.70
            </dd>
          </dl>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Checkbox
              label={t("local_wasm_high_fidelity")}
              checked={highFidelity}
              onChange={updateHighFidelity}
              disabled={busy}
              tooltip={t("local_wasm_high_fidelity_hint")}
            />
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {t("local_wasm_high_fidelity_note")}
            </span>
          </div>

          {(plan.issues.length > 0 || runtimeReady === false) && (
            <div className="mt-3 rounded-xl border border-amber-300/70 bg-amber-50/80 p-3 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-200">
              <p className="font-semibold">{t("local_wasm_issues_title")}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {runtimeReady === false && <li>{t("local_wasm_issue_runtime_missing")}</li>}
                {plan.issues.map((issue) => (
                  <li key={`${issue.key}:${issue.detail || ""}`}>{issueText(issue, t)}</li>
                ))}
              </ul>
            </div>
          )}

          {plan.warnings.length > 0 && (
            <ul className="mt-3 space-y-1 text-[11px] leading-5 text-slate-500 dark:text-slate-400">
              {plan.warnings.map((warning) => (
                <li key={warning.key}>· {issueText(warning, t)}</li>
              ))}
            </ul>
          )}

          {progress.length > 0 && (
            <div className="mt-3 rounded-xl border border-slate-200/70 bg-white/60 p-3 dark:border-slate-700/70 dark:bg-slate-950/30">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-semibold">{t("local_wasm_progress_title")}</p>
                {busy && <span className="text-[11px] text-slate-500">{t("local_wasm_running")}</span>}
              </div>
              <ol className="mt-2 max-h-40 space-y-1 overflow-y-auto font-mono text-[11px] leading-5 text-slate-600 dark:text-slate-300">
                {progress.map((item, index) => (
                  <li key={`${index}:${item.text}`} className={index === progress.length - 1 ? "font-semibold" : ""}>
                    {item.text}
                  </li>
                ))}
              </ol>
            </div>
          )}

          {error && (
            <div role="alert" className="mt-3 rounded-xl border border-red-300/70 bg-red-50/80 p-3 text-xs text-red-800 dark:border-red-800/60 dark:bg-red-950/30 dark:text-red-200">
              {error}
            </div>
          )}

          {result && (
            <div className="mt-3 rounded-xl border border-emerald-300/70 bg-emerald-50/70 p-4 text-xs dark:border-emerald-800/60 dark:bg-emerald-950/25">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                  {result.stats.production ? t("local_wasm_result_production") : t("local_wasm_result_core")}
                </p>
                <span className="rounded-full bg-white/70 px-2 py-0.5 font-mono text-[11px] text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">
                  {result.stats.production ? "Production" : "Core"} · {formatBytes(result.stats.archiveBytes)}
                </span>
              </div>
              <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-start">
                {result.preview && (
                  <figure className="w-full max-w-[180px] shrink-0">
                    <MaterialPreview
                      preview={result.preview}
                      label={`${t("local_wasm_materials")} · ${result.preview.width} × ${result.preview.height} px`}
                    />
                    <figcaption className="mt-1 text-[11px] text-emerald-800/70 dark:text-emerald-300/70">
                      {t("local_wasm_materials")} · {result.preview.width} × {result.preview.height} px
                    </figcaption>
                  </figure>
                )}
                <dl className="grid min-w-0 flex-1 grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[11px]">
                  <dt className="text-emerald-800/70 dark:text-emerald-300/70">{t("local_wasm_result_file")}</dt>
                  <dd className="font-mono break-all">{result.filename}</dd>
                  <dt className="text-emerald-800/70 dark:text-emerald-300/70">SHA-256</dt>
                  <dd className="font-mono break-all" title={result.sha256}>{result.sha256.slice(0, 24)}…</dd>
                  <dt className="text-emerald-800/70 dark:text-emerald-300/70">{t("local_wasm_result_mesh")}</dt>
                  <dd>
                    {result.stats.vertices.toLocaleString()} V / {result.stats.triangles.toLocaleString()} T ·{" "}
                    {result.stats.allWatertight ? t("local_wasm_result_watertight") : t("local_wasm_result_not_watertight")} ·{" "}
                    {result.stats.volume.toFixed(1)} mm³
                  </dd>
                  <dt className="text-emerald-800/70 dark:text-emerald-300/70">{t("local_wasm_result_metadata")}</dt>
                  <dd>
                    {result.stats.fatcat
                      ? `${result.stats.fatcat.projectKeys} keys · ${result.stats.fatcat.customParts} parts${
                          result.stats.fatcat.tower
                            ? ` · tower ${result.stats.fatcat.tower.xMm}/${result.stats.fatcat.tower.yMm}`
                            : ""
                        }`
                      : t("local_wasm_none")}
                  </dd>
                  <dt className="text-emerald-800/70 dark:text-emerald-300/70">{t("local_wasm_result_timing")}</dt>
                  <dd>
                    {t("local_wasm_result_total")} {(result.timings.totalMs / 1000).toFixed(2)} s
                    {result.timings.pipelineMs != null && ` · ${t("local_wasm_result_pipeline")} ${(result.timings.pipelineMs / 1000).toFixed(2)} s`}
                    {result.timings.meshMs != null && ` · ${t("local_wasm_result_mesh_stage")} ${(result.timings.meshMs / 1000).toFixed(2)} s`}
                    {result.timings.writeMs != null && ` · ${t("local_wasm_result_write")} ${(result.timings.writeMs / 1000).toFixed(2)} s`}
                  </dd>
                </dl>
              </div>
              {result.warnings.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-[11px] text-amber-800 dark:text-amber-200">
                  {result.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  label={t("local_wasm_download")}
                  variant="primary"
                  onClick={download}
                  disabled={!downloadUrl}
                  data-testid="local-wasm-download"
                />
                <Button
                  label={t("local_wasm_generate_again")}
                  variant="secondary"
                  onClick={() => void start()}
                  disabled={busy}
                />
              </div>
              <p className="mt-2 text-[11px] text-emerald-900/70 dark:text-emerald-200/70">
                {t("local_wasm_result_note")}
              </p>
            </div>
          )}

          {!result && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                label={busy ? t("local_wasm_running") : t("local_wasm_start")}
                variant="primary"
                onClick={() => void start()}
                loading={busy}
                disabled={!plan.available || busy || runtimeReady !== true}
                data-testid="local-wasm-start"
              />
              {busy && (
                <Button
                  label={t("local_wasm_cancel")}
                  variant="secondary"
                  onClick={cancelLocalWasm}
                  data-testid="local-wasm-cancel"
                />
              )}
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {plan.usesEmbeddedMaterials
                  ? t("local_wasm_materials_embedded")
                  : t("local_wasm_materials_remote")}
              </span>
            </div>
          )}
        </div>
      </div>
      <div
        className="pointer-events-none fixed bottom-4 right-4 z-[10000] flex items-center gap-2 rounded-full border border-slate-300/70 bg-white/90 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-600 backdrop-blur dark:border-slate-700/70 dark:bg-slate-900/85 dark:text-slate-300"
        data-testid="local-wasm-mode-badge"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
        {t("local_wasm_frontend_mode")}
      </div>
    </div>,
    document.body,
  );
}
