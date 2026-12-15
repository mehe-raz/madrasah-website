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
import { buildGuardianTasks, buildStaffTasks, runPrewarm, shouldRunPrewarm } from "./offlinePrewarmPlan";

const START_DELAY_MS = 8000; // after the page's own loads and the page-file download have started
const STAMP_PREFIX = "madrasah:prewarm:";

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
  const tasks =
    group === "guardian"
      ? buildGuardianTasks(api, currentMonthInDhaka())
      : group === "staff" && role
        ? buildStaffTasks(api, (permission) => canAccess(role, permission), todayInDhaka())
        : [];
  if (tasks.length === 0) return;

  running = true;
  try {
    const result = await runPrewarm(tasks, {
      isOwnerStillActive: () => getOfflineOwner() === ownerKey,
      isOnline: () => navigator.onLine,
    });
    // Only a run that wasn't cut short counts; an interrupted one is retried next start.
    if (result.stopped === null) writeStamp(ownerKey, Date.now());
  } finally {
    running = false;
  }
}

export function requestPrewarm(ownerKey: string, role?: string): void {
  if (!import.meta.env.PROD) return; // no pre-download while developing
  window.setTimeout(() => void start(ownerKey, role).catch(() => {}), START_DELAY_MS);
}
