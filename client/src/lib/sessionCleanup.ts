/**
 * Login/logout housekeeping shared by AuthContext and GuardianAuthContext
 * (docs/MOBILE_SECURITY_REPORT.md #১ #২): offline-data ownership and push
 * subscription cleanup on a shared phone.
 */
import { countPendingOutboxEntries } from "./offlineDb";
import { groupForOwner, requestPrecache } from "./offlinePrecache";
import { requestPrewarm } from "./offlinePrewarm";
import { setOfflineOwner } from "./offlineSession";
import { flushOutbox } from "./offlineSync";
import { requestPersistentStorage } from "./storagePersistence";

/** A user is known (login / session restore): bind offline data to them and
 *  send whatever they had queued earlier. */
export function activateOfflineOwner(key: string, role?: string): void {
  setOfflineOwner(key);
  if (navigator.onLine) flushOutbox().catch(() => {});
  // Offline readiness (docs/OFFLINE_FIRST_TESTING.md): ask the browser to keep this
  // site's data when space runs low, and download this audience's pages in the
  // background so every screen opens offline. Both are best-effort and silent.
  void requestPersistentStorage();
  const group = groupForOwner(key);
  if (group) requestPrecache(group);
  // …and the core DATA lists (today's attendance sheet, student/fee lists, a guardian's
  // children), so the offline-capable screens work even if never opened online.
  requestPrewarm(key, role);
}

/** How many of this user's offline entries are still unsent, after one last
 *  best-effort flush. Used to warn before logout. */
export async function countUnsyncedAfterFlush(): Promise<number> {
  try {
    if (navigator.onLine) await flushOutbox();
  } catch {
    /* offline or server error — fall through to the count */
  }
  try {
    return await countPendingOutboxEntries();
  } catch {
    return 0;
  }
}

/** Removes this device's push subscription from the server (while the login
 *  cookie is still valid) and from the browser, so notifications for the
 *  logged-out account stop arriving on this phone. Best-effort: never throws. */
export async function removePushSubscription(
  unsubscribeOnServer: (endpoint: string) => Promise<unknown>
): Promise<void> {
  try {
    if (!("serviceWorker" in navigator)) return;
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return;
    await unsubscribeOnServer(subscription.endpoint).catch(() => {});
    await subscription.unsubscribe();
  } catch {
    /* push unsupported or already gone — nothing to clean up */
  }
}
