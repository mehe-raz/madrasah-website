// চালাতে (client/ ফোল্ডার থেকে): npm run test:offline
import test from "node:test";
import assert from "node:assert/strict";
import {
  answerFromRoster, blankSheet, blankSheetRequest, isEssential, isServerDown, needsRoster, pickSheetSource, rosterPath,
} from "../../src/lib/offlineFallback.ts";
import { pickEvictions } from "../../src/lib/offlineCachePolicy.ts";
import { rosterTask, runPrewarm } from "../../src/lib/offlinePrewarmPlan.ts";
import type { Student } from "../../src/types";

const roster = Array.from({ length: 130 }, (_, i) => ({
  id: i + 1, name: i === 124 ? "আব্দুল্লাহ" : `Student ${i + 1}`, nameEn: "", roll: String(i + 1),
  class: i % 2 ? "Two" : "One", dept: "Nazera", status: i === 5 ? "Inactive" : "Active", fee: 500, due: i < 3 ? 1000 * (i + 1) : 0,
})) as unknown as Student[];
type Page = { items: Student[]; total: number; totalPages: number; totalDue?: number };
const ask = (path: string) => answerFromRoster(path, roster) as Page;

test("any page, search and class filter is answered from the saved list", () => {
  assert.equal(ask("/students?page=6&limit=25").items.length, 5);
  assert.equal(ask("/students?page=1&limit=25").totalPages, 6);
  const q = new URLSearchParams({ search: "আব্দু", status: "Active", page: "1", limit: "20" });
  assert.deepEqual(ask(`/students?${q}`).items.map((s) => s.id), [125]);
  assert.ok(ask("/students?status=Active&class=Two&page=1&limit=20").items.every((s) => s.class === "Two" && s.status === "Active"));
});

test("due list: only students who owe, biggest first, with the total", () => {
  const r = ask("/students?status=Active&dueOnly=1&page=1&limit=25");
  assert.deepEqual(r.items.map((s) => s.due), [3000, 2000, 1000]);
  assert.equal(r.totalDue, 6000);
});

test("one student's record; other student endpoints are left alone", () => {
  assert.equal((answerFromRoster("/students/7", roster) as Student).id, 7);
  assert.equal(answerFromRoster("/students/999", roster), undefined);
  assert.equal(needsRoster("/students/classes/list"), false);
  assert.equal(needsRoster("/students/7/attendance"), false);
});

test("a new day's sheet starts blank from the newest saved one; a past day never does", () => {
  const req = blankSheetRequest("/attendance?date=2026-12-24&dept=All", "2026-12-24")!;
  assert.equal(blankSheetRequest("/attendance?date=2026-12-23&dept=All", "2026-12-24"), null);
  assert.equal(blankSheetRequest("/students?page=1", "2026-12-24"), null);
  const paths = ["/attendance?date=2026-12-20&dept=All", "/attendance?date=2026-12-23&dept=All", "/attendance?date=2026-12-23&dept=X", "/staff-attendance?date=2026-12-23"];
  assert.equal(pickSheetSource(paths, req), paths[1]);
  const sheet = blankSheet({ students: [{ id: 1, dept: "A", att: "উপস্থিত", entryTime: "x" }] }, req) as { date: string; students: { att: string; entryTime: null }[] };
  assert.equal(sheet.date, "2026-12-24");
  assert.equal(sheet.students[0].att, "");
  assert.equal(sheet.students[0].entryTime, null);
});

test("the essential lists never expire", () => {
  const old = (path: string) => ({ path, cachedAt: "2020-01-01T00:00:00Z" });
  assert.deepEqual(pickEvictions([old(rosterPath(3)), old("/auth/me"), old("/students?page=4&limit=25")], { now: Date.now(), pressure: true }), ["/students?page=4&limit=25"]);
  assert.ok(!isEssential("/students?search=a&page=1&limit=200"));
});

test("only the hosting layer's 502/503/504 counts as 'no server'", () => {
  assert.equal(isServerDown(502, undefined), true);
  assert.equal(isServerDown(503, "Service temporarily unavailable"), true);
  assert.equal(isServerDown(502, "ক্যামেরা bridge-এ পৌঁছানো যায়নি"), false);
  assert.equal(isServerDown(500, undefined), false);
});

test("the whole roster is downloaded, page by page", async () => {
  const pages: unknown[] = [];
  await runPrewarm([rosterTask({ getStudentsBasic: async (p) => { pages.push(p?.page); return { total: 450 }; } })], { isOwnerStillActive: () => true, isOnline: () => true });
  assert.deepEqual(pages, [1, 2, 3]);
});
