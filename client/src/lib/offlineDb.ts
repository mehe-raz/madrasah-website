/**
 * IndexedDB "outbox" — foundation for offline-first mode (Phase 0).
 *
 * This file only provides storage primitives. It is NOT yet wired into any
 * form: attendance, admission, and payment screens still call `api.ts`
 * directly and fail normally when offline, exactly as before. Later phases
 * will call `enqueueOutboxEntry()` from those screens' submit handlers when
 * a request fails due to no connection, and rely on `offlineSync.ts` to
 * flush the queue once the connection returns.
 *
 * Kept deliberately generic (path + method + body) rather than one
 * function per entity (queueAttendance, queueAdmission, ...) so adding a
 * new offline-capable screen later never requires a schema change here.
 */
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { copyUnsentSoon, markStorageKnown, unsentToRestore } from "./desktopCopy";
import { getOfflineOwner } from "./offlineSession";
import { isSuperseded, needsNewRequestId, sortOldestFirst, forcedBody, onlyRows, type Mismatch } from "./syncPolicy";

export type OutboxStatus = "pending" | "syncing" | "failed";

export interface OutboxEntry {
  /** Same id sent as the X-Client-Request-Id header — see lib/api.ts. */
  clientRequestId: string;
  /** API path, e.g. "/payments" (no /api prefix — request() adds that). */
  path: string;
  method: string;
  body: unknown;
  createdAt: string;
  status: OutboxStatus;
  lastError?: string;
  /** HTTP status of the last attempt that reached the server. */
  lastStatus?: number;
  /** What the server has instead, when someone else entered it differently. */
  mismatches?: Mismatch[];
  /** Why it was refused, when a person can say "mine is right" (e.g. "possible_duplicate"). */
  code?: string;
  /** Who queued it ("staff:<id>" / "guardian:<id>", see offlineSession.ts).
   *  Missing on entries queued before this field existed — those stay
   *  visible to whoever is logged in, exactly as before. */
  ownerKey?: string;
}

/** An entry is visible/flushable only for the logged-in user who queued it. */
function isMine(entry: OutboxEntry): boolean {
  return !entry.ownerKey || entry.ownerKey === getOfflineOwner();
}

interface OfflineDBSchema extends DBSchema {
  outbox: {
    key: string;
    value: OutboxEntry;
    indexes: { "by-status": string; "by-createdAt": string };
  };
}

const DB_NAME = "madrasah-offline";
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<OfflineDBSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<OfflineDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<OfflineDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        const store = db.createObjectStore("outbox", { keyPath: "clientRequestId" });
        store.createIndex("by-status", "status");
        store.createIndex("by-createdAt", "createdAt");
      },
    }).then(async (db) => {
      await restoreFromCopy(db).catch((e) => console.warn("Restoring unsent entries failed:", e));
      return db;
    });
  }
  return dbPromise;
}

/** Windows app: the browser storage was wiped, but the second copy still has the unsent entries. */
async function restoreFromCopy(db: IDBPDatabase<OfflineDBSchema>): Promise<void> {
  for (const entry of await unsentToRestore()) {
    if (!(await db.get("outbox", entry.clientRequestId))) await db.put("outbox", entry);
  }
  markStorageKnown();
}

/** After every change below: the Windows app keeps a second copy of the whole outbox. */
function changed(db: IDBPDatabase<OfflineDBSchema>): void {
  copyUnsentSoon(() => db.getAll("outbox"));
}

export async function enqueueOutboxEntry(
  entry: Pick<OutboxEntry, "clientRequestId" | "path" | "method" | "body">
): Promise<OutboxEntry> {
  const db = await getDb();
  const ownerKey = getOfflineOwner() ?? undefined;
  const full: OutboxEntry = { ...entry, status: "pending", createdAt: new Date().toISOString(), ownerKey };
  await db.put("outbox", full);
  changed(db);
  return full;
}

export async function getPendingOutboxEntries(): Promise<OutboxEntry[]> {
  const db = await getDb();
  return (await db.getAllFromIndex("outbox", "by-status", "pending")).filter(isMine);
}

export async function getAllOutboxEntries(): Promise<OutboxEntry[]> {
  const db = await getDb();
  return (await db.getAll("outbox")).filter(isMine);
}

