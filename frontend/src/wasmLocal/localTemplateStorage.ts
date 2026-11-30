/*
 * Browser-local custom 3MF template storage.
 *
 * IndexedDB keeps the metadata returned by the shared Python template parser,
 * plus the extracted project settings. The original 3MF geometry is not kept
 * and nothing here calls the conversion backend.
 */

import { requestLocalTemplateImport } from "./localExport";

const DATABASE_NAME = "lumina-local-3mf-templates-v1";
const DATABASE_VERSION = 1;
const STORE = "templates";

type TemplateImportRunner = (
  fileName: string,
  name: string,
  bytes: Uint8Array,
  slicerHint: string | null,
) => Promise<{
  metadata: Record<string, unknown>;
  settings: Record<string, unknown>;
}>;

let importRunner: TemplateImportRunner = requestLocalTemplateImport;

/** Replace only the Pyodide worker transport in tests. */
export function setLocalTemplateImportRunnerForTests(
  runner: TemplateImportRunner | null,
): void {
  importRunner = runner ?? requestLocalTemplateImport;
}

export const LOCAL_3MF_TEMPLATE_SCHEMA = "lumina-local-3mf-template-v1";

export interface Local3mfTemplateMetadata {
  id: string;
  name: string;
  printer_model: string;
  slicer: string;
  nozzle_diameter: string[];
  filament_count: number;
  source_slicer: string | null;
  source_version: string | null;
}

export interface Local3mfTemplateEntry extends Local3mfTemplateMetadata {
  fileName: string;
  importedAt: string;
  settings: Record<string, unknown>;
}

/** Self-describing payload written as the `.lum` template asset. */
export interface Local3mfTemplateAsset {
  schema: typeof LOCAL_3MF_TEMPLATE_SCHEMA;
  metadata: Local3mfTemplateMetadata;
  settings: Record<string, unknown>;
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is unavailable"));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onerror = () =>
      reject(new Error("Local 3MF template database could not be opened"));
    request.onblocked = () =>
      reject(new Error("Local 3MF template database is blocked by another browser tab"));
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
  });
}

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function textArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function metadataFromUnknown(
  raw: unknown,
  fallbackName: string,
): Local3mfTemplateMetadata {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const slicer = text(value.slicer);
  return {
    id: text(value.id) || newId(),
    name: text(value.name).trim() || fallbackName || "3MF template",
    printer_model: text(value.printer_model),
    slicer,
    nozzle_diameter: textArray(value.nozzle_diameter),
    filament_count:
      typeof value.filament_count === "number" && Number.isFinite(value.filament_count)
        ? value.filament_count
        : 0,
    source_slicer: text(value.source_slicer) || null,
    source_version: text(value.source_version) || null,
  };
}

function metadataFromSettings(
  settings: Record<string, unknown>,
  fallbackName: string,
): Local3mfTemplateMetadata {
  const slicer = text(settings._lumina_template_slicer);
  const filamentIds = Array.isArray(settings.filament_settings_id)
    ? settings.filament_settings_id
    : Array.isArray(settings.filament_colour)
      ? settings.filament_colour
      : [];
  return {
    id: newId(),
    name: fallbackName.trim() || "3MF template",
    printer_model: text(settings.printer_settings_id),
    slicer,
    nozzle_diameter: textArray(settings.nozzle_diameter),
    filament_count: filamentIds.length,
    source_slicer: null,
    source_version: null,
  };
}

function storageFailure(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error("Local 3MF template storage operation failed");
}

async function putTemplate(entry: Local3mfTemplateEntry): Promise<Local3mfTemplateEntry> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.onerror = () =>
        reject(new Error("Local 3MF template could not be saved"));
      transaction.onabort = transaction.onerror;
      transaction.oncomplete = () => resolve();
      transaction.objectStore(STORE).put(entry);
    });
    return entry;
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }
}

/** Parse a project 3MF in the pipeline worker and store its template settings. */
export async function importLocal3mfTemplateFile(
  file: File,
  name: string,
  slicerHint: string | null,
): Promise<Local3mfTemplateEntry> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error("3MF template file could not be read");
  }
  const parsed = await importRunner(
    file.name,
    name.trim() || file.name.replace(/\.3mf$/i, ""),
    bytes,
    slicerHint,
  );
  const metadata = metadataFromUnknown(parsed.metadata, name);
  return putTemplate({
    ...metadata,
    fileName: file.name,
    importedAt: new Date().toISOString(),
    settings: parsed.settings,
  });
}

