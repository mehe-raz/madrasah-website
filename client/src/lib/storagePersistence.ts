/**
 * Asks the browser not to throw away this site's offline data when the phone runs
 * low on space. Without it Chrome may silently evict IndexedDB — and with it the
 * outbox (attendance / fees / admissions saved offline but not yet sent).
 *
 * Chrome decides by itself (installed app, notifications allowed, regular use);
 * there is no popup, and a "no" is harmless — the app works exactly as before.
 */
export interface StorageStatus {
  /** null = the browser can't tell */
  persisted: boolean | null;
  usage: number | null;
  quota: number | null;
}

export async function getStorageStatus(): Promise<StorageStatus> {
  const storage = typeof navigator !== "undefined" ? navigator.storage : undefined;
  const status: StorageStatus = { persisted: null, usage: null, quota: null };
  if (!storage) return status;
  try {
    if (storage.persisted) status.persisted = await storage.persisted();
  } catch {
    /* unknown */
  }
  try {
    if (storage.estimate) {
      const est = await storage.estimate();
      status.usage = est.usage ?? null;
      status.quota = est.quota ?? null;
    }
  } catch {
    /* unknown */
  }
  return status;
}

let asked = false;

/** Safe to call on every login / session restore; asks the browser at most once per page load. */
export async function requestPersistentStorage(): Promise<boolean> {
  if (asked) return false;
  asked = true;
  try {
    const storage = navigator.storage;
    if (!storage?.persist) return false;
    if (storage.persisted && (await storage.persisted())) return true;
    return await storage.persist();
  } catch {
    return false;
  }
}
