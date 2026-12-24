import { useEffect } from "react";
import { desktopAlarms, syncDesktopAlarms } from "../lib/alarmSounds";

const EVERY_MS = 3 * 60 * 60 * 1000; // not oftener: each time wakes the database
const AT_LEAST_MS = 15 * 60 * 1000;

/** Windows program: alarms changed on another device reach this computer too. */
export function useDesktopAlarms(allowed: boolean) {
  useEffect(() => {
    if (!allowed || !desktopAlarms()) return;
    let last = 0;
    const sync = () => {
      if (Date.now() - last < AT_LEAST_MS) return;
      last = Date.now();
      syncDesktopAlarms().catch((e) => console.warn("Alarms not copied to this computer:", e));
    };
    sync();
    const timer = window.setInterval(sync, EVERY_MS);
    window.addEventListener("focus", sync);
    window.addEventListener("online", sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", sync);
      window.removeEventListener("online", sync);
    };
  }, [allowed]);
}
