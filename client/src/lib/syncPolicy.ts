import { todayInDhaka } from "./dhakaDate.ts";

/**
 * Pure rules for the offline outbox (no IndexedDB, no network), so they can be
 * unit-tested in tests/offline/syncPolicy.test.ts.
 */

/**
 *  synced — the server accepted it; remove from the outbox.
 *  retry  — temporary server trouble; keep it "pending" and go on to the next.
 *  stop   — nothing else would get through now (session ended, stale CSRF
 *           token, rate limit); keep it "pending" and end this run.
 *  failed — the server refused this data; a person has to look at it.
 */
export type SyncOutcome = "synced" | "retry" | "stop" | "failed";

export function classifyResponse(status: number, errorMessage = "", method = ""): SyncOutcome {
  if (status >= 200 && status < 300) return "synced";
  if (status === 404 && method === "DELETE") return "synced"; // someone already deleted it
  if (status === 401 || status === 429) return "stop";
  if (status === 403 && /csrf/i.test(errorMessage)) return "stop";
  if (status === 408 || status >= 500) return "retry";
  return "failed";
}

/**
 * A manual retry needs a NEW request id after a definitive 4xx: the server
 * stores that answer under the old id and would just replay it. Nothing was
 * created, so a new id cannot duplicate anything. In every other case the old
 * id is kept, because it is what prevents a second payment / admission.
 */
export function needsNewRequestId(lastStatus: number | undefined): boolean {
  if (lastStatus == null) return false;
  return lastStatus >= 400 && lastStatus < 500 && classifyResponse(lastStatus) === "failed";
}

/** Oldest first, so an older attendance sheet never overwrites a newer one. */
export function sortOldestFirst<T extends { createdAt: string }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

interface AttendanceRecord {
  studentId?: number;
  staffId?: number;
  entryTime?: string;
  exitTime?: string;
}

interface AttendanceBody {
  date?: string;
  records?: AttendanceRecord[];
}

const UPSERT_PATHS = ["/attendance", "/staff-attendance"];
export const MARKS_PATH = "/results/subject-batch";
export const PARA_PATH = /^\/hifz\/(\d+)\/para$/;

interface MarksBody {
  class?: string;
  examName?: string;
  year?: string;
  subjectName?: string;
  entries?: { studentId: number }[];
}

const marksKey = (m: MarksBody) =>
  [m.class, m.examName, m.year, m.subjectName].map((v) => (v ?? "").trim().toLowerCase()).join("|");

/** Same class, exam, year and subject, and no student of the old one missing. */
function marksSuperseded(a: MarksBody | null, b: MarksBody | null): boolean {
  if (!a?.entries || !b?.entries) return false;
  const saved = new Set(b.entries.map((e) => e.studentId));
  return marksKey(a) === marksKey(b) && a.entries.every((e) => saved.has(e.studentId));
}

/** Students the server left out of an accepted marks batch. */
export function skippedCount(response: unknown): number {
  const skipped = (response as { skipped?: unknown } | null)?.skipped;
  return Array.isArray(skipped) ? skipped.length : 0;
}

/**
 * True when a newer, successfully saved attendance sheet makes an older queued
 * one pointless (and harmful: sending it later would undo the newer marks).
 * Only when the newer sheet covers every person and every time of the old one.
 */
export function isSuperseded(path: string, older: unknown, newer: unknown): boolean {
  // A para count is one number: the newer one simply wins.
  if (PARA_PATH.test(path)) return true;
  if (path === MARKS_PATH) return marksSuperseded(older as MarksBody | null, newer as MarksBody | null);
  if (!UPSERT_PATHS.includes(path)) return false;
  const a = older as AttendanceBody | null;
  const b = newer as AttendanceBody | null;
  if (!a?.date || a.date !== b?.date || !a.records || !b?.records) return false;
  const idOf = (r: AttendanceRecord) => r.studentId ?? r.staffId;
  const saved = new Map(b.records.map((r) => [idOf(r), r]));
  return a.records.every((r) => {
    const n = saved.get(idOf(r));
    return !!n && (!r.entryTime || !!n.entryTime) && (!r.exitTime || !!n.exitTime);
  });
}

/**
 * A fee collected offline belongs to the day it was collected, not the day it
 * reaches the server. Derived from createdAt, so entries queued before this
 * rule existed get the right day too.
 */
export function bodyToSend(path: string, body: unknown, createdAt: string): unknown {
  if (path !== "/payments" || !body || typeof body !== "object") return body;
  return { ...body, date: todayInDhaka(new Date(createdAt)) };
}

