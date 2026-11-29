import { useEffect, useRef, useState, type ChangeEvent } from "react";
import Button from "../components/ui/Button";
import ResourceDialog from "../components/ui/ResourceDialog";
import TransientBanner from "../components/ui/TransientBanner";
import { StatusBanner } from "../components/ui/panelPrimitives";
import { useI18n } from "../i18n/context";
import { useConverterStore } from "../stores/converter";
import {
  MAX_LOCAL_LUT_BYTES,
  localLutSupportsColorMode,
  type LocalLutErrorCode,
} from "./localLutTypes";
import type { LocalLutEntry } from "./localLutStorage";
import { useLocalLutLibraryStore } from "./localLutLibraryStore";

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

const ERROR_KEYS: Record<LocalLutErrorCode, string> = {
  "unsupported-format": "local_lut_error_unsupported_format",
  "file-too-large": "local_lut_error_too_large",
  "read-failed": "local_lut_error_read",
  "invalid-json": "local_lut_error_invalid_json",
  "invalid-json-entries": "local_lut_error_invalid_json_entries",
  "invalid-npy": "local_lut_error_invalid_npy",
  "npy-order": "local_lut_error_npy_order",
  "npy-dtype": "local_lut_error_npy_dtype",
  "invalid-npz": "local_lut_error_invalid_npz",
  "npz-missing-rgb": "local_lut_error_invalid_npz",
  "lut-mode-unsupported": "local_lut_error_unsupported_mode",
  "lut-layer-count": "local_lut_error_invalid_lut",
  "lut-table-unsupported": "local_lut_error_invalid_lut",
  "lut-recipes-missing": "local_lut_error_invalid_lut",
  "lut-recipe-width": "local_lut_error_invalid_lut",
  "lut-recipe-member": "local_lut_error_invalid_lut",
  "lut-layer-order": "local_lut_error_invalid_lut",
  "lut-palette": "local_lut_error_invalid_lut",
  "lut-empty": "local_lut_error_invalid_lut",
  "storage-unavailable": "local_lut_error_storage",
  "storage-failed": "local_lut_error_storage",
  "quota-exceeded": "local_lut_error_storage",
};

function Swatches({ entry }: { entry: LocalLutEntry }) {
  const { t } = useI18n();
  const paletteHasHex = entry.palette.some((item) => item.hexColor);
  const paletteByHex = new Map(
    entry.palette
      .filter((item) => item.hexColor)
      .map((item) => [item.hexColor as string, item]),
  );
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-slate-500 dark:text-slate-400">
        {paletteHasHex ? t("local_lut_palette") : t("local_lut_rgb_samples")}
      </span>
      <div className="flex flex-wrap gap-1" data-testid="local-lut-swatches">
        {entry.swatches.map((hex, index) => {
          const paletteEntry = paletteByHex.get(hex);
          return (
            <span
              key={`${hex}:${index}`}
              title={paletteEntry ? `${paletteEntry.color} · ${hex}` : hex}
              className="h-5 w-5 rounded border border-black/10 dark:border-white/20"
              style={{ backgroundColor: hex }}
            />
          );
        })}
        {entry.swatches.length === 0 && (
          <span className="text-[11px] text-slate-400">{t("local_lut_no_palette")}</span>
        )}
      </div>
    </div>
  );
}

function field(label: string, value: string) {
  return (
    <>
      <dt className="text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="min-w-0 break-words text-slate-800 dark:text-slate-100">{value}</dd>
    </>
  );
}

