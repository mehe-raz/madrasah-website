/**
 * Who the offline data on this device currently belongs to.
 *
 * The offline cache (offlineCache.ts) and the outbox (offlineDb.ts) live in
 * IndexedDB and survive logout, so on a shared phone they could otherwise
 * leak to — or be sent by — the next person who logs in
 * (docs/MOBILE_SECURITY_REPORT.md #১). Rules enforced from here:
 *  - cached GET responses belong to one owner; when a different owner
 *    appears (or on logout) the cache is wiped;
 *  - every outbox entry is stamped with its owner, and an owner only ever
 *    sees/flushes their own entries (see offlineDb.ts).
 *
 * Owner key: "staff:<id>" or "guardian:<id>". Set by AuthContext /
 * GuardianAuthContext via activateOfflineOwner() in sessionCleanup.ts.
 */
import { clearGetCache } from "./offlineCache";

const OWNER_MARKER_KEY = "madrasah-offline-owner";

let currentOwner: string | null = null;

/** Whether this device was last used by a logged-in staff member. Only a hint for
 *  what to load first (the cookie can't be read here), never a permission check. */
export function wasStaffSession(): boolean {
  try {
    return localStorage.getItem(OWNER_MARKER_KEY)?.startsWith("staff:") ?? false;
  } catch {
    return true;
  }
}

export function getOfflineOwner(): string | null {
  return currentOwner;
}

export function setOfflineOwner(key: string | null): void {
  currentOwner = key;
  if (!key) return;
  try {
    // The marker survives reloads, so the same person keeps their offline
    // cache across page loads, while a different person never inherits it.
    if (localStorage.getItem(OWNER_MARKER_KEY) !== key) {
      clearGetCache().catch(() => {});
      localStorage.setItem(OWNER_MARKER_KEY, key);
    }
  } catch {
    /* localStorage unavailable — logout still wipes the cache */
  }
}

/** Logout: forget the owner and wipe the cached GET responses. The outbox is
 *  deliberately kept (unsynced work must not be silently dropped) — it stays
 *  stamped with its owner and is invisible to anyone else. */
export async function clearOfflineSessionData(): Promise<void> {
  currentOwner = null;
  try {
    localStorage.removeItem(OWNER_MARKER_KEY);
  } catch {
    /* ignore */
  }
  await clearGetCache().catch(() => {});
}
