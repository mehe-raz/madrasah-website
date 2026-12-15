import { describe, it, expect } from "vitest";
import { connectionState, ONLINE_WITHIN_MS } from "../deviceStatus.js";

// docs/GATE_ACCESS_PLAN.md, ভাগ ৫ — how the device page classifies a machine.
describe("connectionState", () => {
  const now = Date.parse("2026-12-13T05:00:00.000Z");
  const ago = (ms) => new Date(now - ms).toISOString();

  it("never when no contact was recorded or the value is unreadable", () => {
    expect(connectionState(null, now)).toBe("never");
    expect(connectionState(undefined, now)).toBe("never");
    expect(connectionState("garbage", now)).toBe("never");
  });

  it("online within three minutes, stale after", () => {
    expect(connectionState(ago(10 * 1000), now)).toBe("online");
    expect(connectionState(ago(ONLINE_WITHIN_MS), now)).toBe("online");
    expect(connectionState(ago(ONLINE_WITHIN_MS + 1), now)).toBe("stale");
    expect(connectionState(ago(60 * 60 * 1000), now)).toBe("stale");
  });
});
