import { describe, it, expect } from "vitest";
import { purgeAfterFrom, isExpired, daysLeft, summarizeTables, RETENTION_DAYS } from "../recycleBin";

describe("recycle bin retention", () => {
  it("keeps items for 30 days by default", () => {
    expect(RETENTION_DAYS).toBe(30);
    const now = new Date("2026-12-12T00:00:00Z");
    expect(purgeAfterFrom(now).toISOString()).toBe("2027-01-11T00:00:00.000Z");
  });

  it("isExpired is true exactly at and after purgeAfter", () => {
    const at = "2027-01-11T00:00:00Z";
    expect(isExpired(at, new Date("2027-01-10T23:59:59Z"))).toBe(false);
    expect(isExpired(at, new Date("2027-01-11T00:00:00Z"))).toBe(true);
    expect(isExpired(at, new Date("2027-02-01T00:00:00Z"))).toBe(true);
  });

  it("daysLeft rounds up and never goes below zero", () => {
    const at = "2027-01-11T00:00:00Z";
    expect(daysLeft(at, new Date("2026-12-12T00:00:00Z"))).toBe(30);
    expect(daysLeft(at, new Date("2027-01-10T12:00:00Z"))).toBe(1);
    expect(daysLeft(at, new Date("2027-03-01T00:00:00Z"))).toBe(0);
  });
});

describe("summarizeTables", () => {
  it("counts child rows only and drops empty tables", () => {
    const tables = {
      students: [{ id: 1 }],
      attendance: [{}, {}, {}],
      results: [],
      hifz_logs: [{}],
    };
    expect(summarizeTables(tables, "students")).toEqual({ attendance: 3, hifz_logs: 1 });
  });

  it("tolerates missing input", () => {
    expect(summarizeTables(undefined, "students")).toEqual({});
  });
});
