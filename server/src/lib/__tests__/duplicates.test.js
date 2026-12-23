import { describe, it, expect } from "vitest";
import { looksLikeSameStudent, sameName } from "../similarStudent.js";
import { splitByBase } from "../attendanceConflict.js";
import { findEditConflicts, conflictMessage } from "../editConflict.js";

describe("looksLikeSameStudent", () => {
  const rahim = { name: "মোঃ আব্দুর রহিম", fatherName: "মোঃ করিম উদ্দিন", guardianMobile: "01712-345678" };

  it("ignores titles, spelling pairs and spacing", () => {
    expect(looksLikeSameStudent(rahim, { name: "আব্দুর  রহীম", fatherName: "করিম উদ্দীন" })).toBe(true);
  });
  it("accepts a shared family mobile when the father's name is missing", () => {
    expect(looksLikeSameStudent(rahim, { name: "আব্দুর রহিম", fatherMobile: "+8801712345678" })).toBe(true);
  });
  it("does not stop a brother: same father and mobile, other name", () => {
    expect(looksLikeSameStudent(rahim, { ...rahim, name: "মোঃ আব্দুর করিম" })).toBe(false);
  });
  it("does not stop a namesake from another family", () => {
    expect(looksLikeSameStudent(rahim, { name: rahim.name, fatherName: "সালাম মিয়া", guardianMobile: "01899999999" })).toBe(false);
  });
  it("never matches on empty names or mobiles", () => {
    expect(sameName("", "")).toBe(false);
    expect(sameName("মোঃ", "মোহাম্মদ")).toBe(false);
    expect(looksLikeSameStudent({ name: "রহিম", phone: "" }, { name: "রহিম", phone: "" })).toBe(false);
  });
});

describe("splitByBase", () => {
  const P = "উপস্থিত", A = "অনুপস্থিত";
  const now = (status, extra) => new Map([[1, { name: "রহিম", status, ...extra }]]);
  const run = (record, current) => splitByBase([{ studentId: 1, ...record }], "studentId", current);

  it("saves when nobody touched the row, or both gave the same mark", () => {
    expect(run({ status: P, base: "" }, now(null)).conflicts).toEqual([]);
    expect(run({ status: P, base: "" }, now(P)).conflicts).toEqual([]);
  });
  it("keeps a different mark out and reports both", () => {
    const { save, conflicts } = run({ status: P, base: "" }, now(A));
    expect(save).toEqual([]);
    expect(conflicts).toEqual([{ id: 1, name: "রহিম", current: A, yours: P }]);
  });
  it("lets a person correct an automatic absence, but not a real punch", () => {
    expect(run({ status: P, base: "" }, now(A, { enrolled: true })).save).toHaveLength(1);
    expect(run({ status: A, base: "" }, now(P, { enrolled: true, entryTime: "x" })).conflicts).toHaveLength(1);
  });
  it("saves as before without a base", () => {
    expect(run({ status: P }, now(A)).save).toHaveLength(1);
  });
});

describe("edit conflict wording", () => {
  it("names the field in Bangla", () => {
    const list = findEditConflicts({ guardianMobile: "2" }, { guardianMobile: "3" }, { guardianMobile: "1" });
    expect(list[0].name).toBe("অভিভাবকের মোবাইল");
    expect(conflictMessage(list)).toContain("অভিভাবকের মোবাইল");
  });
});
