import { describe, it, expect } from "vitest";
import { verifySecret, shouldRun } from "../cronTick.js";

describe("verifySecret", () => {
  it("refuses everything when no secret is configured", () => {
    expect(verifySecret("x", {})).toBe(false);
    expect(verifySecret("", {})).toBe(false);
  });
  it("accepts only the exact secret; CRON_TICK_SECRET wins over BACKUP_CRON_SECRET", () => {
    const env = { BACKUP_CRON_SECRET: "backup-secret" };
    expect(verifySecret("backup-secret", env)).toBe(true);
    expect(verifySecret("backup-secreT", env)).toBe(false);
    expect(verifySecret("short", env)).toBe(false);
    const both = { ...env, CRON_TICK_SECRET: "tick-secret" };
    expect(verifySecret("tick-secret", both)).toBe(true);
    expect(verifySecret("backup-secret", both)).toBe(false);
  });
});

describe("shouldRun", () => {
  const at = (iso) => new Date(iso);
  it("runs the frequent jobs on every tick", () => {
    for (const j of ["autoAbsent", "guardianReminders", "gate"]) {
      expect(shouldRun(j, at("2026-01-01T03:47:00Z"))).toBe(true);
    }
  });
  it("runs hourly jobs only in the first 15 minutes of the hour", () => {
    expect(shouldRun("monthlyFee", at("2026-01-01T03:05:00Z"))).toBe(true);
    expect(shouldRun("billingExpiry", at("2026-01-01T03:14:00Z"))).toBe(true);
    expect(shouldRun("monthlyFee", at("2026-01-01T03:15:00Z"))).toBe(false);
  });
  it("runs the recycle-bin purge only every 6th hour", () => {
    expect(shouldRun("recycleBin", at("2026-01-01T06:02:00Z"))).toBe(true);
    expect(shouldRun("recycleBin", at("2026-01-01T07:02:00Z"))).toBe(false);
    expect(shouldRun("recycleBin", at("2026-01-01T06:30:00Z"))).toBe(false);
  });
  it("force runs everything", () => {
    expect(shouldRun("recycleBin", at("2026-01-01T07:40:00Z"), true)).toBe(true);
  });
});
