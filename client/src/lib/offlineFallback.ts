/**
 * Answers built on the phone from saved lists when a screen asks (offline) for
 * something that was never downloaded in exactly that form: another page, a
 * search, a class filter, one student's record, or a new day's attendance sheet.
 * Pure (no IndexedDB, no network): tests/offline/offlineFallback.test.ts.
 */
import type { Student } from "../types";
import { isBookPath } from "./offlineLedger.ts";

/** The full student list is kept as pages of this size (server maximum is 200). */
export const ROSTER_PAGE_SIZE = 200;
/** The cache key of one roster page — must equal what api.getStudentsBasic asks for. */
export const rosterPath = (page: number) => `/students?page=${page}&limit=${ROSTER_PAGE_SIZE}`;
const ROSTER_PATH = new RegExp(`^/students\\?page=\\d+&limit=${ROSTER_PAGE_SIZE}$`);

/** Students, dues or money entries changed (detail = the path): saved lists get refreshed, open lists reload. */
export const DATA_CHANGED_EVENT = "madrasah:students-changed";
export function noteDataChanged(path: string): void {
  if (/^\/(students|payments|income|expenses)(\/|\?|$)/.test(path)) {
    window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT, { detail: path }));
  }
}

/** Lists the phone must never drop because of age or count: without them the app is useless offline. */
const ESSENTIAL = new Set([
  "/auth/me", "/guardian-auth/me", "/settings", "/class-options", "/class-tree",
  "/students/classes/list", "/income/categories", "/income/summary", "/income?page=1&limit=25",
  "/expenses/summary", "/expenses?page=1&limit=25", "/hifz", "/results/classes",
]);
export const isEssential = (path: string) =>
  ESSENTIAL.has(path) || ROSTER_PATH.test(path) || isBookPath(path) || path.startsWith("/results/students?");

export function needsRoster(path: string): boolean {
  return /^\/students(\?|$)/.test(path) || /^\/students\/\d+$/.test(path);
}

const isAll = (v: string | null) => !v || v === "All" || v === "সব";

/** Same filters, order and paging as GET /students in server/src/routes/students.js. */
export function answerFromRoster(path: string, roster: Student[]): unknown {
  const one = /^\/students\/(\d+)$/.exec(path);
  // No photo/documents fields: the edit form then leaves those untouched (syncPolicy.diffForEdit).
  if (one) return roster.find((s) => s.id === Number(one[1]));

  const q = new URLSearchParams(path.split("?")[1] ?? "");
  const flag = (name: string) => q.get(name) === "1" || q.get(name) === "true";
  const dueOnly = flag("dueOnly");
  const riskOnly = flag("riskOnly");
  const search = (q.get("search") ?? "").toLowerCase();
  const rows = roster.filter((s) => {
    if (!isAll(q.get("status")) && s.status !== q.get("status")) return false;
    if (q.get("class") && s.class !== q.get("class")) return false;
    if (!isAll(q.get("dept")) && s.dept !== q.get("dept")) return false;
    if (dueOnly && !(s.due > 0)) return false;
    if (riskOnly && !(s.status === "Active" && s.fee > 0 && Math.floor(s.due / s.fee) >= 2)) return false;
    if (!search) return true;
    return [s.name, s.nameEn, s.roll, s.admissionNumber, s.birthRegistrationNumber].some((v) =>
      String(v ?? "").toLowerCase().includes(search)
    );
  });
  // The roster is already in the server's roll order; the sort is stable.
  if (dueOnly || riskOnly) rows.sort((a, b) => b.due - a.due);
  if (!q.has("page") && !q.has("limit") && !flag("paginate")) return rows;

  const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 25));
  const page = Math.max(1, Number(q.get("page")) || 1);
  return {
    items: rows.slice((page - 1) * limit, page * limit),
    page,
    limit,
    total: rows.length,
    totalPages: Math.max(1, Math.ceil(rows.length / limit)),
    ...(dueOnly || riskOnly ? { totalDue: rows.reduce((sum, s) => sum + s.due, 0) } : {}),
  };
}

export interface SheetRequest {
  base: string;
  date: string;
  dept: string;
}

/** A request for an attendance sheet that may be started blank: today or later only.
 *  A past day may already have marks on the server, so it is never shown as empty. */
export function blankSheetRequest(path: string, today: string): SheetRequest | null {
  const [base, query = ""] = path.split("?");
  if (base !== "/attendance" && base !== "/staff-attendance") return null;
  const q = new URLSearchParams(query);
  const date = q.get("date") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today) return null;
  return { base, date, dept: q.get("dept") ?? "" };
}

/** The newest saved whole-madrasah sheet to take the names from. */
export function pickSheetSource(paths: string[], req: SheetRequest): string | undefined {
  const dateOf = (p: string) => new URLSearchParams(p.split("?")[1]).get("date") ?? "";
  return paths
    .filter((p) => p.startsWith(`${req.base}?date=`) && (req.base !== "/attendance" || p.endsWith("dept=All")))
    .sort((a, b) => dateOf(b).localeCompare(dateOf(a)))[0];
}

type Row = Record<string, unknown>;

/** The same people with nothing marked. */
export function blankSheet(source: unknown, req: SheetRequest): unknown {
  const src = source as { students?: Row[]; staff?: Row[] };
  const blank = (r: Row) => ({ ...r, att: "", entryTime: null, exitTime: null, lateMinutes: null });
  if (req.base === "/staff-attendance") return { date: req.date, staff: (src.staff ?? []).map(blank) };
  const students = (src.students ?? []).filter((s) => isAll(req.dept) || s.dept === req.dept);
  return { date: req.date, dept: req.dept || "সব", students: students.map(blank) };
}

/**
 * The hosting layer (Vercel/Render) answered, not our app: the server is asleep,
 * restarting or unreachable. Same as having no connection. A 502/503 with our own
 * error text (bKash, camera…) is a real answer and is shown as it is.
 */
export function isServerDown(status: number, appError: string | undefined): boolean {
  if (![502, 503, 504].includes(status)) return false;
  return !appError || appError === "Service temporarily unavailable";
}
