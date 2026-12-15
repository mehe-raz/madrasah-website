import { describe, it, expect } from "vitest";
import { bdDate, bdTime, bdDayRange, punchTimeFromDevice } from "../bdTime.js";
import { selectAbsentees } from "../autoAbsent.js";

describe("bdTime", () => {
  it("uses Bangladesh date and clock, not UTC", () => {
    expect(bdDate("2026-12-10T20:00:00.000Z")).toBe("2026-12-11");
    expect(bdTime("2026-12-11T02:00:00.000Z")).toBe("08:00");
    expect(bdDayRange("2026-12-11").start).toBe("2026-12-10T18:00:00.000Z");
  });
});

describe("selectAbsentees", () => {
  const row = (id, punched) => ({ id, punched, shiftId: 1, startTime: "08:00", graceMinutes: 10 });
  const rows = [row(1, true), row(2, false)];

  it("waits for the cutoff", () => {
    expect(selectAbsentees(rows, 9 * 60, 60)).toEqual([]);
    expect(selectAbsentees(rows, 9 * 60 + 10, 60)).toEqual([2]);
  });

  it("marks nobody when no one punched (holiday / dead machine)", () => {
    expect(selectAbsentees([row(1, false), row(2, false)], 12 * 60, 60)).toEqual([]);
  });
});

describe("punchTimeFromDevice", () => {
  const now = Date.parse("2026-12-11T05:00:00.000Z");

  it("keeps the device's Bangladesh time for late punches", () => {
    expect(punchTimeFromDevice("2026-12-11 08:00:00", now)).toBe("2026-12-11T02:00:00.000Z");
  });

  it("falls back to server time for a wrong device clock", () => {
    expect(punchTimeFromDevice("2000-01-01 00:00:00", now)).toBe(new Date(now).toISOString());
    expect(punchTimeFromDevice("2026-12-12 08:00:00", now)).toBe(new Date(now).toISOString());
  });
});
