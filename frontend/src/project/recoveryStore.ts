import {
  browserDelete,
  browserGet,
  browserGetAll,
  browserPut,
  openBrowserDatabase,
} from "./browserStorage";
import type { ProjectSnapshot } from "./types";

const DATABASE_NAME = "lumina-project-recovery-v1";
const STORE_NAME = "snapshots";
const DATABASE_VERSION = 1;

export interface RecoveryRecord {
  key: string;
  projectId: string;
  revisionId: string;
  savedAt: string;
  snapshot: ProjectSnapshot;
}

export type RecoveryStorageErrorCode =
  | "unavailable"
  | "open-failed"
  | "save-failed"
  | "quota-exceeded"
  | "read-failed"
  | "remove-failed";

export class RecoveryStorageError extends Error {
  readonly code: RecoveryStorageErrorCode;

  constructor(
    code: RecoveryStorageErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message);
    if (options?.cause) this.cause = options.cause;
    this.name = "RecoveryStorageError";
    this.code = code;
  }
}

function storageError(
  code: RecoveryStorageErrorCode,
  message: string,
  error: unknown,
): RecoveryStorageError {
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name?: unknown }).name)
      : "";
  return new RecoveryStorageError(
    code === "save-failed" && name === "QuotaExceededError"
      ? "quota-exceeded"
      : code,
    message,
    { cause: error },
  );
}

function openDatabase(): Promise<IDBDatabase> {
  return openBrowserDatabase(
    DATABASE_NAME,
    DATABASE_VERSION,
    (db) => {
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    },
    "The project recovery database",
  ).catch((error) => {
    if (error instanceof RecoveryStorageError) throw error;
    throw storageError(
      error instanceof Error && /unavailable/i.test(error.message)
        ? "unavailable"
        : "open-failed",
      "Recovery database could not be opened",
      error,
    );
  });
}

export async function saveRecoverySnapshot(
  snapshot: ProjectSnapshot,
): Promise<void> {
  const db = await openDatabase();
  const record: RecoveryRecord = {
    key: snapshot.manifest.projectId + ":" + snapshot.manifest.revisionId,
    projectId: snapshot.manifest.projectId,
    revisionId: snapshot.manifest.revisionId,
    savedAt: new Date().toISOString(),
    snapshot,
  };
  try {
    await browserPut(db, STORE_NAME, record);
  } catch (error) {
    throw storageError("save-failed", "Recovery snapshot could not be saved", error);
  } finally {
    db.close();
  }
}

export async function loadRecoverySnapshot(
  projectId: string,
  revisionId: string,
): Promise<RecoveryRecord | null> {
  const db = await openDatabase();
  try {
    return await browserGet<RecoveryRecord>(
      db,
      STORE_NAME,
      projectId + ":" + revisionId,
    );
  } catch (error) {
    throw storageError("read-failed", "Recovery snapshot could not be read", error);
  } finally {
    db.close();
  }
}

export async function removeRecoverySnapshot(
  projectId: string,
  revisionId: string,
): Promise<void> {
  const db = await openDatabase();
  try {
    await browserDelete(db, STORE_NAME, projectId + ":" + revisionId);
  } catch (error) {
    throw storageError(
      "remove-failed",
      "Recovery snapshot could not be removed",
      error,
    );
  } finally {
    db.close();
  }
}

export async function listRecoverySnapshots(): Promise<RecoveryRecord[]> {
  const db = await openDatabase();
  try {
    const records = await browserGetAll<RecoveryRecord>(db, STORE_NAME);
    return records.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch (error) {
    throw storageError(
      "read-failed",
      "Recovery snapshots could not be read",
      error,
    );
  } finally {
    db.close();
  }
}

/** Revisions are the immutable snapshots already kept for recovery. */
export async function listProjectRevisions(
  projectId?: string | null,
): Promise<RecoveryRecord[]> {
  const records = await listRecoverySnapshots();
  return projectId
    ? records.filter((record) => record.projectId === projectId)
    : records;
}
