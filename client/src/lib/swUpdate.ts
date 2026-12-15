/**
 * Service-worker registration + "new version available" state.
 *
 * public/sw.js does not call skipWaiting() by itself: a freshly deployed
 * worker waits until the user taps "refresh" (OfflineStatusBar), so a deploy
 * never swaps code under someone mid-form. This module registers the worker,
 * notices a waiting one, and lets the UI trigger the switch + reload.
 */
let waitingWorker: ServiceWorker | null = null;
let userRequestedUpdate = false;
const listeners = new Set<() => void>();

function setWaiting(worker: ServiceWorker | null) {
  waitingWorker = worker;
  listeners.forEach((l) => l());
}

export function subscribeUpdateAvailable(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getUpdateAvailable() {
  return waitingWorker !== null;
}

/** Activates the waiting worker; the page reloads once it takes control. */
export function applyUpdate() {
  userRequestedUpdate = true;
  waitingWorker?.postMessage({ type: "SKIP_WAITING" });
}

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;

  // Reload only for an update the user asked for. The very first install
  // also fires "controllerchange" (clients.claim) and must not reload.
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!userRequestedUpdate || reloading) return;
    reloading = true;
    window.location.reload();
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        // A new version may already be waiting from an earlier visit.
        if (registration.waiting && navigator.serviceWorker.controller) {
          setWaiting(registration.waiting);
        }
        registration.addEventListener("updatefound", () => {
          const incoming = registration.installing;
          if (!incoming) return;
          incoming.addEventListener("statechange", () => {
            // "installed" with an existing controller = an update, not a first install.
            if (incoming.state === "installed" && navigator.serviceWorker.controller) {
              setWaiting(incoming);
            }
          });
        });

        // Installed PWAs stay open for days; check for a new sw.js when the
        // app comes back to the foreground and once an hour.
        const check = () => {
          registration.update().catch(() => {});
        };
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") check();
        });
        window.setInterval(check, UPDATE_CHECK_INTERVAL_MS);
      })
      .catch(() => {});
  });
}