// ---------------------------------------------------------------------------
// Offline edits of a student / staff record (offline step 4)
// ---------------------------------------------------------------------------

/** One record: edited (PATCH), and for money entries also deleted (DELETE). */
export const EDIT_PATH = /^\/(students|staff|income|expenses)\/(\d+)$/;

/** Big values the server does not compare (see server/src/lib/editConflict.js). */
const UNCHECKED_FIELDS = ["documents", "studentPhoto", "photo"];

export function isEditRequest(path: string, method: string): boolean {
  return method.toUpperCase() === "PATCH" && EDIT_PATH.test(path);
}

function norm(value: unknown): string {
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "").trim();
}

/**
 * What an offline edit sends: only the fields the person really changed
 * (`changes`), plus the value each had when the record was opened (`base`).
 * The server uses `base` to notice that someone else changed the same field
 * meanwhile. `shown` is what the form displayed for the untouched record,
 * `original` the record as loaded (base values come from it).
 */
export function diffForEdit(
  shown: Record<string, unknown>,
  next: Record<string, unknown>,
  original: Record<string, unknown>
): { changes: Record<string, unknown>; base: Record<string, unknown> } {
  const changes: Record<string, unknown> = {};
  const base: Record<string, unknown> = {};
  for (const key of Object.keys(next)) {
    // Photos/documents only when the record was loaded in full; otherwise an
    // empty form value would wipe what the server has.
    if (UNCHECKED_FIELDS.includes(key) && original[key] === undefined) continue;
    if (norm(shown[key]) === norm(next[key])) continue;
    changes[key] = next[key];
    base[key] = original[key] ?? "";
  }
  return { changes, base };
}

interface EditBody {
  _base?: Record<string, unknown>;
  [field: string]: unknown;
}

/**
 * A second offline edit of the same record joins the first (still unsent) one:
 * the newer values win, the OLDEST base is kept per field. Sent separately,
 * the second would "conflict" with the first one's own change.
 */
export function mergeEditBodies(older: unknown, newer: unknown): unknown {
  const a = (older ?? {}) as EditBody;
  const b = (newer ?? {}) as EditBody;
  const { _base: baseA, ...changesA } = a;
  const { _base: baseB, ...changesB } = b;
  return { ...changesA, ...changesB, _base: { ...(baseB ?? {}), ...(baseA ?? {}) } };
}

/** A queued edit the server refused because someone else changed the same field. */
export function isEditConflict(entry: { path: string; method: string; lastStatus?: number; body: unknown }): boolean {
  return (
    (EDIT_PATH.test(entry.path) || PARA_PATH.test(entry.path)) &&
    entry.lastStatus === 409 &&
    !!(entry.body as EditBody | null)?._base
  );
}

// ---------------------------------------------------------------------------
// The same data entered twice, or differently, by two people
// ---------------------------------------------------------------------------

/** One person or field where the server has something else than what was sent. */
export interface Mismatch {
  /** Student/staff id; missing for a field of one record. */
  id?: number;
  name: string;
  current: unknown;
  yours: unknown;
}

/** The part of a sheet the server accepted but did not save, because it differs. */
export function mismatchesIn(response: unknown): Mismatch[] {
  const list = (response as { conflicts?: unknown } | null)?.conflicts;
  return Array.isArray(list) ? (list as Mismatch[]) : [];
}

export function describeMismatch(m: Mismatch, words: { theirs: string; yours: string }): string {
  const show = (v: unknown) => (v === "" || v == null ? "—" : typeof v === "object" ? "…" : String(v));
  return `${m.name}: ${words.theirs} ${show(m.current)}, ${words.yours} ${show(m.yours)}`;
}

type Row = { studentId?: number; staffId?: number; base?: string; [k: string]: unknown };
type SheetBody = { date?: string; records?: Row[]; entries?: Row[]; [k: string]: unknown };
const rowId = (r: Row) => r.studentId ?? r.staffId;

/** Of a sheet, only the rows of these people. */
export function onlyRows(body: unknown, ids: number[]): unknown {
  const b = (body ?? {}) as SheetBody;
  const keep = (rows?: Row[]) => rows?.filter((r) => ids.includes(rowId(r) ?? -1));
  return b.records ? { ...b, records: keep(b.records) } : { ...b, entries: keep(b.entries) };
}

