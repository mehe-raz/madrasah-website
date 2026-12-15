/**
 * Caches the last successful response of every GET request so read-only
 * screens (student list, dashboard, settings, etc.) still show something
 * useful when offline — never live data, always clearly the last-synced
 * snapshot (see OfflineStatusBar.tsx, which surfaces `cachedAt`).
 *
 * A separate IndexedDB database from offlineDb.ts's outbox on purpose: this
 * store is disposable (safe to clear/rebuild any time, it's pure cache),
 * while the outbox holds not-yet-synced user data that must never be
 * silently dropped. Keeping them apart means a future "clear cache" action
 * can never accidentally wipe unsynced entries.
 */
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { exceedsEntryLimit, isStoragePressure, pickEvictions, type CacheMeta } from "./offlineCachePolicy";
import { getStorageStatus } from "./storagePersistence";

interface CacheEntry {
  path: string;
  value: unknown;
  cachedAt: string;
}

interface CacheDBSchema extends DBSchema {
  "get-cache": {
    key: string;
    value: CacheEntry;
    indexes: { cachedAt: string };
  };
}

const DB_NAME = "madrasah-offline-cache";
// v2: index on cachedAt so old entries can be found without reading every value.
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<CacheDBSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<CacheDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<CacheDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion, _newVersion, transaction) {
        if (oldVersion < 1) db.createObjectStore("get-cache", { keyPath: "path" });
        const store = transaction.objectStore("get-cache");
        if (!store.indexNames.contains("cachedAt")) store.createIndex("cachedAt", "cachedAt");
      },
    });
    // Tidy up shortly after the app starts (not on the critical path).
    dbPromise.then(() => setTimeout(() => void pruneGetCache(), 10_000)).catch(() => {});
  }
  return dbPromise;
}

/** Wipes every cached GET response (logout / owner change — see offlineSession.ts). */
export async function clearGetCache(): Promise<void> {
  const db = await getDb();
  await db.clear("get-cache");
}

export interface CachedResponse<T> {
  value: T;
  cachedAt: string;
}

const PRUNE_EVERY_WRITES = 25;
let writesSincePrune = 0;
let pruning = false;

export async function cacheGetResponse(path: string, value: unknown): Promise<void> {
  // A very large response (e.g. a huge export) is not worth keeping on a phone:
  // skip it rather than fill the storage. The previous copy, if any, stays.
  let chars: number;
  try {
    chars = JSON.stringify(value)?.length ?? 0;
  } catch {
    return;
  }
  if (exceedsEntryLimit(chars)) return;

  const db = await getDb();
  await db.put("get-cache", { path, value, cachedAt: new Date().toISOString() });

  writesSincePrune += 1;
  if (writesSincePrune >= PRUNE_EVERY_WRITES) {
    writesSincePrune = 0;
    void pruneGetCache();
  }
}

/**
 * Removes expired entries and the oldest ones beyond the limit (a smaller limit
 * when the phone's storage is nearly full). Never touches the outbox — that is
 * a different database (offlineDb.ts). Returns how many entries were removed.
 */
export async function pruneGetCache(now: number = Date.now()): Promise<number> {
  if (pruning) return 0;
  pruning = true;
  try {
    const db = await getDb();
    // Keys only (path + date): reading just those keeps this cheap even with big values.
    const metas: CacheMeta[] = [];
    let cursor = await db.transaction("get-cache").store.index("cachedAt").openKeyCursor();
    while (cursor) {
      metas.push({ path: cursor.primaryKey, cachedAt: String(cursor.key) });
      cursor = await cursor.continue();
    }
    const storage = await getStorageStatus();
    const doomed = pickEvictions(metas, { now, pressure: isStoragePressure(storage.usage, storage.quota) });
    if (doomed.length === 0) return 0;
    const tx = db.transaction("get-cache", "readwrite");
    await Promise.all([...doomed.map((p) => tx.store.delete(p)), tx.done]);
    return doomed.length;
  } catch {
    return 0; // cache housekeeping must never break the app
  } finally {
    pruning = false;
  }
}

export async function getCachedGetResponse<T>(path: string): Promise<CachedResponse<T> | undefined> {
  const db = await getDb();
  const entry = await db.get("get-cache", path);
  if (!entry) return undefined;
  return { value: entry.value as T, cachedAt: entry.cachedAt };
}
