/**
 * Remembers when the saved data shown while offline was downloaded.
 * api.ts calls noteStaleRead() each time a GET is answered from the saved copy
 * (offlineCache.ts) instead of the server; OfflineStatusBar shows the oldest
 * of them. It starts over when the connection returns.
 */
import { oldestOf } from "./syncPolicy";

const seen = new Map<string, string>();
const listeners = new Set<() => void>();
let snapshot: string | null = null;

function emit() {
  snapshot = oldestOf([...seen.values()]);
  listeners.forEach((l) => l());
}

export function noteStaleRead(path: string, cachedAt: string): void {
  if (seen.get(path) === cachedAt) return;
  seen.set(path, cachedAt);
  emit();
}

/** The server answered this one again: what is on screen is no longer old. */
export function noteFreshRead(path: string): void {
  if (seen.delete(path)) emit();
}

export function resetStaleReads(): void {
  if (seen.size === 0) return;
  seen.clear();
  emit();
}

export function subscribeStale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getStaleSince(): string | null {
  return snapshot;
}

if (typeof window !== "undefined") window.addEventListener("online", resetStaleReads);
