/**
 * Tells the service worker (public/sw.js) to download every page of the app in
 * the background, so a screen that was never opened while online still opens
 * offline. Called once a user is known (sessionCleanup.ts → activateOfflineOwner).
 *
 * Staff phones get the staff screens, guardian phones the guardian portal —
 * never both. It is skipped on Data Saver and on 2G, waits for the network if the
 * phone is offline, and the worker itself skips files it already has, so repeating
 * it costs only the few-KB file list.
 */
export type PrecacheGroup = "staff" | "guardian";

interface ConnectionInfo {
  saveData?: boolean;
  effectiveType?: string;
}

/** "staff:12" → "staff", "guardian:7" → "guardian" (keys from offlineSession.ts). */
export function groupForOwner(ownerKey: string): PrecacheGroup | null {
  if (ownerKey.startsWith("staff:")) return "staff";
  if (ownerKey.startsWith("guardian:")) return "guardian";
  return null;
}

export function canPrecacheNow(input: { online: boolean; connection?: ConnectionInfo | null }): boolean {
  if (!input.online) return false;
  const c = input.connection;
  if (c?.saveData) return false;
  if (c?.effectiveType === "slow-2g" || c?.effectiveType === "2g") return false;
  return true;
}

const START_DELAY_MS = 5000; // let the page finish loading first
const wanted = new Set<PrecacheGroup>();
let listening = false;

function trySend(): void {
  const connection = (navigator as Navigator & { connection?: ConnectionInfo }).connection ?? null;
  if (!canPrecacheNow({ online: navigator.onLine, connection })) return;
  for (const group of [...wanted]) {
    wanted.delete(group);
    navigator.serviceWorker.ready.then((registration) => registration.active?.postMessage({ type: "PRECACHE", group })).catch(() => {});
  }
}

export function requestPrecache(group: PrecacheGroup): void {
  // No service worker in dev (registerServiceWorker only runs in production builds).
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  wanted.add(group);
  if (!listening) {
    listening = true;
    window.addEventListener("online", trySend); // retry when the network comes back
  }
  window.setTimeout(trySend, START_DELAY_MS);
}
