/**
 * The built stats database, kept in this browser (IndexedDB) so the next visit opens in a moment instead of
 * rebuilding. Keyed by "<user id>:<app>"; stale when the stored history changes (sha) or after 30 days (the
 * catalog's limit); cleared on sign-out.
 * Everything here is the person's own data on their own device.
 */
const DB_NAME = "my-media-shelf";
const STORE = "stats";

export interface CachedDb {
  sha: string;
  savedAt: number;
  bytes: Uint8Array;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  try {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const req = fn(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result as T);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return undefined; // storage blocked or full (private window): just rebuild each time
  }
}

export const cacheGet = (key: string) => run<CachedDb>("readonly", (s) => s.get(key));
export const cachePut = (key: string, v: CachedDb) => run<void>("readwrite", (s) => s.put(v, key));
export const cacheDelete = (key: string) => run<void>("readwrite", (s) => s.delete(key));
/** Forget everything (sign-out, account deletion). */
export const cacheClear = () => run<void>("readwrite", (s) => s.clear());
