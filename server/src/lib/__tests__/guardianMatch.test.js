import { describe, expect, it } from "vitest";
import { matchGuardian } from "../guardianMatch";

const student = { name: "আব্দুল্লাহ", guardianMobile: "01712-345678" };

describe("matchGuardian", () => {
  it("does not open the account on name, roll and class alone", () => {
    expect(matchGuardian(student, { studentName: "আব্দুল্লাহ", guardianMobile: "01899999999" })).toEqual({ matchCount: 3, status: "pending" });
  });
  it("opens it when the saved guardian mobile matches in any format", () => {
    expect(matchGuardian(student, { studentName: "x", guardianMobile: "+880 1712 345678" }).status).toBe("active");
  });
  it("never treats a missing or unusable saved mobile as a match", () => {
    for (const saved of ["", null, "N/A", "123"]) {
      expect(matchGuardian({ ...student, guardianMobile: saved }, { studentName: "x", guardianMobile: saved || "abc" }).status).toBe("pending");
    }
  });
});
