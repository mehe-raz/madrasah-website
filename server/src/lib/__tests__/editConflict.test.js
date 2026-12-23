import { describe, it, expect } from "vitest";
import { findEditConflicts, findDeleteConflicts, conflictMessage, splitBase } from "../editConflict.js";

describe("findEditConflicts", () => {
  const current = { name: "Karim", phone: "0171", fee: 500 };

  it("applies when the field is still what the phone saw", () => {
    expect(findEditConflicts(current, { phone: "0188" }, { phone: "0171" })).toEqual([]);
  });

  it("refuses when someone else changed the same field", () => {
    const out = findEditConflicts({ ...current, phone: "0199" }, { phone: "0188" }, { phone: "0171" });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ field: "phone", current: "0199", yours: "0188", base: "0171" });
  });

  it("ignores a field the other person changed but this edit did not send", () => {
    expect(findEditConflicts({ ...current, name: "Rahim" }, { phone: "0188" }, { phone: "0171" })).toEqual([]);
  });

  it("accepts a resend whose result is already in place", () => {
    expect(findEditConflicts({ ...current, phone: "0188" }, { phone: "0188" }, { phone: "0171" })).toEqual([]);
  });

  it("compares numbers and text the same way", () => {
    expect(findEditConflicts(current, { fee: "600" }, { fee: "500" })).toEqual([]);
    expect(findEditConflicts({ ...current, fee: 550 }, { fee: 600 }, { fee: 500 })).toHaveLength(1);
  });

  it("treats null and empty as the same value", () => {
    expect(findEditConflicts({ cardUid: null }, { cardUid: "A1" }, { cardUid: "" })).toEqual([]);
  });

  it("without a base there is nothing to check (online save)", () => {
    expect(findEditConflicts({ phone: "0199" }, { phone: "0188" }, null)).toEqual([]);
  });

  it("does not compare photos or documents", () => {
    expect(findEditConflicts({ documents: { a: 1 } }, { documents: { a: 2 } }, { documents: { a: 0 } })).toEqual([]);
  });

  it("lists every conflicting field in the message", () => {
    expect(conflictMessage([{ field: "name" }, { field: "phone" }])).toContain("name, phone");
  });
});

describe("splitBase", () => {
  it("removes _base from the body", () => {
    expect(splitBase({ phone: "1", _base: { phone: "0" } })).toEqual({ base: { phone: "0" }, rest: { phone: "1" } });
    expect(splitBase({ phone: "1" })).toEqual({ base: null, rest: { phone: "1" } });
  });
});

it("a delete is refused only when the entry is no longer what the person saw", () => {
  const row = { category: "Zakat", amount: 700, date: "2026-11-05", note: "changed" };
  const fields = ["category", "amount", "date"];
  expect(findDeleteConflicts(row, { category: "Zakat", amount: 700, date: "2026-11-05" }, fields)).toEqual([]);
  expect(findDeleteConflicts(row, { amount: 500, note: "old" }, fields).map((c) => [c.name, c.current, c.yours])).toEqual([["পরিমাণ", 700, 500]]);
  expect(findDeleteConflicts(row, null, fields)).toEqual([]);
});
