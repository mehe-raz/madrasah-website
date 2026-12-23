/**
 * Older months without internet: the whole income / expense book and the
 * monthly attendance reports are kept on the phone (text only), and any page,
 * category, date range, total or past day's sheet is worked out from them.
 * Pure (no IndexedDB, no network): tests/offline/offlineLedger.test.ts.
 *
 * Rule: never a silently incomplete answer. If the saved copy cannot be proven
 * to cover what was asked, the answer is undefined and the screen says so.
 */
import type { SheetRequest } from "./offlineFallback";

export type Book = "income" | "expenses";
export const BOOKS: Book[] = ["income", "expenses"];

/** Rows per saved page (the server's maximum) and how many pages are kept: the newest 30,000 entries. */
export const BOOK_PAGE_SIZE = 500;
export const BOOK_MAX_PAGES = 60;
export const bookPath = (book: Book, page: number) => `/${book}?page=${page}&limit=${BOOK_PAGE_SIZE}`;
const BOOK_PATH = new RegExp(`^/(income|expenses)\\?page=\\d+&limit=${BOOK_PAGE_SIZE}$`);
export const isBookPath = (path: string) => BOOK_PATH.test(path);

/** Which book answers this request, if any. */
export function bookFor(path: string): Book | null {
  const m = /^\/(income|expenses)(\/summary)?(\?|$)/.exec(path);
  return m ? (m[1] as Book) : null;
}

export interface BookRow {
  id: number;
  amount: number;
  date: string;
  category?: string;
  cat?: string;
}

export interface SavedBook {
  rows: BookRow[];
  /** Every entry the server has is here. */
  complete: boolean;
  /** When not complete because the book is too long: only days after this are fully here. */
  completeAfter: string | null;
}

interface BookPage {
  items?: BookRow[];
  total?: number;
  limit?: number;
}

/** Joins the saved pages (in order). undefined = nothing usable. */
export function joinBook(pages: (BookPage | undefined)[]): SavedBook | undefined {
  const first = pages[0];
  if (!first?.items) return undefined;
  const byId = new Map<number, BookRow>();
  for (const p of pages) for (const r of p?.items ?? []) if (!byId.has(r.id)) byId.set(r.id, r);
  const rows = [...byId.values()].sort((a, b) => b.id - a.id);
  // A page saved before an entry was added or removed gives a different count.
  const complete = rows.length === (first.total ?? 0);
  const tooLong = bookPages(first) >= BOOK_MAX_PAGES && pages.length === BOOK_MAX_PAGES && pages.every((p) => p?.total === first.total);
  const last = tooLong ? (pages[pages.length - 1]?.items ?? []) : [];
  return { rows, complete, completeAfter: last.length ? last.map((r) => r.date).sort().at(-1)! : null };
}

/** How many pages to save, from the first one's answer (an older server gives fewer rows per page). */
export function bookPages(first: BookPage | undefined): number {
  return Math.min(BOOK_MAX_PAGES, Math.ceil((first?.total ?? 0) / (first?.limit || BOOK_PAGE_SIZE)));
}

/** Same filters, order, paging and totals as server/src/routes/income.js and expenses.js. */
export function answerFromBook(path: string, book: SavedBook): unknown {
  const [base, query = ""] = path.split("?");
  const q = new URLSearchParams(query);
  const [from, to, category] = [q.get("from"), q.get("to"), q.get("category")];
  if (!book.complete && !(from && to && book.completeAfter && from > book.completeAfter)) return undefined;
  const rows = book.rows.filter((r) => (!from || !to || (r.date >= from && r.date <= to)) && (!category || r.category === category));

  if (base.endsWith("/summary")) {
    const totals = new Map<string, number>();
    for (const r of rows) totals.set(r.category ?? r.cat ?? "", (totals.get(r.category ?? r.cat ?? "") ?? 0) + r.amount);
    return {
      total: rows.reduce((sum, r) => sum + r.amount, 0),
      count: rows.length,
      byCategory: [...totals].map(([cat, total]) => ({ cat, total })).sort((a, b) => b.total - a.total),
    };
  }
  if (!q.has("page") && !q.has("limit")) return rows;
  const limit = Math.max(1, Number(q.get("limit")) || 25);
  const page = Math.max(1, Number(q.get("page")) || 1);
  return {
    items: rows.slice((page - 1) * limit, page * limit),
    page,
    limit,
    total: rows.length,
    totalPages: Math.max(1, Math.ceil(rows.length / limit)),
  };
}

// ---------------------------------------------------------------------------
// Monthly reports (attendance, late arrivals)
// ---------------------------------------------------------------------------

export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  return { from: `${month}-01`, to: `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}` };
}

/** "2026-01", -1 → "2025-12" */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const n = y * 12 + (m - 1) + by;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
}

export interface ReportRequest {
  from: string;
  to: string;
  /** The saved monthly reports that together answer it. */
  paths: string[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MONTHS = 24;

export function reportRequest(path: string, today: string): ReportRequest | null {
  const [base, query = ""] = path.split("?");
  if (base !== "/reports/attendance" && base !== "/reports/late-arrivals") return null;
  const q = new URLSearchParams(query);
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";
  if (!DAY.test(from) || !DAY.test(to) || from > to) return null;
  const type = q.get("type");
  // Nothing exists after this month yet.
  const last = [to.slice(0, 7), today.slice(0, 7)].sort()[0];
  const paths: string[] = [];
  for (let m = from.slice(0, 7); m <= last; m = shiftMonth(m, 1)) {
    if (paths.length === MAX_MONTHS) return null;
    const b = monthBounds(m);
    paths.push(`${base}?from=${b.from}&to=${b.to}${type ? `&type=${type}` : ""}`);
  }
  return paths.length ? { from, to, paths } : null;
}

type Row = Record<string, unknown>;

export function joinReports(req: ReportRequest, months: unknown[]): unknown {
  const rows = months.flatMap((m) => (m as { rows?: { date: string }[] }).rows ?? []);
  const first = months[0] as { type?: string };
  return { from: req.from, to: req.to, ...(first.type ? { type: first.type } : {}), rows: rows.filter((r) => r.date >= req.from && r.date <= req.to) };
}

/**
 * A past day's attendance sheet: today's names with that day's marks from the
 * monthly report. Only when the report was saved after that day was over —
 * otherwise marks may be missing and an empty box would be a lie.
 */
export function pastSheetRequest(path: string, today: string): (SheetRequest & { report: string }) | null {
  const [base, query = ""] = path.split("?");
  if (base !== "/attendance") return null;
  const q = new URLSearchParams(query);
  const date = q.get("date") ?? "";
  if (!DAY.test(date) || date >= today) return null;
  const b = monthBounds(date.slice(0, 7));
  return { base, date, dept: q.get("dept") ?? "", report: `/reports/attendance?from=${b.from}&to=${b.to}` };
}

export function fillSheet(sheet: unknown, report: unknown): unknown {
  const s = sheet as { date: string; students: Row[] };
  const marks = new Map(
    ((report as { rows?: Row[] }).rows ?? []).filter((r) => r.date === s.date).map((r) => [r.studentId, r.status])
  );
  return { ...s, students: s.students.map((r) => ({ ...r, att: marks.get(r.id) ?? "" })) };
}
