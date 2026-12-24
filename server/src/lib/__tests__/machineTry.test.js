import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { noteRefused, noteAccepted, noteCall, lastCall, nearby, _refused } = require("../deviceContacts.js");
const { signMachinePass, isMachinePass } = require("../machinePass.js");
const { signStreamToken } = require("../cameraStreamAuth.js");
const { isRecordedTime } = require("../bdTime.js");
const tenantContext = require("../../tenantContext.js");

describe("machines that knocked", () => {
  beforeEach(() => _refused.clear());

  it("are shown only on their own internet, for a while, until let in", () => {
    noteRefused("BRX7201234567", "1.1.1.1", "UNKNOWN", 1000);
    noteRefused("OTHER123", "2.2.2.2", "KEY", 1000);
    noteRefused("<b>x</b>", "1.1.1.1", "UNKNOWN", 1000);
    expect(nearby("1.1.1.1", 2000)).toEqual([{ serial: "BRX7201234567", why: "UNKNOWN", at: new Date(1000).toISOString() }]);
    expect(nearby("1.1.1.1", 1000 + 16 * 60_000)).toEqual([]);
    noteAccepted("BRX7201234567");
    expect(nearby("1.1.1.1", 2000)).toEqual([]);
  });
  it("tell when they last called by themselves", () => {
    expect(lastCall("BRX7201234567")).toBe(null);
    noteCall("BRX7201234567", 1000);
    noteCall("<b>", 1000);
    expect(lastCall("BRX7201234567", 4000)).toBe(3000);
    expect(lastCall("<b>")).toBe(null);
  });
  it("cannot fill the memory", () => {
    for (let i = 0; i < 500; i++) noteRefused(`SN${1000 + i}`, "1.1.1.1", "UNKNOWN");
    expect(_refused.size).toBe(200);
    expect(nearby("1.1.1.1")[0].serial).toBe("SN1499");
  });
});

describe("the app's pass", () => {
  it("is only good for the machine screen and its own institution", () => {
    const pass = tenantContext.run({ institution: { code: "one" } }, signMachinePass);
    expect(tenantContext.run({ institution: { code: "one" } }, () => isMachinePass(pass))).toBe(true);
    expect(tenantContext.run({ institution: { code: "two" } }, () => isMachinePass(pass))).toBe(false);
    expect(isMachinePass(signStreamToken(1))).toBe(false);
    expect(isMachinePass(undefined)).toBe(false);
  });
});

it("a time from a machine's file is used only when it can be right", () => {
  const now = Date.parse("2026-12-24T12:00:00+06:00");
  expect(isRecordedTime("2026-12-24 11:00:00", now)).toBe(true);
  for (const bad of ["2026-12-24 13:00:00", "2026-09-01 11:00:00", "2000-01-01 00:00:00", "", "24/12/2026"]) expect(isRecordedTime(bad, now)).toBe(false);
});
