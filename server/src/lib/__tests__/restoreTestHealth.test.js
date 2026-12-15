import { describe, it, expect } from "vitest";
import {
  inspectSnapshot,
  planInserts,
  droppedColumns,
  evaluateRestoreTestHealth,
  isTestDue,
  pickDue,
  shouldAlert,
  mergeResult,
} from "../restoreTestHealth";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-13T00:00:00Z");
const SPEC = { format: "madrasah-pg-json", requiredTables: ["users", "students", "settings"], tables: ["users", "students", "settings", "attendance"] };
const goodDoc = () => ({
  format: "madrasah-pg-json",
  tables: { users: [{ id: 1 }], students: [{ id: 1 }, { id: 2 }], settings: [], attendance: [] },
  counts: { users: 1, students: 2, settings: 0, attendance: 0 },
});

describe("inspectSnapshot", () => {
  it("accepts a consistent copy and totals the rows", () => {
    const r = inspectSnapshot(goodDoc(), SPEC);
    expect(r.ok).toBe(true);
    expect(r.totalRows).toBe(3);
    expect(r.tables).toHaveLength(4);
  });

  it("rejects non-objects and a missing tables block", () => {
    expect(inspectSnapshot(null, SPEC).ok).toBe(false);
    expect(inspectSnapshot([], SPEC).ok).toBe(false);
    expect(inspectSnapshot({ format: "madrasah-pg-json" }, SPEC).ok).toBe(false);
  });

  it("flags a required table that is missing", () => {
    const doc = goodDoc();
    delete doc.tables.students;
    const r = inspectSnapshot(doc, SPEC);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toContain("students");
  });

  it("flags a row count that disagrees with what the copy declares", () => {
    const doc = goodDoc();
    doc.counts.students = 5;
    const r = inspectSnapshot(doc, SPEC);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toContain("students");
  });

  it("flags a wrong format and non-array tables", () => {
    expect(inspectSnapshot({ ...goodDoc(), format: "other" }, SPEC).ok).toBe(false);
    const doc = goodDoc();
    doc.tables.attendance = "oops";
    expect(inspectSnapshot(doc, SPEC).ok).toBe(false);
  });

  it("only warns (does not fail) about unknown and missing optional tables", () => {
    const doc = goodDoc();
    delete doc.tables.attendance;
    doc.tables.mystery = [{ id: 1 }];
    const r = inspectSnapshot(doc, SPEC);
    expect(r.ok).toBe(true);
    expect(r.warnings.join(" ")).toContain("mystery");
    expect(r.warnings.join(" ")).toContain("attendance");
  });

  it("refuses table names that are not plain identifiers", () => {
    const doc = goodDoc();
    doc.tables['x"; drop table users; --'] = [];
    expect(inspectSnapshot(doc, SPEC).ok).toBe(false);
  });
});

describe("planInserts / droppedColumns", () => {
  it("drops columns that no longer exist and keeps column order stable", () => {
    const plan = planInserts([{ id: 1, name: "a", gone: 1 }, { id: 2, name: "b", gone: 2 }], ["id", "name"]);
    expect(plan).toHaveLength(1);
    expect(plan[0].cols).toEqual(["id", "name"]);
    expect(plan[0].values).toEqual([[1, "a"], [2, "b"]]);
  });

  it("starts a new batch when the column set changes", () => {
    const plan = planInserts([{ id: 1, a: 1 }, { id: 2, a: 2 }, { id: 3 }], ["id", "a"]);
    expect(plan).toHaveLength(2);
    expect(plan[1].cols).toEqual(["id"]);
  });

  it("caps a batch by rows and by bound parameters", () => {
    const rows = Array.from({ length: 1200 }, (_, i) => ({ id: i }));
    expect(planInserts(rows, ["id"]).map((b) => b.values.length)).toEqual([500, 500, 200]);
    expect(planInserts(rows, ["id"], { maxParams: 100, maxRows: 500 })[0].values).toHaveLength(100);
  });

  it("skips rows that keep no usable column", () => {
    expect(planInserts([{ gone: 1 }], ["id"])).toEqual([]);
  });

  it("lists columns the live table lost", () => {
    expect(droppedColumns([{ id: 1, old: 2 }, { id: 2, older: 3 }], ["id"])).toEqual(["old", "older"]);
  });
});

