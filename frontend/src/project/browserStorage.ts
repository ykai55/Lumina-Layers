/**
 * Generic IndexedDB primitives for project data.
 *
 * Project archives, recovery revisions and the recent-project catalog are
 * browser-owned data. This module only wraps database/transaction mechanics;
 * record shapes and lifetimes stay with their owning module.
 */

export function openBrowserDatabase(
  name: string,
  version: number,
  upgrade: (database: IDBDatabase, transaction: IDBTransaction | null) => void,
  label = name,
): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error(`${label} is unavailable in this browser`));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = () => upgrade(request.result, request.transaction);
    request.onblocked = () =>
      reject(new Error(`${label} is blocked by another browser tab`));
    request.onerror = () =>
      reject(new Error(`${label} could not be opened`, { cause: request.error }));
    request.onsuccess = () => resolve(request.result);
  });
}

export function browserRequest<T>(request: IDBRequest<T>, label = "Browser storage request"): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(new Error(`${label} failed`, { cause: request.error }));
  });
}

export function browserTransaction(transaction: IDBTransaction, label = "Browser storage transaction"): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = () =>
      reject(new Error(`${label} failed`, { cause: transaction.error }));
    transaction.oncomplete = () => resolve();
    transaction.onerror = fail;
    transaction.onabort = fail;
  });
}

export async function browserGet<T>(
  database: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
): Promise<T | null> {
  const transaction = database.transaction(storeName, "readonly");
  const done = browserTransaction(transaction);
  const [value] = await Promise.all([
    browserRequest(transaction.objectStore(storeName).get(key)),
    done,
  ]);
  return (value as T | undefined) ?? null;
}

export async function browserGetAll<T>(
  database: IDBDatabase,
  storeName: string,
): Promise<T[]> {
  const transaction = database.transaction(storeName, "readonly");
  const done = browserTransaction(transaction);
  const [values] = await Promise.all([
    browserRequest(transaction.objectStore(storeName).getAll()),
    done,
  ]);
  return values as T[];
}

export async function browserPut<T>(
  database: IDBDatabase,
  storeName: string,
  value: T,
): Promise<void> {
  const transaction = database.transaction(storeName, "readwrite");
  const done = browserTransaction(transaction);
  transaction.objectStore(storeName).put(value);
  await done;
}

export async function browserDelete(
  database: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
): Promise<void> {
  const transaction = database.transaction(storeName, "readwrite");
  const done = browserTransaction(transaction);
  transaction.objectStore(storeName).delete(key);
  await done;
}
