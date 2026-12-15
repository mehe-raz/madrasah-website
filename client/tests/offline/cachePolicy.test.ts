// চালাতে (client/ ফোল্ডার থেকে): npm run test:offline
import test from "node:test";
import assert from "node:assert/strict";
import { GET_CACHE_LIMITS, exceedsEntryLimit, isStoragePressure, pickEvictions } from "../../src/lib/offlineCachePolicy.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-14T00:00:00Z");
const entry = (path: string, daysAgo: number) => ({ path, cachedAt: new Date(NOW - daysAgo * DAY).toISOString() });
const many = (n: number) => Array.from({ length: n }, (_, i) => entry(`/p${i}`, 1 + i / 1000)); // all fresh, p0 newest

test("nothing is removed while the cache is small and fresh", () => {
  assert.deepEqual(pickEvictions([entry("/a", 1), entry("/b", 30)], { now: NOW, pressure: false }), []);
});

test("entries not refreshed for more than 45 days are removed", () => {
  const out = pickEvictions([entry("/fresh", 44), entry("/old", 46), entry("/older", 200)], { now: NOW, pressure: false });
  assert.deepEqual(out.sort(), ["/old", "/older"]);
});

test("an unreadable date is treated as expired", () => {
  assert.deepEqual(pickEvictions([{ path: "/bad", cachedAt: "not a date" }], { now: NOW, pressure: false }), ["/bad"]);
});

test("above the entry limit the OLDEST go first, down to 90% of the limit", () => {
  const { maxEntries, trimKeepRatio } = GET_CACHE_LIMITS;
  const all = many(maxEntries + 20);
  const out = pickEvictions(all, { now: NOW, pressure: false });
  assert.equal(all.length - out.length, Math.floor(maxEntries * trimKeepRatio));
  assert.ok(out.includes(`/p${maxEntries + 19}`), "the oldest is removed");
  assert.ok(!out.includes("/p0"), "the newest stays");
});

test("exactly at the limit nothing is removed (no pruning on every write)", () => {
  assert.deepEqual(pickEvictions(many(GET_CACHE_LIMITS.maxEntries), { now: NOW, pressure: false }), []);
});

test("when the phone's storage is nearly full the cache shrinks to half", () => {
  const all = many(400);
  assert.deepEqual(pickEvictions(all, { now: NOW, pressure: false }), []);
  const out = pickEvictions(all, { now: NOW, pressure: true });
  assert.equal(all.length - out.length, Math.floor(Math.floor(GET_CACHE_LIMITS.maxEntries * GET_CACHE_LIMITS.pressureKeepRatio) * GET_CACHE_LIMITS.trimKeepRatio));
});

test("expired and over-limit removals never list a path twice", () => {
  const all = [...many(GET_CACHE_LIMITS.maxEntries + 5), entry("/stale", 90)];
  const out = pickEvictions(all, { now: NOW, pressure: false });
  assert.equal(out.length, new Set(out).size);
  assert.ok(out.includes("/stale"));
});

test("very large single responses are refused, normal ones are not", () => {
  assert.equal(exceedsEntryLimit(GET_CACHE_LIMITS.maxEntryChars + 1), true);
  assert.equal(exceedsEntryLimit(2_000_000), false);
});

test("storage pressure: 80% or more of the quota; unknown means no pressure", () => {
  assert.equal(isStoragePressure(79, 100), false);
  assert.equal(isStoragePressure(80, 100), true);
  assert.equal(isStoragePressure(null, 100), false);
  assert.equal(isStoragePressure(50, 0), false);
});
