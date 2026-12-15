import { describe, it, expect } from "vitest";
import { isKioskOpen } from "../kioskWindow.js";

// 02:00 UTC is 08:00 in Bangladesh.
const at = new Date("2026-01-01T02:00:00Z");

describe("isKioskOpen", () => {
  it("handles empty, normal and overnight windows", () => {
    expect(isKioskOpen("", "", at)).toBe(true);
    expect(isKioskOpen("07:00", "09:00", at)).toBe(true);
    expect(isKioskOpen("09:00", "10:00", at)).toBe(false);
    expect(isKioskOpen("20:00", "09:00", at)).toBe(true);
  });
});
