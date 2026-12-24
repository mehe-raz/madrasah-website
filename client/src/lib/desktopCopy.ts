/**
 * Windows app only (desktop/): a second, encrypted copy of the unsent entries
 * outside the browser storage. In a browser or on a phone window.madrasahDesktop
 * does not exist and nothing here does anything.
 */
import type { OutboxEntry } from "./offlineDb";
import type { DesktopAlarms } from "./alarmSounds";
import type { DesktopCamera } from "./localCamera";
import type { PeopleBridge } from "./peopleRecognition";

interface DesktopBridge {
  saveUnsent: (json: string) => Promise<boolean>;
  readUnsent: () => Promise<string | null>;
  camera?: DesktopCamera;
  people?: PeopleBridge;
  alarms?: DesktopAlarms;
}

declare global {
  interface Window {
    madrasahDesktop?: DesktopBridge;
  }
}

export const isDesktopApp = () => typeof window !== "undefined" && !!window.madrasahDesktop;

/** Lives in the same storage as the outbox: gone = that storage was wiped. */
const KNOWN_KEY = "madrasah-outbox-known";

let timer: number | undefined;

/** Call after every outbox change; the last state is written once things are quiet. */
export function copyUnsentSoon(readAll: () => Promise<OutboxEntry[]>): void {
  const desktop = window.madrasahDesktop;
  if (!desktop) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    readAll()
      .then((all) => desktop.saveUnsent(JSON.stringify(all)))
      .catch((e) => console.warn("Copy of unsent entries failed:", e));
  }, 300);
}

/**
 * Entries to put back, only when the storage itself is new (never after a
 * normal "discard"). Sending one that had already arrived is harmless: the
 * server recognises its request id.
 */
export async function unsentToRestore(): Promise<OutboxEntry[]> {
  const desktop = window.madrasahDesktop;
  if (!desktop || localStorage.getItem(KNOWN_KEY)) return [];
  const json = await desktop.readUnsent();
  return json ? (JSON.parse(json) as OutboxEntry[]) : [];
}

export function markStorageKnown(): void {
  if (window.madrasahDesktop) localStorage.setItem(KNOWN_KEY, "1");
}