/** "Mine is right": the same entry without its check, so the server takes it as it is. */
export function forcedBody(path: string, method: string, body: unknown): unknown {
  const b = (body ?? {}) as SheetBody & EditBody;
  if (UPSERT_PATHS.includes(path)) return { ...b, records: b.records?.map(({ base: _b, ...r }) => (void _b, r)) };
  if (path === MARKS_PATH) return { ...b, checkExisting: false };
  if (method.toUpperCase() === "POST") return { ...b, confirmDuplicate: true };
  const { _base: _ignored, ...rest } = b;
  void _ignored;
  return rest;
}

/**
 * A second offline save joins the unsent first one when both are about the same
 * thing (record, para count, attendance day, subject marks): newer values win,
 * the OLDEST base is kept. Sent one after the other, the second would "conflict"
 * with the first one's own change. null = not the same thing, keep both.
 */
export function mergeQueued(path: string, method: string, older: unknown, newer: unknown): unknown | null {
  if (method.toUpperCase() === "DELETE") return older;
  if (isEditRequest(path, method)) return mergeEditBodies(older, newer);
  const a = (older ?? {}) as SheetBody & EditBody;
  const b = (newer ?? {}) as SheetBody & EditBody;
  if (PARA_PATH.test(path)) return { ...b, ...(a._base ? { _base: a._base } : {}) };
  const isMarks = path === MARKS_PATH;
  if (!isMarks && !UPSERT_PATHS.includes(path)) return null;
  if (isMarks ? marksKey(a as MarksBody) !== marksKey(b as MarksBody) : a.date !== b.date) return null;
  const key = isMarks ? "entries" : "records";
  const rows = new Map((a[key] ?? []).map((r) => [rowId(r), r]));
  for (const r of b[key] ?? []) {
    const before = rows.get(rowId(r));
    rows.set(rowId(r), before ? { ...before, ...r, ...(before.base !== undefined ? { base: before.base } : {}) } : r);
  }
  return { ...b, [key]: [...rows.values()] };
}

// ---------------------------------------------------------------------------
// Income / expense entries changed or deleted on this phone, not yet sent
// ---------------------------------------------------------------------------

/** What a delete says about the entry the person was looking at. */
export function deleteBody(row: Record<string, unknown>): { _base: Record<string, unknown> } {
  const seen = ["category", "cat", "amount", "date"].filter((f) => row[f] !== undefined).map((f) => [f, row[f]]);
  return { _base: Object.fromEntries(seen) };
}

/**
 * Deleting an entry that still has an unsent edit: the edit is pointless, and
 * the server knows only the values from before it.
 */
export function deleteAfterEdit(pendingEdit: unknown, body: unknown): unknown {
  const before = (pendingEdit as EditBody | null)?._base ?? {};
  const seen = (body as EditBody | null)?._base ?? {};
  return { _base: Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, k in before ? before[k] : v])) };
}

export interface QueuedChange {
  deleted: boolean;
  fields: Record<string, unknown>;
  failed: boolean;
}

/** Per entry id, what is waiting on this phone for one book ("income" / "expenses"). */
export function queuedChanges(
  book: string,
  entries: { path: string; method: string; body: unknown; status: string; createdAt: string }[]
): Map<number, QueuedChange> {
  const out = new Map<number, QueuedChange>();
  for (const e of sortOldestFirst(entries)) {
    const m = EDIT_PATH.exec(e.path);
    if (!m || m[1] !== book) continue;
    const { _base: _ignored, ...fields } = (e.body ?? {}) as EditBody;
    void _ignored;
    const before = out.get(Number(m[2]));
    out.set(Number(m[2]), {
      deleted: e.method === "DELETE" || !!before?.deleted,
      fields: { ...before?.fields, ...fields },
      failed: e.status === "failed" || !!before?.failed,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// How old the saved (offline) data is
// ---------------------------------------------------------------------------

/** Whole minutes/hours/days since `cachedAt`, for "downloaded X ago". */
export function dataAge(cachedAt: string, now: number = Date.now()): { unit: "minute" | "hour" | "day"; count: number } {
  const minutes = Math.max(0, Math.floor((now - new Date(cachedAt).getTime()) / 60_000));
  if (minutes < 60) return { unit: "minute", count: minutes };
  if (minutes < 60 * 24) return { unit: "hour", count: Math.floor(minutes / 60) };
  return { unit: "day", count: Math.floor(minutes / (60 * 24)) };
}

/** The oldest of the saved copies shown, so the bar never looks fresher than it is. */
export function oldestOf(times: string[]): string | null {
  return times.length ? [...times].sort()[0] : null;
}