export async function updateOutboxEntryStatus(
  clientRequestId: string,
  status: OutboxStatus,
  lastError?: string,
  lastStatus?: number,
  answer?: { mismatches?: Mismatch[]; code?: string }
): Promise<void> {
  const db = await getDb();
  const existing = await db.get("outbox", clientRequestId);
  if (!existing) return;
  await db.put("outbox", { ...existing, status, lastError, lastStatus, ...answer });
  changed(db);
}

/** A sheet that was saved except for some people: only those stay, for a person to decide. */
export async function keepOnlyMismatches(clientRequestId: string, mismatches: Mismatch[], message: string): Promise<void> {
  const db = await getDb();
  const existing = await db.get("outbox", clientRequestId);
  if (!existing) return;
  const body = onlyRows(existing.body, mismatches.map((m) => m.id ?? -1));
  await db.put("outbox", { ...existing, body, status: "failed", lastError: message, lastStatus: 409, mismatches });
  changed(db);
}

export async function removeOutboxEntry(clientRequestId: string): Promise<void> {
  const db = await getDb();
  await db.delete("outbox", clientRequestId);
  changed(db);
}

/** Everything still waiting to be sent, oldest first. Includes "syncing": an
 *  app closed in the middle of a send leaves that status behind. */
export async function getUnsentOutboxEntries(): Promise<OutboxEntry[]> {
  return sortOldestFirst((await getAllOutboxEntries()).filter((e) => e.status !== "failed"));
}

export async function countPendingOutboxEntries(): Promise<number> {
  return (await getUnsentOutboxEntries()).length;
}

export async function countFailedOutboxEntries(): Promise<number> {
  return (await getAllOutboxEntries()).filter((e) => e.status === "failed").length;
}

/** Puts a failed entry back in the queue (see needsNewRequestId). */
export async function requeueOutboxEntry(clientRequestId: string, newId: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction("outbox", "readwrite");
  const existing = await tx.store.get(clientRequestId);
  if (existing && existing.status === "failed") {
    const id = needsNewRequestId(existing.lastStatus) ? newId : clientRequestId;
    if (id !== clientRequestId) await tx.store.delete(clientRequestId);
    await tx.store.put({ ...existing, clientRequestId: id, status: "pending", lastError: undefined, lastStatus: undefined });
  }
  await tx.done;
  changed(db);
}

/** Drops older queued attendance sheets that a just-saved one fully covers. */
export async function removeSupersededEntries(
  path: string,
  savedBody: unknown,
  savedCreatedAt: string
): Promise<void> {
  for (const e of await getAllOutboxEntries()) {
    if (e.path === path && e.createdAt < savedCreatedAt && isSuperseded(path, e.body, savedBody)) {
      await removeOutboxEntry(e.clientRequestId);
    }
  }
}

/**
 * All outbox entries (any status) for one endpoint — e.g. every queued or
 * failed admission (`"/students"`, `"POST"`). Used by a screen's own
 * "pending"/"needs review" panel (see modules/Students.tsx, Phase 4) rather
 * than the generic count in useOnlineStatus, which only needs a total.
 */
export async function getOutboxEntriesFor(path: string, method: string): Promise<OutboxEntry[]> {
  const all = await getAllOutboxEntries();
  return all.filter((entry) => entry.path === path && entry.method === method);
}

/** Unsent entries for the same address (not mid-send), which a new one may join. */
export async function findPendingEntries(path: string, method: string): Promise<OutboxEntry[]> {
  return (await getOutboxEntriesFor(path, method)).filter((e) => e.status === "pending");
}

/**
 * "Mine is right": queue the same entry again without its check (so it
 * overwrites, or is added although it looks like a double), under a new id.
 */
export async function forceOutboxEntry(clientRequestId: string, newId: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction("outbox", "readwrite");
  const existing = await tx.store.get(clientRequestId);
  if (existing && existing.status === "failed") {
    await tx.store.delete(clientRequestId);
    await tx.store.put({
      ...existing,
      clientRequestId: newId,
      body: forcedBody(existing.path, existing.method, existing.body),
      status: "pending",
      lastError: undefined,
      lastStatus: undefined,
      mismatches: undefined,
      code: undefined,
    });
  }
  await tx.done;
  changed(db);
}
