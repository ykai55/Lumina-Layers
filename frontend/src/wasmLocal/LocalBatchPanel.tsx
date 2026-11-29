import { useEffect, useMemo } from "react";
import { useI18n } from "../i18n/context";
import { useConverterStore } from "../stores/converter";
import { useSettingsStore } from "../stores/settingsStore";
import Button from "../components/ui/Button";
import type { LocalWasmIssue } from "./prepareLocalExport";
import {
  localBatchPlanSignature,
  planLocalBatch,
  type LocalBatchFilePlan,
} from "./localBatch";
import {
  useLocalBatchStore,
  type LocalBatchFileState,
  type LocalBatchStatus,
} from "./localBatchStore";
import { useLocalWasmUi } from "./uiStore";

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function issueText(issue: LocalWasmIssue, t: (key: string) => string): string {
  const text = t(issue.key);
  return issue.detail ? `${text} (${issue.detail})` : text;
}

function statusLabelKey(status: LocalBatchStatus): string {
  return `local_batch_status_${status}`;
}

const STATUS_CLASS: Record<LocalBatchStatus, string> = {
  pending: "text-slate-500 dark:text-slate-400",
  running: "text-blue-700 dark:text-blue-300",
  success: "text-emerald-700 dark:text-emerald-300",
  failed: "text-red-700 dark:text-red-300",
  skipped: "text-amber-700 dark:text-amber-300",
  cancelled: "text-slate-500 dark:text-slate-400",
};

