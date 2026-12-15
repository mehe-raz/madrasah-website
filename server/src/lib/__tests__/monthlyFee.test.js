import { describe, it, expect } from "vitest";
import { isDue } from "../monthlyFee.js";

describe("isDue", () => {
  it("charges only when enabled and the start month has arrived", () => {
    expect(isDue({ enabled: false, startMonth: "2026-01" }, "2026-12")).toBe(false);
    expect(isDue({ enabled: true, startMonth: "2027-01" }, "2026-12")).toBe(false);
    expect(isDue({ enabled: true, startMonth: "2027-01" }, "2027-01")).toBe(true);
    expect(isDue({ enabled: true, startMonth: "" }, "2027-01")).toBe(false);
  });
});
