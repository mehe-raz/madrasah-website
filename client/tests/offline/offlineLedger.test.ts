// চালাতে (client/ ফোল্ডার থেকে): npm run test:offline
import test from "node:test";
import assert from "node:assert/strict";
import {
  BOOK_MAX_PAGES, answerFromBook, bookFor, bookPages, bookPath, fillSheet, isBookPath, joinBook, joinReports, monthBounds, pastSheetRequest,
  reportRequest, shiftMonth, type BookRow, type SavedBook,
} from "../../src/lib/offlineLedger.ts";
import { isEssential } from "../../src/lib/offlineFallback.ts";
import { bookTask, reportTasks, runPrewarm, type PrewarmApi } from "../../src/lib/offlinePrewarmPlan.ts";
import { classifyResponse, deleteAfterEdit, deleteBody, forcedBody, isEditConflict, mergeQueued, queuedChanges } from "../../src/lib/syncPolicy.ts";

const rows: BookRow[] = Array.from({ length: 60 }, (_, i) => ({
  id: i + 1, amount: 100, category: i % 2 ? "Zakat" : "Donation", date: i < 30 ? "2026-10-05" : "2026-11-05",
}));
const pages = [rows.slice(30).reverse(), rows.slice(0, 30).reverse()].map((items) => ({ items, total: 60, limit: 30 }));
const book = joinBook(pages) as SavedBook;
type Page = { items: BookRow[]; total: number; totalPages: number };

test("any page, category, date range and total comes from the saved book", () => {
  assert.equal(book.complete, true);
  const p3 = answerFromBook("/income?page=3&limit=25", book) as Page;
  assert.deepEqual([p3.items.length, p3.items[0].id, p3.total, p3.totalPages], [10, 10, 60, 3]);
  assert.equal((answerFromBook("/income?page=1&limit=25&category=Zakat", book) as Page).total, 30);
  const oct = answerFromBook("/income?from=2026-10-01&to=2026-10-31", book) as BookRow[];
  assert.equal(oct.length, 30);
  assert.deepEqual(answerFromBook("/income/summary?from=2026-10-01&to=2026-10-31", book), {
    total: 3000, count: 30, byCategory: [{ cat: "Zakat", total: 1500 }, { cat: "Donation", total: 1500 }],
  });
});

test("a book that is not whole never gives a short list as if it were everything", () => {
  const broken = joinBook([{ ...pages[0], total: 61 }, pages[1]]) as SavedBook;
  assert.equal(broken.complete, false);
  assert.equal(answerFromBook("/income?page=1&limit=25", broken), undefined);
  assert.equal(answerFromBook("/income?from=2026-11-01&to=2026-11-30", broken), undefined);
  assert.equal(joinBook([undefined]), undefined);
});

test("a very long book: only dates that are fully saved are answered", () => {
  assert.equal(bookPages({ total: 100_000, limit: 500 }), BOOK_MAX_PAGES);
  const long = Array.from({ length: BOOK_MAX_PAGES }, (_, p) => ({
    items: [{ id: 1000 - p, amount: 1, date: p < 30 ? "2026-12-01" : "2025-06-01" }], total: 5000, limit: 1,
  }));
  const saved = joinBook(long) as SavedBook;
  assert.equal(saved.completeAfter, "2025-06-01");
  assert.equal((answerFromBook("/expenses?from=2026-12-01&to=2026-12-31", saved) as BookRow[]).length, 30);
  assert.equal(answerFromBook("/expenses?from=2025-06-01&to=2026-12-31", saved), undefined);
});

test("only money lists are answered from a book, and book pages are never evicted", () => {
  assert.equal(bookFor("/income/summary"), "income");
  assert.equal(bookFor("/expenses?page=2&limit=25"), "expenses");
  assert.equal(bookFor("/income/categories"), null);
  assert.ok(isBookPath(bookPath("income", 3)) && isEssential(bookPath("expenses", 3)));
  assert.equal(isBookPath("/income?page=3&limit=25"), false);
});

test("the whole book is fetched page by page, also from a server that gives fewer rows", async () => {
  const asked: number[] = [];
  const api = { getIncomePage: async (p?: { page?: number }) => (asked.push(p!.page!), { items: [], total: 250, limit: 100 }) } as unknown as PrewarmApi;
  await runPrewarm([bookTask(api, "income")], { isOwnerStillActive: () => true, isOnline: () => true });
  assert.deepEqual(asked, [1, 2, 3]);
  assert.deepEqual(reportTasks(api, () => false, "2026-12-23", 0, 1), []);
});