function PreviewRow({
  item,
  t,
}: {
  item: LocalBatchFilePlan;
  t: (key: string) => string;
}) {
  return (
    <li className="flex flex-col gap-1 border-t border-[color:var(--surface-divider)] px-2 py-1.5 text-xs first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-slate-700 dark:text-slate-200">{item.file.name}</span>
        <span className={STATUS_CLASS[item.available ? "pending" : "skipped"]}>
          {t(statusLabelKey(item.available ? "pending" : "skipped"))}
        </span>
      </div>
      {item.issues.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-amber-700 dark:text-amber-300">
          {item.issues.map((issue) => (
            <li key={`${issue.key}:${issue.detail || ""}`}>{issueText(issue, t)}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

function RunRow({
  item,
  t,
}: {
  item: LocalBatchFileState;
  t: (key: string) => string;
}) {
  return (
    <li className="flex flex-col gap-1 border-t border-[color:var(--surface-divider)] px-2 py-1.5 text-xs first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-slate-700 dark:text-slate-200">{item.sourceName}</span>
        <span className={STATUS_CLASS[item.status]}>{t(statusLabelKey(item.status))}</span>
      </div>
      {item.progress && (
        <span className="truncate text-[11px] text-slate-500 dark:text-slate-400">
          {item.progress}
        </span>
      )}
      {item.output && (
        <span className="break-all font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
          {item.output}
          {item.bytes != null ? ` · ${formatBytes(item.bytes)}` : ""}
        </span>
      )}
      {item.error && (
        <span className="break-words text-[11px] text-red-700 dark:text-red-300">
          {t(item.error) === item.error ? item.error : t(item.error)}
        </span>
      )}
      {item.issues.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-amber-700 dark:text-amber-300">
          {item.issues.map((issue) => (
            <li key={`${issue.key}:${issue.detail || ""}`}>{issueText(issue, t)}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Local batch action and per-file status. It lives in the LOCAL_ONLY action
 * bar and never opens the single-image dialog; the ZIP itself is assembled
 * after the sequential queue finishes.
 */
export default function LocalBatchPanel() {
  const { t } = useI18n();
  const converter = useConverterStore();
  const settings = useSettingsStore();
  const highFidelity = useLocalWasmUi((state) => state.highFidelity);
  const previewRunning = useLocalWasmUi((state) => state.previewRun.running);
  const running = useLocalBatchStore((state) => state.running);
  const files = useLocalBatchStore((state) => state.files);
  const result = useLocalBatchStore((state) => state.result);
  const error = useLocalBatchStore((state) => state.error);
  const signature = useLocalBatchStore((state) => state.signature);
  const start = useLocalBatchStore((state) => state.start);
  const cancel = useLocalBatchStore((state) => state.cancel);
  const reset = useLocalBatchStore((state) => state.reset);

  const plan = useMemo(
    () => planLocalBatch(converter, settings, highFidelity ? 0.2 : 0.4),
    [converter, settings, highFidelity],
  );
  const currentSignature = useMemo(() => localBatchPlanSignature(plan), [plan]);
  const hasAvailable = plan.files.some((item) => item.available);

  useEffect(() => {
    if (!running && signature && signature !== currentSignature) reset();
  }, [currentSignature, reset, running, signature]);

  const download = () => {
    if (!result) return;
    const url = URL.createObjectURL(
      new Blob([result.bytes], { type: "application/zip" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = result.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div
      className="flex flex-col gap-2 rounded-xl border border-slate-200/70 bg-slate-50/60 p-3 text-xs dark:border-slate-700/70 dark:bg-slate-900/35"
      data-testid="local-batch-panel"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          label={t("local_batch_generate")}
          variant="primary"
          onClick={() => void start()}
          disabled={
            running ||
            previewRunning ||
            converter.isLoading ||
            converter.isGenerating ||
            !hasAvailable
          }
          loading={running}
          className="min-h-9 flex-1 px-4 py-2"
          data-testid="local-batch-generate"
        />
        {running && (
          <Button
            label={t("local_batch_cancel")}
            variant="secondary"
            onClick={cancel}
            data-testid="local-batch-cancel"
          />
        )}
      </div>
      <p className="leading-5 text-slate-500 dark:text-slate-400">
        {t("local_batch_hint").replace("{count}", String(plan.files.length))}
      </p>
      {!hasAvailable && (
        <p className="leading-5 text-amber-700 dark:text-amber-300">
          {t("local_batch_all_unavailable")}
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-300/70 bg-red-50/80 p-2 text-red-800 dark:border-red-800/60 dark:bg-red-950/30 dark:text-red-200"
        >
          {t(error) === error ? error : t(error)}
        </div>
      )}

      {files.length > 0 ? (
        <ul
          className="flex max-h-64 flex-col overflow-y-auto pr-1"
          aria-label={t("local_batch_file_list_label")}
        >
          {files.map((item) => (
            <RunRow key={`${item.index}:${item.sourceName}`} item={item} t={t} />
          ))}
        </ul>
      ) : (
        plan.files.length > 0 && (
          <ul
            className="flex max-h-64 flex-col overflow-y-auto pr-1"
            aria-label={t("local_batch_file_list_label")}
          >
            {plan.files.map((item) => (
              <PreviewRow key={`${item.index}:${item.file.name}`} item={item} t={t} />
            ))}
          </ul>
        )
      )}

      {result && (
        <div className="rounded-lg border border-emerald-300/70 bg-emerald-50/70 p-3 text-emerald-900 dark:border-emerald-800/60 dark:bg-emerald-950/25 dark:text-emerald-100">
          <p className="font-semibold">
            {t("local_batch_result_summary")
              .replace("{succeeded}", String(result.manifest.summary.succeeded))
              .replace("{total}", String(result.manifest.summary.total))}
          </p>
          {result.manifest.summary.failed + result.manifest.summary.skipped > 0 && (
            <p className="mt-1 text-amber-800 dark:text-amber-200">
              {t("local_batch_result_failures")
                .replace(
                  "{failed}",
                  String(result.manifest.summary.failed + result.manifest.summary.skipped),
                )}
            </p>
          )}
          <p className="mt-1 break-all font-mono text-[11px]">{result.filename}</p>
          <p className="mt-1 text-[11px] leading-5 text-emerald-900/75 dark:text-emerald-200/75">
            {t("local_batch_result_note")}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              label={t("local_batch_download")}
              variant="primary"
              onClick={download}
              data-testid="local-batch-download"
            />
            <Button
              label={t("local_batch_clear")}
              variant="secondary"
              onClick={reset}
              data-testid="local-batch-clear"
            />
          </div>
        </div>
      )}
    </div>
  );
}
