import { describe, it, expect } from "vitest";
import { suggestNextMap, planPromotion, cleanYear, STAY, GRADUATE } from "../promotionPlan.js";

const leaf = (parent, en) => ({ en, bn: en, bnPath: `${parent} / ${en}`, path: [{ en: parent }, { en }] });
const leaves = [leaf("gen", "c1"), leaf("gen", "c2"), leaf("gen", "c3"), leaf("hifz", "ka"), leaf("hifz", "kha")];
const targets = new Set(leaves.map((l) => l.en));
const stu = (id, cls, year = "2026", status = "Active") => ({ id, class: cls, status, academicYear: year });

describe("suggestNextMap", () => {
  it("suggests the next leaf under the same parent, none for the last", () => {
    const m = suggestNextMap(leaves);
    expect(m.c1.next).toBe("c2");
    expect(m.c2.next).toBe("c3");
    expect(m.c3.next).toBeNull();
    expect(m.ka.next).toBe("kha");
    expect(m.kha.next).toBeNull();
  });
});

describe("planPromotion", () => {
  const plan = (over) =>
    planPromotion({ students: [], mappings: {}, validTargets: targets, academicYear: "2027", ...over });

  it("moves each student by their OWN class, so a chain never double-promotes", () => {
    const { changes, counts } = plan({
      students: [stu(1, "c1"), stu(2, "c2")],
      mappings: { c1: "c2", c2: "c3" },
    });
    expect(changes.map((c) => c.toClass)).toEqual(["c2", "c3"]);
    expect(counts).toEqual({ promoted: 2, graduated: 0, stayed: 0 });
  });

  it("holds back chosen students but still gives them the new year", () => {
    const { changes, counts } = plan({
      students: [stu(1, "c1"), stu(2, "c1")],
      mappings: { c1: "c2" },
      holdBackIds: [2],
    });
    expect(changes[1]).toMatchObject({ toClass: "c1", toYear: "2027", toStatus: "Active" });
    expect(counts).toEqual({ promoted: 1, graduated: 0, stayed: 1 });
  });

  it("graduating makes the student Inactive and keeps class and last year", () => {
    const { changes, counts } = plan({ students: [stu(1, "c3", "2026")], mappings: { c3: GRADUATE } });
    expect(changes[0]).toMatchObject({ toClass: "c3", toStatus: "Inactive", toYear: "2026" });
    expect(counts.graduated).toBe(1);
  });

  it("stay and unmapped classes keep the class", () => {
    const { changes, counts } = plan({
      students: [stu(1, "ka"), stu(2, "legacy-class")],
      mappings: { ka: STAY },
    });
    expect(changes.map((c) => c.toClass)).toEqual(["ka", "legacy-class"]);
    expect(counts.stayed).toBe(2);
  });

  it("rejects a target that is not a known class", () => {
    expect(() => plan({ students: [stu(1, "c1")], mappings: { c1: "nope" } })).toThrow(/nope/);
  });
});

describe("cleanYear", () => {
  it("trims, and rejects empty or too long values", () => {
    expect(cleanYear(" 2027 ")).toBe("2027");
    expect(() => cleanYear("  ")).toThrow();
    expect(() => cleanYear("x".repeat(21))).toThrow();
  });
});