export default function LocalLutLibrary() {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const items = useLocalLutLibraryStore((state) => state.items);
  const loading = useLocalLutLibraryStore((state) => state.loading);
  const importing = useLocalLutLibraryStore((state) => state.importing);
  const deletingId = useLocalLutLibraryStore((state) => state.deletingId);
  const error = useLocalLutLibraryStore((state) => state.error);
  const lastImportedName = useLocalLutLibraryStore((state) => state.lastImportedName);
  const load = useLocalLutLibraryStore((state) => state.load);
  const importFile = useLocalLutLibraryStore((state) => state.importFile);
  const remove = useLocalLutLibraryStore((state) => state.remove);
  const clearError = useLocalLutLibraryStore((state) => state.clearError);
  const clearLastImported = useLocalLutLibraryStore((state) => state.clearLastImported);
  const selectedLutId = useConverterStore((state) => state.localLutId);
  const setLocalLutSelection = useConverterStore(
    (state) => state.setLocalLutSelection,
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (open) void load();
  }, [load, open]);

  const handleUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    clearError();
    clearLastImported();
    void importFile(file);
  };

  const errorText = error
    ? t(ERROR_KEYS[error.code]).replace(
        "{max}",
        formatBytes(MAX_LOCAL_LUT_BYTES),
      )
    : null;
  const successText = lastImportedName
    ? t("local_lut_import_success").replace("{name}", lastImportedName)
    : null;

  return (
    <>
      <Button
        label={
          items.length > 0
            ? `${t("local_lut_open")} (${items.length})`
            : t("local_lut_open")
        }
        variant="secondary"
        className="w-full"
        onClick={() => setOpen(true)}
        data-testid="local-lut-open"
      />
      {open && (
        <ResourceDialog
          title={t("local_lut_title")}
          onClose={() => setOpen(false)}
          width="lg"
          footer={
            <div className="flex justify-end">
              <Button label={t("common_close")} onClick={() => setOpen(false)} />
            </div>
          }
        >
          <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
            {t("local_lut_intro")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              label={importing ? t("local_lut_importing") : t("local_lut_import")}
              variant="primary"
              loading={importing}
              onClick={() => inputRef.current?.click()}
              data-testid="local-lut-import"
            />
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {t("local_lut_accepts")}
            </span>
            <input
              ref={inputRef}
              type="file"
              accept=".json,.npy,.npz,.msgpack"
              className="hidden"
              data-testid="local-lut-file-input"
              onChange={handleUpload}
            />
          </div>

          <TransientBanner
            message={successText}
            data-testid="local-lut-success"
            onDismiss={clearLastImported}
          />
          {errorText && (
            <StatusBanner tone="error" role="alert" data-testid="local-lut-error">
              {errorText}
            </StatusBanner>
          )}

          {loading && items.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
              {t("local_lut_loading")}
            </p>
          ) : items.length === 0 ? (
            <p
              data-testid="local-lut-empty"
              className="rounded-xl border border-dashed border-[var(--surface-outline)] px-4 py-6 text-center text-sm text-slate-500 dark:text-slate-400"
            >
              {t("local_lut_empty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-3" data-testid="local-lut-list">
              {items.map((entry) => (
                <li
                  key={entry.id}
                  data-testid="local-lut-item"
                  className="rounded-xl border border-[var(--surface-card-outline)] bg-[var(--surface-well)] p-3"
                >
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-50">
                        {entry.name}
                      </p>
                      <p className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {entry.fileName}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        label={
                          selectedLutId === entry.id
                            ? t("local_lut_selected")
                            : t("local_lut_use")
                        }
                        variant={selectedLutId === entry.id ? "primary" : "secondary"}
                        size="sm"
                        title={t("local_lut_use_aria").replace("{name}", entry.name)}
                        onClick={() =>
                          setLocalLutSelection({
                            id: entry.id,
                            name: entry.name,
                            colorMode: entry.colorMode,
                          })
                        }
                        data-testid={`local-lut-use-${entry.id}`}
                      />
                      <Button
                        label={t("local_lut_delete")}
                        variant="secondary"
                        tone="danger"
                        size="sm"
                        loading={deletingId === entry.id}
                        disabled={deletingId === entry.id}
                        title={t("local_lut_delete_aria").replace("{name}", entry.name)}
                        onClick={() => void remove(entry.id)}
                        data-testid={`local-lut-delete-${entry.id}`}
                      />
                    </div>
                  </div>
                  {!localLutSupportsColorMode(entry.colorMode) && (
                    <p className="mt-1 text-[11px] leading-4 text-amber-700 dark:text-amber-300">
                      {t("local_lut_unsupported_generation")}
                    </p>
                  )}
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    {field(t("local_lut_color_mode"), entry.colorMode || t("local_lut_unknown"))}
                    {field(
                      t("local_lut_channels"),
                      entry.channelCount != null
                        ? String(entry.channelCount)
                        : t("local_lut_unknown"),
                    )}
                    {field(t("local_lut_color_count"), String(entry.colorCount))}
                    {field(t("local_lut_format"), entry.format.toUpperCase())}
                    {field(t("local_lut_size"), formatBytes(entry.byteLength))}
                    {field(
                      t("local_lut_imported"),
                      new Date(entry.importedAt).toLocaleString(),
                    )}
                  </dl>
                  <div className="mt-2">
                    <Swatches entry={entry} />
                  </div>
                </li>
              ))}
            </ul>
          )}

          <p className="text-[11px] leading-4 text-slate-500 dark:text-slate-400">
            {t("local_lut_storage_note")}
          </p>
        </ResourceDialog>
      )}
    </>
  );
}
