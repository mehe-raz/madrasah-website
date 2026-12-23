import { describe, it, expect } from "vitest";
import {
  GROUP,
  TIMEZONE,
  TYPES,
  isValidPin,
  userGroupCommand,
  groupTimezoneCommand,
  toDeviceCommand,
  formatCommandLine,
  parseDeviceCmdResults,
} from "../zktecoCommands.js";

// docs/GATE_ACCESS_PLAN.md, ভাগ ৪ — these tests pin down OUR translation
// layer's behaviour (shape, escaping, rejection of bad input). They do NOT
// prove the machine accepts the commands: that is checked in ভাগ ৭ on a real
// F22/F18, and the expected strings here must then be corrected to match.

describe("door unlock", () => {
  it("becomes one fixed command, whatever the payload", () => {
    expect(toDeviceCommand({ type: TYPES.DOOR_UNLOCK, payload: '{"x":"\\tDATA"}' })).toEqual({ ok: true, command: "AC_UNLOCK" });
  });
});

describe("isValidPin", () => {
  it("accepts short alphanumeric PINs only", () => {
    expect(isValidPin("1")).toBe(true);
    expect(isValidPin("A12345")).toBe(true);
    expect(isValidPin("")).toBe(false);
    expect(isValidPin("12 34")).toBe(false);
    expect(isValidPin("12\t34")).toBe(false);
    expect(isValidPin("1".repeat(25))).toBe(false);
    expect(isValidPin(12)).toBe(false);
  });
});

describe("userGroupCommand", () => {
  it("builds a USERINFO line with the group", () => {
    expect(userGroupCommand({ pin: "7", groupNo: GROUP.ALWAYS, name: "Rahim" })).toEqual({
      ok: true,
      command: "DATA UPDATE USERINFO PIN=7\tName=Rahim\tPri=0\tGrp=1",
    });
  });

  it("includes a valid card number, drops an invalid one", () => {
    expect(userGroupCommand({ pin: "7", groupNo: 2, card: "12345678" }).command).toBe("DATA UPDATE USERINFO PIN=7\tPri=0\tCard=12345678\tGrp=2");
    expect(userGroupCommand({ pin: "7", groupNo: 2, card: "12 34" }).command).toBe("DATA UPDATE USERINFO PIN=7\tPri=0\tGrp=2");
  });

  it("strips tabs/newlines from the name so the line structure cannot be broken", () => {
    const res = userGroupCommand({ pin: "7", groupNo: 2, name: "Ali\tPri=9\nGrp=1" });
    expect(res.ok).toBe(true);
    expect(res.command.includes("\n")).toBe(false);
    expect(res.command.split("\t").length).toBe(4); // PIN, Name, Pri, Grp
  });

  it("rejects a bad PIN or group", () => {
    expect(userGroupCommand({ pin: "a b", groupNo: 1 }).ok).toBe(false);
    expect(userGroupCommand({ pin: "7", groupNo: 0 }).ok).toBe(false);
    expect(userGroupCommand({ pin: "7", groupNo: "x" }).ok).toBe(false);
    expect(userGroupCommand({}).ok).toBe(false);
  });
});

describe("groupTimezoneCommand", () => {
  it("builds the (unverified) group time-zone line", () => {
    expect(groupTimezoneCommand({ groupNo: GROUP.STUDENT, timezoneNo: TIMEZONE.STUDENT_WINDOWS })).toEqual({
      ok: true,
      command: "DATA UPDATE GROUP GroupId=2\tTimeZone1=2\tTimeZone2=0\tTimeZone3=0",
    });
  });

  it("rejects out-of-range numbers", () => {
    expect(groupTimezoneCommand({ groupNo: 2, timezoneNo: 0 }).ok).toBe(false);
    expect(groupTimezoneCommand({ groupNo: 2, timezoneNo: 51 }).ok).toBe(false);
    expect(groupTimezoneCommand({ groupNo: 100, timezoneNo: 2 }).ok).toBe(false);
  });
});

describe("toDeviceCommand", () => {
  it("accepts payload as JSON text or an object", () => {
    const text = toDeviceCommand({ type: TYPES.GROUP_TIMEZONE, payload: '{"groupNo":2,"timezoneNo":3}' });
    const obj = toDeviceCommand({ type: TYPES.GROUP_TIMEZONE, payload: { groupNo: 2, timezoneNo: 3 } });
    expect(text.ok).toBe(true);
    expect(text).toEqual(obj);
  });

  it("fails (not silently) on unknown types and broken payloads", () => {
    expect(toDeviceCommand({ type: "reboot", payload: "{}" }).ok).toBe(false);
    expect(toDeviceCommand({ type: TYPES.USER_GROUP, payload: "not json" }).ok).toBe(false);
    expect(toDeviceCommand(null).ok).toBe(false);
  });
});

describe("formatCommandLine", () => {
  it("prefixes C:<id>:", () => {
    expect(formatCommandLine(12, "DATA UPDATE X")).toBe("C:12:DATA UPDATE X");
  });
});

describe("parseDeviceCmdResults", () => {
  it("parses one or many result lines", () => {
    expect(parseDeviceCmdResults("ID=12&Return=0&CMD=DATA\r\nID=13&Return=-1002&CMD=DATA\n")).toEqual([
      { id: 12, returnCode: 0, cmd: "DATA" },
      { id: 13, returnCode: -1002, cmd: "DATA" },
    ]);
  });

  it("treats a missing or unreadable Return as an error, never success", () => {
    expect(parseDeviceCmdResults("ID=5&CMD=DATA")[0].returnCode).toBe(-1);
    expect(parseDeviceCmdResults("ID=5&Return=abc")[0].returnCode).toBe(-1);
  });

  it("skips lines without a valid numeric ID and tolerates garbage", () => {
    expect(parseDeviceCmdResults("Return=0&CMD=DATA\nID=x&Return=0\n\n???")).toEqual([]);
    expect(parseDeviceCmdResults(undefined)).toEqual([]);
  });
});