describe("evaluateRestoreTestHealth", () => {
  const inst = { status: "active", created_at: "2025-01-01T00:00:00Z" };
  it("green when a test passed recently", () => {
    const state = { lastStatus: "passed", lastPassedAt: new Date(NOW - 3 * DAY).toISOString() };
    expect(evaluateRestoreTestHealth({ institution: inst, state, now: NOW }).level).toBe("green");
  });
  it("yellow when the last pass is older than 45 days", () => {
    const state = { lastStatus: "passed", lastPassedAt: new Date(NOW - 50 * DAY).toISOString() };
    const h = evaluateRestoreTestHealth({ institution: inst, state, now: NOW });
    expect(h.level).toBe("yellow");
    expect(h.code).toBe("stale");
  });
  it("red when the latest test failed, with the first problem", () => {
    const state = { lastStatus: "failed", lastProblems: ["students: ফেরানো যায়নি"], lastPassedAt: new Date(NOW - DAY).toISOString() };
    const h = evaluateRestoreTestHealth({ institution: inst, state, now: NOW });
    expect(h.level).toBe("red");
    expect(h.message).toContain("students");
  });
  it("yellow (not red) when never tested, 'new' for a young institution", () => {
    expect(evaluateRestoreTestHealth({ institution: inst, state: null, now: NOW }).code).toBe("never");
    const young = { status: "trial", created_at: new Date(NOW - 5 * DAY).toISOString() };
    expect(evaluateRestoreTestHealth({ institution: young, state: null, now: NOW }).code).toBe("new");
  });
  it("yellow when there was no copy to test; none for cancelled", () => {
    expect(evaluateRestoreTestHealth({ institution: inst, state: { lastStatus: "no_copy" }, now: NOW }).code).toBe("no_copy");
    expect(evaluateRestoreTestHealth({ institution: { status: "cancelled" }, state: null, now: NOW }).level).toBe("none");
  });
});

describe("scheduling", () => {
  it("is due when never tested, and monthly after a pass", () => {
    expect(isTestDue(null, NOW)).toBe(true);
    const recent = { lastTestAt: new Date(NOW - 10 * DAY).toISOString(), lastStatus: "passed" };
    const old = { lastTestAt: new Date(NOW - 30 * DAY).toISOString(), lastStatus: "passed" };
    expect(isTestDue(recent, NOW)).toBe(false);
    expect(isTestDue(old, NOW)).toBe(true);
  });

  it("retries a failure after a day, not sooner", () => {
    const fresh = { lastTestAt: new Date(NOW - 3 * 60 * 60 * 1000).toISOString(), lastStatus: "failed" };
    const day = { lastTestAt: new Date(NOW - 25 * 60 * 60 * 1000).toISOString(), lastStatus: "failed" };
    expect(isTestDue(fresh, NOW)).toBe(false);
    expect(isTestDue(day, NOW)).toBe(true);
  });

  it("picks never-tested first, then oldest, within the limit, skipping cancelled", () => {
    const iso = (d) => new Date(NOW - d * DAY).toISOString();
    const rows = [
      { institution: { code: "b", status: "active" }, state: { lastTestAt: iso(35), lastStatus: "passed" } },
      { institution: { code: "never", status: "active" }, state: null },
      { institution: { code: "a", status: "active" }, state: { lastTestAt: iso(60), lastStatus: "passed" } },
      { institution: { code: "x", status: "cancelled" }, state: null },
      { institution: { code: "fresh", status: "active" }, state: { lastTestAt: iso(2), lastStatus: "passed" } },
    ];
    expect(pickDue(rows, { now: NOW, limit: 3 }).map((r) => r.institution.code)).toEqual(["never", "a", "b"]);
    expect(pickDue(rows, { now: NOW, limit: 1 }).map((r) => r.institution.code)).toEqual(["never"]);
  });
});

describe("alerts and merge", () => {
  it("alerts on a failure at most once a day", () => {
    expect(shouldAlert({ lastStatus: "passed" }, NOW)).toBe(false);
    expect(shouldAlert({ lastStatus: "failed" }, NOW)).toBe(true);
    expect(shouldAlert({ lastStatus: "failed", lastAlertAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString() }, NOW)).toBe(false);
    expect(shouldAlert({ lastStatus: "failed", lastAlertAt: new Date(NOW - 26 * 60 * 60 * 1000).toISOString() }, NOW)).toBe(true);
  });

  it("a pass records lastPassedAt and clears the alert marker; a failure keeps both", () => {
    const passed = mergeResult({ lastAlertAt: "2026-12-01T00:00:00Z" }, { status: "passed", rows: 10, tables: 3 }, NOW);
    expect(passed.lastPassedAt).toBe(new Date(NOW).toISOString());
    expect(passed.lastAlertAt).toBe("");
    const failed = mergeResult(passed, { status: "failed", problems: ["x"] }, NOW + DAY);
    expect(failed.lastPassedAt).toBe(passed.lastPassedAt);
    expect(failed.lastStatus).toBe("failed");
    expect(failed.lastProblems).toEqual(["x"]);
  });

  it("caps long problem lists", () => {
    const many = Array.from({ length: 50 }, (_, i) => `p${i}`);
    const s = mergeResult(null, { status: "failed", problems: many }, NOW);
    expect(s.lastProblems).toHaveLength(21);
  });
});
