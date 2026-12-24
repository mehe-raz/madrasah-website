import { it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { gradeOf, ranked, exportText } = require("../machineTests.js");
const { machineTestSchema } = require("../opsSchemas.js");

it("gradeOf: how a machine can send decides", () => {
  expect(gradeOf({ connected: true, internet: "yes" })).toEqual("BEST");
  expect(gradeOf({ connected: true, internet: "no", ip: "yes" })).toEqual("HTTP");
  expect(gradeOf({ connected: true, internet: "no", ip: "no", url: "yes" })).toEqual("HTTP");
  // The K40 of 24 December: the internet was away for a minute, but it did not call the phone either.
  expect(gradeOf({ connected: true, internet: "unknown", ip: "no", url: "no" })).toEqual("DIRECT");
  expect(gradeOf({ connected: true, noServerSetting: true })).toEqual("DIRECT");
  expect(gradeOf({ connected: true })).toEqual("CHECK");
  expect(gradeOf({ connected: true, internet: "unknown" })).toEqual("CHECK");
  expect(gradeOf({})).toEqual("NONE");
});

it("ranked: grade, then what it does, then the price", () => {
  const best = { connected: true, internet: "yes" };
  const rows = [
    { id: 1, price: 100, facts: { connected: true, ip: "no" } },
    { id: 2, price: 9000, facts: best },
    { id: 3, price: 7000, facts: best },
    { id: 4, price: null, facts: best },
    { id: 5, price: 12000, facts: { ...best, door: "yes" } },
  ];
  expect(ranked(rows).map((r) => r.id)).toEqual([5, 3, 2, 4, 1]);
});

it("exportText never tells a whole serial number", () => {
  const text = exportText([{ serial: "ABC1234567890", model: "K40", grade: "DIRECT", shop: "", price: 5000, note: "", createdAt: 0, facts: { settings: { a: "ABC1234567890" } }, report: "serial ABC1234567890, model K40" }]);
  expect(!text.includes("ABC1234567890")).toBe(true);
  expect(text.includes("ABC…7890") && text.includes("price: 5000")).toBe(true);
});

it("the app's message: unknown answers are refused, a missing price is fine", () => {
  const good = { token: "t", testId: "11111111-aaaa", facts: { connected: true, internet: "no" } };
  expect(machineTestSchema.safeParse(good).success).toBe(true);
  expect(!machineTestSchema.safeParse({ ...good, facts: { internet: "maybe" } }).success).toBe(true);
  expect(!machineTestSchema.safeParse({ ...good, serial: "a b" }).success).toBe(true);
});
