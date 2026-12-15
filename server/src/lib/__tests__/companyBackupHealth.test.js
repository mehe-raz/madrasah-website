import { describe, it, expect } from "vitest";
import { evaluateCompanyCopyHealth, summarizeHealth } from "../companyBackupHealth";

const H = 3600 * 1000;
const now = Date.parse("2026-12-12T00:00:00Z");
const ago = (h) => new Date(now - h * H).toISOString();
const inst = (over = {}) => ({ status: "active", created_at: ago(24 * 90), ...over });
const level = (args) => evaluateCompanyCopyHealth({ now, ...args });

describe("evaluateCompanyCopyHealth", () => {
  it("green when the last copy is fresh", () => {
    expect(level({ institution: inst(), state: { lastSuccessAt: ago(5), lastStatus: "uploaded" } }).level).toBe("green");
  });

  it("yellow when overdue (30h+), red when stale (48h+)", () => {
    expect(level({ institution: inst(), state: { lastSuccessAt: ago(35), lastStatus: "uploaded" } }).level).toBe("yellow");
    const r = level({ institution: inst(), state: { lastSuccessAt: ago(72), lastStatus: "uploaded" } });
    expect(r.level).toBe("red");
    expect(r.code).toBe("stale");
  });

  it("red when the last run failed, and shows why", () => {
    const r = level({ institution: inst(), state: { lastSuccessAt: ago(2), lastStatus: "failed", lastError: "bucket not found" } });
    expect(r.level).toBe("red");
    expect(r.message).toContain("bucket not found");
  });

  it("'unchanged' counts as a successful, current copy", () => {
    expect(level({ institution: inst(), state: { lastSuccessAt: ago(3), lastStatus: "unchanged" } }).level).toBe("green");
  });

  it("never backed up: red for an old institution, yellow for a brand-new one", () => {
    expect(level({ institution: inst(), state: null })).toMatchObject({ level: "red", code: "never" });
    expect(level({ institution: inst({ created_at: ago(5) }), state: null })).toMatchObject({ level: "yellow", code: "new" });
  });

  it("cancelled institutions are neutral", () => {
    expect(level({ institution: inst({ status: "cancelled" }), state: null }).level).toBe("none");
  });

  it("suspended institutions are still judged (their data must stay safe)", () => {
    expect(level({ institution: inst({ status: "suspended" }), state: { lastSuccessAt: ago(72), lastStatus: "uploaded" } }).level).toBe("red");
  });

  it("summarizes counts", () => {
    const s = summarizeHealth([{ health: { level: "green" } }, { health: { level: "red" } }, { health: { level: "red" } }, { health: { level: "none" } }]);
    expect(s).toEqual({ green: 1, yellow: 0, red: 2, none: 1 });
  });
});
