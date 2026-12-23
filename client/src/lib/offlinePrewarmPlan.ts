/**
 * Offline pre-download of DATA (docs/OFFLINE_FIRST_TESTING.md §5).
 *
 * The app already remembers the last answer of every screen you open. This adds
 * the other half: right after login, while the phone is online, quietly load the
 * handful of lists the offline-capable screens need — so a teacher who has never
 * opened "Attendance" today can still take today's attendance offline.
 *
 * This file is pure (no network, no storage): it only decides WHAT to load and
 * runs the list politely. lib/offlinePrewarm.ts connects it to the real api.
 * Everything is loaded through the normal api functions, so the answers land in
 * the normal offline cache (offlineCache.ts) under exactly the key the screens use.
 *
 * Older months: the whole income/expense book (bookTask) and the attendance
 * reports of the last 12 months (reportTasks); offlineLedger.ts answers any
 * page, filter or date range from those. Photos/documents are never pre-loaded.
 */
import { ROSTER_PAGE_SIZE } from "./offlineFallback.ts";
import { BOOK_PAGE_SIZE, bookPages, monthBounds, shiftMonth, type Book } from "./offlineLedger.ts";
import type { Permission } from "./permissions";

/** Returns follow-up tasks (e.g. one per child) or nothing. */
export interface PrewarmTask {
  id: string;
  run: () => Promise<PrewarmTask[] | void>;
}

/** The slice of `api` used here. Written as methods so the real api object fits. */
export interface PrewarmApi {
  getDashboard(): Promise<unknown>;
  getClasses(): Promise<unknown>;
  getStudentsBasic(p?: { status?: string; page?: number; limit?: number; dueOnly?: boolean }): Promise<unknown>;
  getAttendance(p?: { date?: string; dept?: string }): Promise<unknown>;
  getStaffAttendance(date?: string): Promise<unknown>;
  getHifzStudents(): Promise<unknown>;
  getResultClasses(): Promise<string[]>;
  getResultStudents(className: string): Promise<unknown>;
  getIncomeCategories(): Promise<unknown>;
  getIncomeSummary(): Promise<unknown>;
  getIncomePage(p?: { page?: number; limit?: number }): Promise<unknown>;
  getExpensesSummary(): Promise<unknown>;
  getExpensesPage(p?: { page?: number; limit?: number }): Promise<unknown>;
  getCallLog(month: string): Promise<unknown>;
  getReportAttendance(from: string, to: string): Promise<unknown>;
  getReportLateArrivals(from: string, to: string, type: "student" | "staff"): Promise<unknown>;
  guardian: {
    getChildren(): Promise<{ id: number }[]>;
    getDashboard(): Promise<unknown>;
    getFeed(type?: undefined): Promise<unknown>;
    getFeedUnreadCount(): Promise<unknown>;
    getMessages(): Promise<unknown>;
    getMessagesUnreadCount(): Promise<unknown>;
    getAttendance(studentId: number, month?: string): Promise<unknown>;
    getResults(studentId: number): Promise<unknown>;
  };
}

const task = (id: string, fn: () => Promise<unknown>): PrewarmTask => ({
  id,
  run: async () => {
    await fn();
  },
});

/**
 * Every student's text record (no photos), page by page: any page, search,
 * class or single record then opens offline (offlineFallback.ts).
 */
export function rosterTask(api: Pick<PrewarmApi, "getStudentsBasic">, page = 1): PrewarmTask {
  return {
    id: `student-roster-${page}`,
    run: async () => {
      const r = (await api.getStudentsBasic({ page, limit: ROSTER_PAGE_SIZE })) as { total?: number } | undefined;
      if (page > 1) return;
      const pages = Math.ceil((r?.total ?? 0) / ROSTER_PAGE_SIZE);
      return Array.from({ length: Math.max(0, pages - 1) }, (_, i) => rosterTask(api, i + 2));
    },
  };
}

/** Every income (or expense) entry, page by page. */
export function bookTask(api: Pick<PrewarmApi, "getIncomePage" | "getExpensesPage">, book: Book, page = 1): PrewarmTask {
  return {
    id: `${book}-book-${page}`,
    run: async () => {
      const ask = { page, limit: BOOK_PAGE_SIZE };
      const r = await (book === "income" ? api.getIncomePage(ask) : api.getExpensesPage(ask));
      if (page > 1) return;
      const pages = bookPages(r as { total?: number; limit?: number } | undefined);
      return Array.from({ length: Math.max(0, pages - 1) }, (_, i) => bookTask(api, book, i + 2));
    },
  };
}

/** Attendance reports, one month each: `first` months back … `last` months back (0 = this month). */
export function reportTasks(
  api: PrewarmApi,
  can: (permission: Permission) => boolean,
  today: string,
  first: number,
  last: number
): PrewarmTask[] {
  if (!can("reports")) return [];
  const tasks: PrewarmTask[] = [];
  for (let back = first; back <= last; back += 1) {
    const { from, to } = monthBounds(shiftMonth(today.slice(0, 7), -back));
    tasks.push(task(`report-attendance-${from}`, () => api.getReportAttendance(from, to)));
    tasks.push(task(`report-late-students-${from}`, () => api.getReportLateArrivals(from, to, "student")));
    if (can("staffAttendance")) tasks.push(task(`report-late-staff-${from}`, () => api.getReportLateArrivals(from, to, "staff")));
  }
  return tasks;
}

