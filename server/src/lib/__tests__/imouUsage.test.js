import { describe, expect, it } from "vitest";
import { monthOf, nextReset } from "../imouUsage";

describe("Imou's free month", () => {
  it("changes at midnight in Bangladesh", () => {
    expect(monthOf(new Date("2026-12-31T17:59:00Z"))).toBe("2026-12");
    expect(monthOf(new Date("2026-12-31T18:01:00Z"))).toBe("2027-01");
  });

  it("begins again on the 1st", () => {
    expect(nextReset("2026-12")).toBe("2027-01-01");
    expect(nextReset("2027-01")).toBe("2027-02-01");
    expect(nextReset("2027-09")).toBe("2027-10-01");
  });
});
