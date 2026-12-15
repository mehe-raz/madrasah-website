import { api } from "./api";

// One pairing per device and link, even if the effect runs twice.
const pending = new Map<string, Promise<string>>();

/** The tablet's saved token, or a new one claimed with the key in the link. */
export function getKioskToken(deviceId: string): Promise<string> {
  const storageKey = `kiosk-token:${deviceId}`;
  const linkKey = new URLSearchParams(window.location.hash.slice(1)).get("key");
  if (!linkKey) {
    let saved = "";
    try {
      saved = localStorage.getItem(storageKey) || "";
    } catch {
      // Storage blocked: the tablet needs a new link after a reload.
    }
    return Promise.resolve(saved);
  }
  const id = `${deviceId}:${linkKey}`;
  let request = pending.get(id);
  if (!request) {
    request = api.device.pairKiosk(deviceId, linkKey).then(({ token }) => {
      try {
        localStorage.setItem(storageKey, token);
        // Drop the used key so it cannot be read off the address bar.
        window.history.replaceState(null, "", window.location.pathname);
      } catch {
        // Storage blocked: keep working from memory until reload.
      }
      return token;
    });
    pending.set(id, request);
    // A network failure may be retried; a used link keeps failing.
    request.catch(() => pending.delete(id));
  }
  return request;
}