/** Months that hardly change any more: fetched once a week. */
export const OLD_MONTHS = { first: 2, last: 11 };
export const OLD_MONTHS_GAP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Staff phone. Only what the user's role may open (the server would refuse the
 * rest anyway) — `can` is canAccess(role, …), passed in so this file stays pure. The calls below are copied from the screens, argument for
 * argument: Students (everyone), Income (with fee collection), Expenses, Attendance ("All" departments, today), Staff attendance (today), Hifz.
 * Settings / class options / class tree are NOT listed: AppSettingsContext
 * already loads and caches them on every start.
 */
export function buildStaffTasks(api: PrewarmApi, can: (permission: Permission) => boolean, today: string): PrewarmTask[] {
  const tasks: PrewarmTask[] = [];
  if (can("attendance")) {
    tasks.push(task("attendance-today", () => api.getAttendance({ dept: "All", date: today })));
  }
  if (can("students")) {
    tasks.push(rosterTask(api));
    tasks.push(task("classes", () => api.getClasses()));
  }
  // The Income / Expense screens, so money can be entered offline.
  if (can("income")) {
    tasks.push(task("income-categories", () => api.getIncomeCategories()));
    tasks.push(task("income-summary", () => api.getIncomeSummary()));
    tasks.push(task("income-page-1", () => api.getIncomePage({ page: 1, limit: 25 })));
    // The Income screen loads the class list too.
    if (!can("students")) tasks.push(task("classes", () => api.getClasses()));
  }
  if (can("expenses")) {
    tasks.push(task("expenses-summary", () => api.getExpensesSummary()));
    tasks.push(task("expenses-page-1", () => api.getExpensesPage({ page: 1, limit: 25 })));
  }
  if (can("staffAttendance")) {
    tasks.push(task("staff-attendance-today", () => api.getStaffAttendance(today)));
  }
  if (can("hifz")) {
    tasks.push(task("hifz-students", () => api.getHifzStudents()));
  }
  // Marks entry: the class list, then every class's students.
  if (can("results")) {
    tasks.push({
      id: "result-classes",
      run: async () => {
        const classes = await api.getResultClasses();
        return classes.map((c) => task(`result-students-${c}`, () => api.getResultStudents(c)));
      },
    });
  }
  if (can("dashboard")) {
    tasks.push(task("dashboard", () => api.getDashboard()));
  }
  // Last, because they are the biggest: older money entries and reports.
  if (can("income")) tasks.push(bookTask(api, "income"));
  if (can("expenses")) tasks.push(bookTask(api, "expenses"));
  if (can("reports") && can("students")) tasks.push(task("call-log", () => api.getCallLog(today.slice(0, 7))));
  tasks.push(...reportTasks(api, can, today, 0, OLD_MONTHS.first - 1));
  return tasks;
}

/** Guardian phone: the portal's screens, for every linked child. */
export function buildGuardianTasks(api: PrewarmApi, month: string): PrewarmTask[] {
  return [
    {
      id: "children",
      run: async () => {
        const kids = await api.guardian.getChildren();
        return kids.flatMap((kid) => [
          task(`attendance-${kid.id}`, () => api.guardian.getAttendance(kid.id, month)),
          task(`results-${kid.id}`, () => api.guardian.getResults(kid.id)),
        ]);
      },
    },
    task("guardian-dashboard", () => api.guardian.getDashboard()),
    task("feed", () => api.guardian.getFeed()),
    task("feed-unread", () => api.guardian.getFeedUnreadCount()),
    task("messages", () => api.guardian.getMessages()),
    task("messages-unread", () => api.guardian.getMessagesUnreadCount()),
  ];
}

export const PREWARM_MIN_GAP_MS = 2 * 60 * 60 * 1000;

/** At most once every 2 hours per user; a missing / unreadable stamp means "run". */
export function shouldRunPrewarm(lastRunMs: number | null, now: number, minGapMs: number = PREWARM_MIN_GAP_MS): boolean {
  if (lastRunMs == null || !Number.isFinite(lastRunMs)) return true;
  if (lastRunMs > now) return true; // clock was changed — don't get stuck "in the future"
  return now - lastRunMs >= minGapMs;
}

export type PrewarmStop = "unauthorized" | "offline" | "owner-changed" | "budget" | null;

export interface PrewarmResult {
  done: number;
  failed: number;
  stopped: PrewarmStop;
}

export interface PrewarmOptions {
  /** false once the user logged out / another user logged in */
  isOwnerStillActive: () => boolean;
  isOnline: () => boolean;
  now?: () => number;
  /** stop starting new requests after this long (default 2 min) */
  budgetMs?: number;
}

/**
 * Runs the tasks ONE AT A TIME (gentle on a phone and on the server), in order.
 *  - a refused request (403 for a role/plan, 404, 500) is skipped, never fatal;
 *  - "UNAUTHORIZED" (session ended) stops everything at once;
 *  - going offline / logging out / running out of time stops quietly;
 *  - follow-up tasks returned by a task (a guardian's children) run next.
 */
export async function runPrewarm(initial: PrewarmTask[], opts: PrewarmOptions): Promise<PrewarmResult> {
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.budgetMs ?? 120_000);
  const queue = [...initial];
  const result: PrewarmResult = { done: 0, failed: 0, stopped: null };

  while (queue.length) {
    if (!opts.isOwnerStillActive()) return { ...result, stopped: "owner-changed" };
    if (!opts.isOnline()) return { ...result, stopped: "offline" };
    if (now() > deadline) return { ...result, stopped: "budget" };

    const next = queue.shift() as PrewarmTask;
    try {
      const more = await next.run();
      result.done += 1;
      if (Array.isArray(more)) queue.push(...more);
    } catch (err) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") return { ...result, stopped: "unauthorized" };
      result.failed += 1;
    }
  }
  return result;
}
