/**
 * What the stats engine keeps in this browser (IndexedDB) between visits, keyed "<user id>:<app>" and cleared
 * on sign-out. Everything here is the person's own data on their own device.
 *   stats    the built stats database, so the next visit opens in a moment instead of rebuilding; good while
 *            the stored history is unchanged (sha) and until 30 days after its oldest catalog fact
 *   catalog  the catalog facts already looked up (shared/src/youtube/catalog-cache.ts), so a rebuild or a new
 *            import only asks the server about videos it hasn't seen
 */
import type { StoredCatalog } from "../../../shared/src/youtube/catalog-cache";

const DB_NAME = "my-media-shelf";
const VERSION = 2;
type StoreName = "stats" | "catalog";

export interface CachedDb {
  sha: string;
  /** Rebuild after this (ms): 30 days after the oldest catalog fact inside. */
  validUntil: number;
  bytes: Uint8Array;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // version 1 kept databases without validUntil: start over
      if (db.objectStoreNames.contains("stats")) db.deleteObjectStore("stats");
      db.createObjectStore("stats");
      if (!db.objectStoreNames.contains("catalog")) db.createObjectStore("catalog");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(name: StoreName | StoreName[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest | void): Promise<T | undefined> {
  try {
    const db = await open();
    try {
      return await new Promise<T | undefined>((resolve, reject) => {
        const t = db.transaction(name, mode);
        const req = fn(t);
        t.oncomplete = () => resolve(req ? (req.result as T) : undefined);
        t.onerror = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return undefined; // storage blocked or full (private window): just rebuild each time
  }
}

export const statsGet = (key: string) => run<CachedDb>("stats", "readonly", (t) => t.objectStore("stats").get(key));
export const statsPut = (key: string, v: CachedDb) => run<void>("stats", "readwrite", (t) => t.objectStore("stats").put(v, key));
export const catalogGet = (key: string) => run<StoredCatalog>("catalog", "readonly", (t) => t.objectStore("catalog").get(key));
export const catalogPut = (key: string, v: StoredCatalog) => run<void>("catalog", "readwrite", (t) => t.objectStore("catalog").put(v, key));

/** Forget one app's stats and catalog. */
export const cacheDelete = (key: string) => run<void>(["stats", "catalog"], "readwrite", (t) => {
  t.objectStore("stats").delete(key);
  t.objectStore("catalog").delete(key);
});

/** Forget everything (sign-out). */
export const cacheClear = () => run<void>(["stats", "catalog"], "readwrite", (t) => {
  t.objectStore("stats").clear();
  t.objectStore("catalog").clear();
});
