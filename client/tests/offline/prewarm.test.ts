// চালাতে (client/ ফোল্ডার থেকে): npm run test:offline
import test from "node:test";
import assert from "node:assert/strict";
import {
  PREWARM_MIN_GAP_MS,
  buildGuardianTasks,
  buildStaffTasks,
  runPrewarm,
  shouldRunPrewarm,
  type PrewarmApi,
  type PrewarmTask,
} from "../../src/lib/offlinePrewarmPlan.ts";
import { currentMonthInDhaka, todayInDhaka } from "../../src/lib/dhakaDate.ts";

// An api that only records the calls it receives (what is asked = which cache key gets filled).
function recordingApi(opts: { children?: { id: number }[]; failOn?: string } = {}) {
  const calls: string[] = [];
  const rec =
    (name: string, value: unknown = {}) =>
    async (...args: unknown[]) => {
      calls.push(`${name}(${args.map((a) => JSON.stringify(a)).join(",")})`);
      if (opts.failOn === name) throw new Error("HTTP 403");
      return value;
    };
  const api = {
    getDashboard: rec("getDashboard"),
    getClasses: rec("getClasses"),
    getStudentsBasic: rec("getStudentsBasic"),
    getAttendance: rec("getAttendance"),
    getStaffAttendance: rec("getStaffAttendance"),
    getHifzStudents: rec("getHifzStudents"),
    getResultClasses: rec("getResultClasses", ["one"]),
    getResultStudents: rec("getResultStudents"),
    getIncomeCategories: rec("getIncomeCategories"),
    getIncomeSummary: rec("getIncomeSummary"),
    getIncomePage: rec("getIncomePage"),
    getExpensesSummary: rec("getExpensesSummary"),
    getExpensesPage: rec("getExpensesPage"),
    getCallLog: rec("getCallLog"),
    getReportAttendance: rec("getReportAttendance"),
    getReportLateArrivals: rec("getReportLateArrivals"),
    guardian: {
      getChildren: rec("g.getChildren", opts.children ?? [{ id: 5 }, { id: 9 }]),
      getDashboard: rec("g.getDashboard"),
      getFeed: rec("g.getFeed"),
      getFeedUnreadCount: rec("g.getFeedUnreadCount"),
      getMessages: rec("g.getMessages"),
      getMessagesUnreadCount: rec("g.getMessagesUnreadCount"),
      getAttendance: rec("g.getAttendance"),
      getResults: rec("g.getResults"),
    },
  } as unknown as PrewarmApi;
  return { api, calls };
}

const online = { isOwnerStillActive: () => true, isOnline: () => true };

test("a user with every permission pre-loads exactly the lists the screens ask for (same arguments = same cache key)", async () => {
  const { api, calls } = recordingApi();
  const r = await runPrewarm(buildStaffTasks(api, () => true, "2026-12-14"), online);
  assert.deepEqual(calls, [
    'getAttendance({"dept":"All","date":"2026-12-14"})',
    'getStudentsBasic({"page":1,"limit":200})',
    "getClasses()",
    "getIncomeCategories()",
    "getIncomeSummary()",
    'getIncomePage({"page":1,"limit":25})',
    "getExpensesSummary()",
    'getExpensesPage({"page":1,"limit":25})',
    'getStaffAttendance("2026-12-14")',
    "getHifzStudents()",
    "getResultClasses()",
    "getDashboard()",
    'getIncomePage({"page":1,"limit":500})',
    'getExpensesPage({"page":1,"limit":500})',
    'getCallLog("2026-12")',
    'getReportAttendance("2026-12-01","2026-12-31")',
    'getReportLateArrivals("2026-12-01","2026-12-31","student")',
    'getReportLateArrivals("2026-12-01","2026-12-31","staff")',
    'getReportAttendance("2026-11-01","2026-11-30")',
    'getReportLateArrivals("2026-11-01","2026-11-30","student")',
    'getReportLateArrivals("2026-11-01","2026-11-30","staff")',
    'getResultStudents("one")',
  ]);
  assert.deepEqual(r, { done: 22, failed: 0, stopped: null });
});

test("only what the role may open is requested (no wasted 403s)", () => {
  const { api } = recordingApi();
  const ids = (allowed: string[]) => buildStaffTasks(api, (p) => allowed.includes(p), "2026-12-14").map((t) => t.id);
  assert.deepEqual(ids([]), []);
  assert.deepEqual(ids(["attendance"]), ["attendance-today"]);
  assert.deepEqual(ids(["attendance", "students"]), ["attendance-today", "student-roster-1", "classes"]);
  assert.deepEqual(ids(["income"]), ["income-categories", "income-summary", "income-page-1", "classes", "income-book-1"]);
  assert.deepEqual(ids(["expenses"]), ["expenses-summary", "expenses-page-1", "expenses-book-1"]);
});