test("months", () => {
  assert.deepEqual([shiftMonth("2026-01", -1), shiftMonth("2025-12", 1), shiftMonth("2026-12", -11)], ["2025-12", "2026-01", "2026-01"]);
  assert.equal(monthBounds("2028-02").to, "2028-02-29");
});

test("a report for any dates is joined from the monthly ones", () => {
  const req = reportRequest("/reports/late-arrivals?from=2026-11-20&to=2026-12-31&type=staff", "2026-12-23")!;
  assert.deepEqual(req.paths, [
    "/reports/late-arrivals?from=2026-11-01&to=2026-11-30&type=staff",
    "/reports/late-arrivals?from=2026-12-01&to=2026-12-31&type=staff",
  ]);
  const joined = joinReports(req, [
    { type: "staff", rows: [{ date: "2026-11-19" }, { date: "2026-11-20" }] }, { type: "staff", rows: [{ date: "2026-12-01" }] },
  ]) as { type: string; rows: { date: string }[] };
  assert.deepEqual([joined.type, joined.rows.map((r) => r.date)], ["staff", ["2026-11-20", "2026-12-01"]]);
  // Months that have not come yet are not asked for.
  assert.equal(reportRequest("/reports/attendance?from=2026-12-01&to=2027-05-31", "2026-12-23")!.paths.length, 1);
  assert.equal(reportRequest("/reports/attendance?from=2010-01-01&to=2026-12-31", "2026-12-23"), null);
  assert.equal(reportRequest("/income?from=2026-12-01&to=2026-12-31", "2026-12-23"), null);
});

test("a past day's sheet gets its marks from the monthly report; today and later do not", () => {
  const req = pastSheetRequest("/attendance?date=2026-11-05&dept=All", "2026-12-23")!;
  assert.equal(req.report, "/reports/attendance?from=2026-11-01&to=2026-11-30");
  assert.equal(pastSheetRequest("/attendance?date=2026-12-23&dept=All", "2026-12-23"), null);
  assert.equal(pastSheetRequest("/staff-attendance?date=2026-11-05", "2026-12-23"), null);
  const sheet = fillSheet({ date: "2026-11-05", students: [{ id: 1, att: "" }, { id: 2, att: "" }] }, {
    rows: [{ date: "2026-11-05", studentId: 1, status: "উপস্থিত" }, { date: "2026-11-06", studentId: 2, status: "উপস্থিত" }],
  }) as { students: { att: string }[] };
  assert.deepEqual(sheet.students.map((s) => s.att), ["উপস্থিত", ""]);
});

test("an unsent edit and delete of the same entry", () => {
  const edit = { amount: 700, _base: { amount: 500 } };
  const body = deleteBody({ id: 4, category: "Zakat", amount: 500, date: "2026-11-05", note: "x" });
  assert.deepEqual(body, { _base: { category: "Zakat", amount: 500, date: "2026-11-05" } });
  // The server still has 500, whatever the phone showed.
  assert.deepEqual(deleteAfterEdit(edit, deleteBody({ amount: 700, date: "2026-11-05" })), { _base: { amount: 500, date: "2026-11-05" } });
  assert.deepEqual(mergeQueued("/income/4", "PATCH", edit, { amount: 900, note: "y", _base: { amount: 700, note: "" } }), {
    amount: 900, note: "y", _base: { amount: 500, note: "" },
  });
  assert.equal(mergeQueued("/income/4", "DELETE", body, { _base: {} }), body);
});

test("what the list shows for entries changed on this phone", () => {
  const e = (path: string, method: string, body: unknown, status = "pending", createdAt = "1") => ({ path, method, body, status, createdAt });
  const m = queuedChanges("income", [
    e("/income/4", "PATCH", { amount: 700, _base: { amount: 500 } }),
    e("/income/5", "DELETE", { _base: {} }),
    e("/income/6", "PATCH", { note: "z", _base: {} }, "failed"),
    e("/expenses/4", "DELETE", null),
    e("/income", "POST", { amount: 1 }),
  ]);
  assert.deepEqual([...m.keys()], [4, 5, 6]);
  assert.deepEqual(m.get(4), { deleted: false, fields: { amount: 700 }, failed: false });
  assert.equal(m.get(5)!.deleted, true);
  assert.equal(m.get(6)!.failed, true);
});

test("deleting what someone already deleted is done; a changed one asks a person", () => {
  assert.equal(classifyResponse(404, "", "DELETE"), "synced");
  assert.equal(classifyResponse(404, "", "PATCH"), "failed");
  const refused = { path: "/income/4", method: "DELETE", lastStatus: 409, body: { _base: { amount: 500 } } };
  assert.equal(isEditConflict(refused), true);
  assert.deepEqual(forcedBody("/income/4", "DELETE", refused.body), {});
});
