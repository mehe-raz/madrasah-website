import { describe, it, expect } from "vitest";
import { selectBackupsToKeep, monthKey } from "../backupRetention";

// n files, one per day, newest first ids "d0" (today) ... "d{n-1}".
function dailyFiles(n, today = "2026-12-12T08:00:00Z") {
  const base = Date.parse(today);
  return Array.from({ length: n }, (_, i) => ({
    id: `d${i}`,
    createdTime: new Date(base - i * 86400000).toISOString(),
  }));
}

describe("selectBackupsToKeep", () => {
  it("keeps only the newest N when monthly is 0 (old behavior)", () => {
    const { keep, remove } = selectBackupsToKeep(dailyFiles(30), 14, 0);
    expect(keep).toHaveLength(14);
    expect(remove).toHaveLength(16);
    expect(keep[0].id).toBe("d0");
  });

  it("keeps the newest file of each older month in addition to the recent ones", () => {
    const files = dailyFiles(120); // ~4 months of dailies
    const { keep } = selectBackupsToKeep(files, 14, 12);
    const ids = new Set(keep.map((f) => f.id));
    for (let i = 0; i < 14; i++) expect(ids.has(`d${i}`)).toBe(true);
    // one per distinct month beyond the recent window
    const months = new Set(keep.map((f) => monthKey(f.createdTime)));
    expect(months.size).toBeGreaterThanOrEqual(4);
    // fewer than all 120 are kept
    expect(keep.length).toBeLessThan(40);
  });

  it("caps monthly copies at the requested number of months", () => {
    const files = Array.from({ length: 24 }, (_, i) => ({
      id: `m${i}`,
      createdTime: new Date(Date.UTC(2025, 0, 15) + i * 31 * 86400000).toISOString(),
    }));
    const { keep } = selectBackupsToKeep(files, 1, 3);
    expect(keep.length).toBeLessThanOrEqual(4); // 1 newest + up to 3 months
    expect(keep.length).toBeGreaterThanOrEqual(3);
  });

  it("never removes everything and tolerates empty input", () => {
    expect(selectBackupsToKeep([], 14, 12)).toEqual({ keep: [], remove: [] });
    const { keep } = selectBackupsToKeep(dailyFiles(3), 0, 0);
    expect(keep.length).toBeGreaterThanOrEqual(1);
  });

  it("uses Bangladesh time for month boundaries", () => {
    // 2026-11-30T19:00Z is already 1 Dec in Dhaka
    expect(monthKey("2026-11-30T19:00:00Z")).toBe("2026-12");
    expect(monthKey("2026-11-30T17:00:00Z")).toBe("2026-11");
  });
});