test("a guardian gets the portal screens plus attendance and results for EVERY child", async () => {
  const { api, calls } = recordingApi({ children: [{ id: 5 }, { id: 9 }] });
  const r = await runPrewarm(buildGuardianTasks(api, "2026-12"), online);
  assert.deepEqual(calls, [
    "g.getChildren()",
    "g.getDashboard()",
    "g.getFeed()",
    "g.getFeedUnreadCount()",
    "g.getMessages()",
    "g.getMessagesUnreadCount()",
    'g.getAttendance(5,"2026-12")',
    "g.getResults(5)",
    'g.getAttendance(9,"2026-12")',
    "g.getResults(9)",
  ]);
  assert.equal(r.done, 10);
  assert.equal(r.stopped, null);
});

test("a guardian with no linked child still loads the rest without error", async () => {
  const { api } = recordingApi({ children: [] });
  const r = await runPrewarm(buildGuardianTasks(api, "2026-12"), online);
  assert.deepEqual(r, { done: 6, failed: 0, stopped: null });
});

test("a refused request (403 for a plan or role) is skipped and the rest still loads", async () => {
  const { api, calls } = recordingApi({ failOn: "getHifzStudents" });
  const r = await runPrewarm(buildStaffTasks(api, () => true, "2026-12-14"), online);
  assert.equal(r.failed, 1);
  assert.equal(r.done, 21);
  assert.equal(r.stopped, null);
  assert.ok(calls.indexOf("getDashboard()") > calls.indexOf("getHifzStudents()"), "tasks after the failed one still ran");
});

test("an ended session (UNAUTHORIZED) stops everything at once", async () => {
  const seen: string[] = [];
  const tasks: PrewarmTask[] = ["a", "b", "c"].map((id) => ({
    id,
    run: async () => {
      seen.push(id);
      if (id === "b") throw new Error("UNAUTHORIZED");
    },
  }));
  const r = await runPrewarm(tasks, online);
  assert.deepEqual(seen, ["a", "b"]);
  assert.deepEqual(r, { done: 1, failed: 0, stopped: "unauthorized" });
});

test("it stops quietly when the phone goes offline, the user logs out, or time runs out", async () => {
  const make = (log: string[]): PrewarmTask[] => ["a", "b", "c"].map((id) => ({ id, run: async () => void log.push(id) }));

  let onlineNow = true;
  const l1: string[] = [];
  const t1 = make(l1);
  t1[0].run = async () => {
    l1.push("a");
    onlineNow = false;
  };
  assert.equal((await runPrewarm(t1, { isOwnerStillActive: () => true, isOnline: () => onlineNow })).stopped, "offline");
  assert.deepEqual(l1, ["a"]);

  let owner = true;
  const l2: string[] = [];
  const t2 = make(l2);
  t2[1].run = async () => {
    l2.push("b");
    owner = false;
  };
  assert.equal((await runPrewarm(t2, { isOwnerStillActive: () => owner, isOnline: () => true })).stopped, "owner-changed");
  assert.deepEqual(l2, ["a", "b"]);

  let clock = 0;
  const l3: string[] = [];
  const t3 = make(l3);
  t3[0].run = async () => {
    l3.push("a");
    clock = 61_000;
  };
  assert.equal((await runPrewarm(t3, { ...online, now: () => clock, budgetMs: 60_000 })).stopped, "budget");
  assert.deepEqual(l3, ["a"]);
});

test("pre-loading repeats at most every 6 hours, and a bad stamp or clock change never blocks it", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  assert.equal(shouldRunPrewarm(null, now), true);
  assert.equal(shouldRunPrewarm(Number.NaN, now), true);
  assert.equal(shouldRunPrewarm(now - 60_000, now), false);
  assert.equal(shouldRunPrewarm(now - PREWARM_MIN_GAP_MS + 1, now), false);
  assert.equal(shouldRunPrewarm(now - PREWARM_MIN_GAP_MS, now), true);
  assert.equal(shouldRunPrewarm(now + 3_600_000, now), true, "a stamp in the future (clock changed) is ignored");
});

test("'today' and 'this month' follow Bangladesh time, like the screens", () => {
  // 19:00 UTC on 13 Dec is 01:00 on 14 Dec in Dhaka (UTC+6)
  assert.equal(todayInDhaka(new Date("2026-12-13T19:00:00Z")), "2026-12-14");
  assert.equal(todayInDhaka(new Date("2026-12-13T17:59:00Z")), "2026-12-13");
  assert.equal(currentMonthInDhaka(new Date("2026-11-30T20:00:00Z")), "2026-12");
});
