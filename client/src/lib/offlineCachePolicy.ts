/**
 * Rules for how much of the "last GET responses" cache (offlineCache.ts) a phone
 * keeps. Pure functions — no IndexedDB here — so they are unit-tested in
 * tests/offline/ (docs/OFFLINE_FIRST_TESTING.md).
 *
 * Why it exists: every distinct GET path (a date, a class filter, a page) is
 * cached separately and, before this, never removed — a phone used for a year
 * would collect thousands of entries. Cheap to cap, expensive to forget.
 */

import { isEssential } from "./offlineFallback.ts";

export interface CacheMeta {
  path: string;
  /** ISO timestamp the response was stored */
  cachedAt: string;
}

export const GET_CACHE_LIMITS = {
  /** Keep at most this many cached responses. */
  maxEntries: 500,
  /** Drop anything not refreshed for this long (45 days). */
  maxAgeMs: 45 * 24 * 60 * 60 * 1000,
  /** A single response bigger than this (in JSON characters, ≈ bytes) is not cached at all. */
  maxEntryChars: 6_000_000,
  /** When the phone's storage is at least this full, keep only a smaller cache. */
  pressureRatio: 0.8,
  /** …namely this fraction of maxEntries. */
  pressureKeepRatio: 0.5,
  /** When over the limit, trim down to this fraction of it (so we don't prune on every write). */
  trimKeepRatio: 0.9,
};

export function exceedsEntryLimit(chars: number): boolean {
  return chars > GET_CACHE_LIMITS.maxEntryChars;
}

/** True when the browser says this origin is using ≥ pressureRatio of its quota. */
export function isStoragePressure(usage: number | null, quota: number | null): boolean {
  if (usage == null || quota == null || quota <= 0) return false;
  return usage / quota >= GET_CACHE_LIMITS.pressureRatio;
}

/** Returns the paths to delete: expired first, then the oldest beyond the limit. */
export function pickEvictions(entries: CacheMeta[], opts: { now: number; pressure: boolean }): string[] {
  const { maxEntries, maxAgeMs, pressureKeepRatio, trimKeepRatio } = GET_CACHE_LIMITS;
  const evict: string[] = [];
  const alive: { path: string; time: number }[] = [];

  for (const e of entries) {
    if (isEssential(e.path)) continue; // replaced on refresh, never expired
    const time = Date.parse(e.cachedAt);
    // An unreadable date counts as "very old": it cannot be trusted to be fresh.
    if (!Number.isFinite(time) || opts.now - time > maxAgeMs) evict.push(e.path);
    else alive.push({ path: e.path, time });
  }

  const limit = opts.pressure ? Math.floor(maxEntries * pressureKeepRatio) : maxEntries;
  if (alive.length > limit) {
    alive.sort((a, b) => a.time - b.time);
    const keep = Math.floor(limit * trimKeepRatio);
    for (const old of alive.slice(0, alive.length - keep)) evict.push(old.path);
  }
  return evict;
}