/**
 * Store settings restored from a `.lum` template asset. The self-describing
 * envelope carries full metadata; a backend-authored settings document falls
 * back to its native project fields for the display summary.
 */
export async function importLocal3mfTemplateSettings(
  settings: Record<string, unknown>,
  metadata: unknown,
  fallbackName: string,
  fileName = "3mf-template.json",
): Promise<Local3mfTemplateEntry> {
  const envelopeMetadata =
    metadata && typeof metadata === "object"
      ? metadataFromUnknown(metadata, fallbackName)
      : null;
  const slicer = text(settings._lumina_template_slicer) || envelopeMetadata?.slicer || "";
  if (!slicer) {
    throw new Error(
      "Import a project 3MF containing printer and material settings, not a geometry-only 3MF",
    );
  }
  const resolved =
    envelopeMetadata && envelopeMetadata.slicer
      ? envelopeMetadata
      : { ...metadataFromSettings(settings, fallbackName), slicer };
  return putTemplate({
    ...resolved,
    fileName,
    importedAt: new Date().toISOString(),
    settings,
  });
}

export async function listLocal3mfTemplates(): Promise<Local3mfTemplateEntry[]> {
  const db = await openDatabase();
  try {
    const entries = await new Promise<Local3mfTemplateEntry[]>((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
      request.onerror = () =>
        reject(new Error("Local 3MF template list could not be read"));
      request.onsuccess = () => resolve(request.result as Local3mfTemplateEntry[]);
    });
    return entries.sort((left, right) =>
      right.importedAt.localeCompare(left.importedAt) ||
      left.name.localeCompare(right.name),
    );
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }
}

export async function getLocal3mfTemplate(
  id: string,
): Promise<Local3mfTemplateEntry | null> {
  const db = await openDatabase();
  try {
    const entry = await new Promise<Local3mfTemplateEntry | null>((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
      request.onerror = () =>
        reject(new Error("Local 3MF template could not be read"));
      request.onsuccess = () =>
        resolve((request.result as Local3mfTemplateEntry | undefined) ?? null);
    });
    return entry;
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }
}

export async function deleteLocal3mfTemplate(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.onerror = () =>
        reject(new Error("Local 3MF template could not be removed"));
      transaction.onabort = transaction.onerror;
      transaction.oncomplete = () => resolve();
      transaction.objectStore(STORE).delete(id);
    });
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }
}

/** Remove every browser-local template. */
export async function clearLocal3mfTemplateLibrary(): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.onerror = () =>
        reject(new Error("Local 3MF template library could not be cleared"));
      transaction.onabort = transaction.onerror;
      transaction.oncomplete = () => resolve();
      transaction.objectStore(STORE).clear();
    });
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }
}

/** Read either the local envelope or a backend settings document. */
export function parseLocal3mfTemplateAsset(value: unknown): {
  metadata: unknown;
  settings: Record<string, unknown>;
} {
  const document = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  if (!document) {
    throw new Error(
      "Import a project 3MF containing printer and material settings, not a geometry-only 3MF",
    );
  }
  if (isLocal3mfTemplateAsset(document)) {
    if (!document.settings || typeof document.settings !== "object") {
      throw new Error("The project's 3MF template settings are invalid");
    }
    return { metadata: document.metadata, settings: document.settings };
  }
  if (!text(document._lumina_template_slicer)) {
    throw new Error(
      "Import a project 3MF containing printer and material settings, not a geometry-only 3MF",
    );
  }
  return { metadata: null, settings: document };
}

/** Build the `.lum` asset so the settings and their display summary survive. */
export function buildLocal3mfTemplateAsset(entry: Local3mfTemplateEntry): Local3mfTemplateAsset {
  const {
    fileName: _fileName,
    importedAt: _importedAt,
    settings,
    ...metadata
  } = entry;
  return { schema: LOCAL_3MF_TEMPLATE_SCHEMA, metadata, settings };
}

export function isLocal3mfTemplateAsset(value: unknown): value is Local3mfTemplateAsset {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { schema?: unknown }).schema === LOCAL_3MF_TEMPLATE_SCHEMA,
  );
}
