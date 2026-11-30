/*
 * Browser-local LUT storage.
 *
 * IndexedDB keeps the original imported file bytes exactly as selected, plus
 * the metadata returned by the shared Python LUT manager. Nothing here calls
 * the conversion backend.
 */

import {
  MAX_LOCAL_LUT_BYTES,
  LocalLutError,
  type LocalLutFormat,
  type LocalLutPaletteEntry,
} from "./localLutTypes";
import { loadLocalLutMetadata } from "./localLutBridge";

const DATABASE_NAME = "lumina-local-luts-v1";
const DATABASE_VERSION = 1;
const META_STORE = "luts";
const FILE_STORE = "files";

export interface LocalLutEntry {
  id: string;
  name: string;
  fileName: string;
  format: LocalLutFormat;
  byteLength: number;
  importedAt: string;
  colorMode: string;
  channelCount: number | null;
  colorCount: number;
  palette: LocalLutPaletteEntry[];
  swatches: string[];
}

export interface LocalLutFile {
  entry: LocalLutEntry;
  bytes: ArrayBuffer;
}

interface StoredFile {
  id: string;
  bytes: ArrayBuffer;
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(
      new LocalLutError("storage-unavailable", "IndexedDB is unavailable"),
    );
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onerror = () =>
      reject(
        new LocalLutError("storage-failed", "Local LUT database could not be opened", {
          cause: request.error,
        }),
      );
    request.onblocked = () =>
      reject(
        new LocalLutError(
          "storage-failed",
          "Local LUT database is blocked by another browser tab",
        ),
      );
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(FILE_STORE)) {
        db.createObjectStore(FILE_STORE, { keyPath: "id" });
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

function storageFailure(
  error: unknown,
  fallbackCode: "storage-failed" | "quota-exceeded" = "storage-failed",
): LocalLutError {
  if (error instanceof LocalLutError) return error;
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name?: unknown }).name)
      : "";
  return new LocalLutError(
    name === "QuotaExceededError" ? "quota-exceeded" : fallbackCode,
    "Local LUT storage operation failed",
    { cause: error },
  );
}

/** Import one file, deriving metadata before anything is written. */
export async function importLocalLutFile(file: File): Promise<LocalLutEntry> {
  if (file.size > MAX_LOCAL_LUT_BYTES) {
    throw new LocalLutError(
      "file-too-large",
      `LUT file exceeds the ${MAX_LOCAL_LUT_BYTES} byte local limit`,
    );
  }

  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch (error) {
    throw new LocalLutError("read-failed", "LUT file could not be read", {
      cause: error,
    });
  }

  return importLocalLutBytes(file.name, bytes);
}

/** Import bytes produced in the browser, such as a merged LUT file. */
export async function importLocalLutBytes(
  fileName: string,
  input: ArrayBuffer | Uint8Array,
): Promise<LocalLutEntry> {
  const bytes =
    input instanceof Uint8Array
      ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
      : input;
  if (bytes.byteLength > MAX_LOCAL_LUT_BYTES) {
    throw new LocalLutError(
      "file-too-large",
      `LUT file exceeds the ${MAX_LOCAL_LUT_BYTES} byte local limit`,
    );
  }

  const parsed = await loadLocalLutMetadata(fileName, bytes);
  const entry: LocalLutEntry = {
    id: newId(),
    name: parsed.name,
    fileName,
    format: parsed.format,
    byteLength: bytes.byteLength,
    importedAt: new Date().toISOString(),
    colorMode: parsed.colorMode,
    channelCount: parsed.channelCount,
    colorCount: parsed.colorCount,
    palette: parsed.palette,
    swatches: parsed.swatches,
  };
  const storedFile: StoredFile = { id: entry.id, bytes };

  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([META_STORE, FILE_STORE], "readwrite");
      const failure = () => {
        const error = transaction.error;
        reject(
          storageFailure(
            error,
            error?.name === "QuotaExceededError" ? "quota-exceeded" : "storage-failed",
          ),
        );
      };
      transaction.onerror = failure;
      transaction.onabort = failure;
      transaction.oncomplete = () => resolve();
      transaction.objectStore(META_STORE).put(entry);
      transaction.objectStore(FILE_STORE).put(storedFile);
    });
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }

  return entry;
}

export async function listLocalLuts(): Promise<LocalLutEntry[]> {
  const db = await openDatabase();
  try {
    const entries = await new Promise<LocalLutEntry[]>((resolve, reject) => {
      const request = db.transaction(META_STORE, "readonly").objectStore(META_STORE).getAll();
      request.onerror = () =>
        reject(
          new LocalLutError("storage-failed", "Local LUT list could not be read", {
            cause: request.error,
          }),
        );
      request.onsuccess = () => resolve(request.result as LocalLutEntry[]);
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

export async function deleteLocalLut(id: string): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([META_STORE, FILE_STORE], "readwrite");
      const failure = () =>
        reject(
          new LocalLutError("storage-failed", "Local LUT could not be removed", {
            cause: transaction.error,
          }),
        );
      transaction.onerror = failure;
      transaction.onabort = failure;
      transaction.oncomplete = () => resolve();
      transaction.objectStore(META_STORE).delete(id);
      transaction.objectStore(FILE_STORE).delete(id);
    });
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }
}

/** Read the preserved original bytes for local LUT apply and project export. */
export async function getLocalLutFile(id: string): Promise<LocalLutFile | null> {
  const db = await openDatabase();
  try {
    const [entry, file] = await Promise.all([
      new Promise<LocalLutEntry | null>((resolve, reject) => {
        const request = db
          .transaction(META_STORE, "readonly")
          .objectStore(META_STORE)
          .get(id);
        request.onerror = () =>
          reject(
            new LocalLutError("storage-failed", "Local LUT could not be read", {
              cause: request.error,
            }),
          );
        request.onsuccess = () =>
          resolve((request.result as LocalLutEntry | undefined) ?? null);
      }),
      new Promise<StoredFile | null>((resolve, reject) => {
        const request = db
          .transaction(FILE_STORE, "readonly")
          .objectStore(FILE_STORE)
          .get(id);
        request.onerror = () =>
          reject(
            new LocalLutError("storage-failed", "Local LUT bytes could not be read", {
              cause: request.error,
            }),
          );
        request.onsuccess = () =>
          resolve((request.result as StoredFile | undefined) ?? null);
      }),
    ]);
    if (!entry || !file) return null;
    return { entry, bytes: file.bytes };
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }
}

/** Remove every local LUT. Used by tests and a future library reset action. */
export async function clearLocalLutLibrary(): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([META_STORE, FILE_STORE], "readwrite");
      transaction.onerror = () =>
        reject(
          new LocalLutError("storage-failed", "Local LUT library could not be cleared", {
            cause: transaction.error,
          }),
        );
      transaction.onabort = transaction.onerror;
      transaction.oncomplete = () => resolve();
      transaction.objectStore(META_STORE).clear();
      transaction.objectStore(FILE_STORE).clear();
    });
  } catch (error) {
    throw storageFailure(error);
  } finally {
    db.close();
  }
}
