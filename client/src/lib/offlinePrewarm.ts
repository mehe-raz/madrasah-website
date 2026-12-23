/**
 * Glue for lib/offlinePrewarmPlan.ts: after a login / session restore, load the
 * core lists into the offline cache in the background (docs/OFFLINE_FIRST_TESTING.md §5).
 * Called from activateOfflineOwner (sessionCleanup.ts). Silent, best effort.
 */
import { api } from "./api";
import { currentMonthInDhaka, todayInDhaka } from "./dhakaDate";
import { canPrecacheNow, groupForOwner } from "./offlinePrecache";
import { getOfflineOwner } from "./offlineSession";
import { canAccess } from "./permissions";
import { DATA_CHANGED_EVENT } from "./offlineFallback";
import type { Book } from "./offlineLedger";
import {
  OLD_MONTHS,
  OLD_MONTHS_GAP_MS,
  bookTask,
  buildGuardianTasks,
  buildStaffTasks,
  reportTasks,
  rosterTask,
  runPrewarm,
  shouldRunPrewarm,
} from "./offlinePrewarmPlan";

const START_DELAY_MS = 8000; // after the page's own loads and the page-file download have started
const STAMP_PREFIX = "madrasah:prewarm:";
const OLD_MONTHS_STAMP = "old-months:"; // + ownerKey, after STAMP_PREFIX

let running = false;

function readStamp(ownerKey: string): number | null {
  try {
    const raw = localStorage.getItem(STAMP_PREFIX + ownerKey);
    return raw ? Number(raw) : null;
  } catch {
    return null;
  }
}

function writeStamp(ownerKey: string, at: number): void {
  try {
    localStorage.setItem(STAMP_PREFIX + ownerKey, String(at));
  } catch {
    /* private mode / full storage — then it simply runs again next time */
  }
}

async function start(ownerKey: string, role: string | undefined): Promise<void> {
  if (running) return;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection ?? null;
  if (!canPrecacheNow({ online: navigator.onLine, connection })) return; // Data Saver / 2G / offline
  if (getOfflineOwner() !== ownerKey) return; // logged out during the delay
  if (!shouldRunPrewarm(readStamp(ownerKey), Date.now())) return;

  const group = groupForOwner(ownerKey);
  const opts = {
    isOwnerStillActive: () => getOfflineOwner() === ownerKey,
    isOnline: () => navigator.onLine,
  };
  const tasks =
    group === "guardian"
      ? buildGuardianTasks(api, currentMonthInDhaka())
      : group === "staff" && role
        ? buildStaffTasks(api, (permission) => canAccess(role, permission), todayInDhaka())
        : [];
  if (tasks.length === 0) return;

  running = true;
  try {
    const result = await runPrewarm(tasks, opts);
    // Only a run that wasn't cut short counts; an interrupted one is retried next start.
    if (result.stopped !== null) return;
    writeStamp(ownerKey, Date.now());

    const oldKey = OLD_MONTHS_STAMP + ownerKey;
    if (group !== "staff" || !role || !shouldRunPrewarm(readStamp(oldKey), Date.now(), OLD_MONTHS_GAP_MS)) return;
    const old = reportTasks(api, (p) => canAccess(role, p), todayInDhaka(), OLD_MONTHS.first, OLD_MONTHS.last);
    if ((await runPrewarm(old, opts)).stopped === null) writeStamp(oldKey, Date.now());
  } finally {
    running = false;
  }
}

// After a fee or an admission the saved student list has the wrong due: fetch it
// again (once, a few seconds after the last change) so the next offline fee is right.
let refreshTimer: number | undefined;
let refreshOwner: { key: string; role?: string } | null = null;
function refreshRosterSoon(): void {
  const owner = refreshOwner;
  if (!owner?.role || !canAccess(owner.role, "students")) return;
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    void runPrewarm([rosterTask(api)], {
      isOwnerStillActive: () => getOfflineOwner() === owner.key,
      isOnline: () => navigator.onLine,
    });
  }, 5000);
}

// After a money entry changed, the saved book is fetched again once things are
// quiet: it is bigger than one page, so not after every single entry.
const bookTimers: Partial<Record<Book, number>> = {};
function refreshBookSoon(book: Book): void {
  const owner = refreshOwner;
  if (!owner?.role || !canAccess(owner.role, book)) return;
  window.clearTimeout(bookTimers[book]);
  bookTimers[book] = window.setTimeout(() => {
    void runPrewarm([bookTask(api, book)], {
      isOwnerStillActive: () => getOfflineOwner() === owner.key,
      isOnline: () => navigator.onLine,
    });
  }, 30_000);
}

function onDataChanged(event: Event): void {
  const path = String((event as CustomEvent<string>).detail ?? "");
  if (path.startsWith("/expenses")) return refreshBookSoon("expenses");
  refreshRosterSoon();
  if (!path.startsWith("/students")) refreshBookSoon("income");
}

export function requestPrewarm(ownerKey: string, role?: string): void {
  if (!import.meta.env.PROD) return; // no pre-download while developing
  if (!refreshOwner) window.addEventListener(DATA_CHANGED_EVENT, onDataChanged);
  refreshOwner = { key: ownerKey, role };
  window.setTimeout(() => void start(ownerKey, role).catch(() => {}), START_DELAY_MS);
}
