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
import {
  ROSTER_PAGE_SIZE,
  answerFromRoster,
  blankSheet,
  blankSheetRequest,
  needsRoster,
  pickSheetSource,
  rosterPath,
} from "./offlineFallback";
import { todayInDhaka } from "./dhakaDate";
import {
  answerFromBook,
  bookFor,
  bookPages,
  bookPath,
  fillSheet,
  isBookPath,
  joinBook,
  joinReports,
  pastSheetRequest,
  reportRequest,
  type Book,
  type SavedBook,
} from "./offlineLedger";
import { getStorageStatus } from "./storagePersistence";
import type { Student } from "../types";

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

/** Every student saved by offlinePrewarmPlan's "student-roster" task, or nothing. */
async function readRoster(): Promise<{ students: Student[]; cachedAt: string } | undefined> {
  const db = await getDb();
  const byId = new Map<number, Student>();
  let cachedAt = "";
  let pages = 1;
  for (let page = 1; page <= pages; page += 1) {
    const entry = await db.get("get-cache", rosterPath(page));
    if (!entry) {
      if (page === 1) return undefined;
      continue; // an interrupted download: better most students than none
    }
    const value = entry.value as { items?: Student[]; total?: number };
    if (page === 1) pages = Math.ceil((value.total ?? 0) / ROSTER_PAGE_SIZE);
    for (const s of value.items ?? []) if (!byId.has(s.id)) byId.set(s.id, s);
    if (!cachedAt || entry.cachedAt < cachedAt) cachedAt = entry.cachedAt;
  }
  return { students: [...byId.values()], cachedAt };
}

/** The whole income / expense book saved by offlinePrewarmPlan's bookTask, or nothing. */
async function readBook(book: Book): Promise<{ book: SavedBook; cachedAt: string } | undefined> {
  const db = await getDb();
  const first = await db.get("get-cache", bookPath(book, 1));
  if (!first) return undefined;
  const pages = [first];
  const count = bookPages(first.value as { total?: number; limit?: number });
  for (let page = 2; page <= count; page += 1) {
    const entry = await db.get("get-cache", bookPath(book, page));
    if (!entry) return undefined; // an interrupted download
    pages.push(entry);
  }
  const joined = joinBook(pages.map((p) => p.value as Parameters<typeof joinBook>[0][number]));
  return joined && { book: joined, cachedAt: pages.map((p) => p.cachedAt).sort()[0] };
}

/** A report for any dates, or a past day's sheet, from the saved monthly reports. */
async function answerFromMonths(path: string): Promise<CachedResponse<unknown> | undefined> {
  const db = await getDb();
  const today = todayInDhaka();
  const report = reportRequest(path, today);
  if (report) {
    const months = await Promise.all(report.paths.map((p) => db.get("get-cache", p)));
    if (months.some((m) => !m)) return undefined;
    return { value: joinReports(report, months.map((m) => m!.value)), cachedAt: months.map((m) => m!.cachedAt).sort()[0] };
  }
  const past = pastSheetRequest(path, today);
  const month = past && (await db.get("get-cache", past.report));
  if (!past || !month || todayInDhaka(new Date(month.cachedAt)) <= past.date) return undefined;
  const source = pickSheetSource((await db.getAllKeys("get-cache")) as string[], past);
  const names = source ? await db.get("get-cache", source) : undefined;
  return names && { value: fillSheet(blankSheet(names.value, past), month.value), cachedAt: month.cachedAt };
}

/** The saved answer for this request, or one built from the saved lists (offlineFallback.ts). */
export async function getCachedGetResponse<T>(path: string): Promise<CachedResponse<T> | undefined> {
  const db = await getDb();
  const entry = await db.get("get-cache", path);
  if (needsRoster(path)) {
    const roster = await readRoster();
    // The newer of the two; an exact copy of one student also has the photo.
    if (roster && (!entry || (path.includes("?") && roster.cachedAt > entry.cachedAt))) {
      const value = answerFromRoster(path, roster.students);
      if (value !== undefined) return { value: value as T, cachedAt: roster.cachedAt };
    }
  }
  const book = isBookPath(path) ? null : bookFor(path);
  if (book) {
    const saved = await readBook(book);
    if (saved && (!entry || saved.cachedAt > entry.cachedAt)) {
      const value = answerFromBook(path, saved.book);
      if (value !== undefined) return { value: value as T, cachedAt: saved.cachedAt };
    }
  }
  if (entry) return { value: entry.value as T, cachedAt: entry.cachedAt };

  const older = await answerFromMonths(path);
  if (older) return older as CachedResponse<T>;

  const sheet = blankSheetRequest(path, todayInDhaka());
  if (sheet) {
    const source = pickSheetSource((await db.getAllKeys("get-cache")) as string[], sheet);
    const saved = source ? await db.get("get-cache", source) : undefined;
    if (saved) return { value: blankSheet(saved.value, sheet) as T, cachedAt: saved.cachedAt };
  }
  return undefined;
}
