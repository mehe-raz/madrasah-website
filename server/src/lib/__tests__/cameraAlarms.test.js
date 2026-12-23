import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const imou = require("../imouCloud.js");
const { dueKey, ring, stop } = require("../cameraAlarms.js");
const { mustRun } = require("../idle.js");
const { cameraAlarmSchema } = require("../cameraSchemas.js");

// 2026-12-24 is a Thursday (4). 02:00 UTC = 08:00 in Bangladesh.
const eight = Date.parse("2026-12-24T02:00:00Z");
const alarm = { active: true, atTime: "08:00", days: "", pauseFrom: "", pauseTo: "", lastRunKey: "" };

describe("camera alarm time", () => {
  it("is due at its minute in Bangladesh, and a little late after a restart", () => {
    expect(dueKey(alarm, eight - 1000)).toBe(null);
    expect(dueKey(alarm, eight)).toBe("2026-12-24 08:00");
    expect(dueKey(alarm, eight + 119_000)).toBe("2026-12-24 08:00");
    expect(dueKey(alarm, eight + 120_000)).toBe(null);
  });
  it("rings once", () => {
    expect(dueKey({ ...alarm, lastRunKey: "2026-12-24 08:00" }, eight + 5000)).toBe(null);
    expect(dueKey({ ...alarm, lastRunKey: "2026-12-23 08:00" }, eight)).toBe("2026-12-24 08:00");
  });
  it("keeps to its weekdays, its pause and its switch", () => {
    expect(dueKey({ ...alarm, days: "0,4" }, eight)).toBeTruthy();
    expect(dueKey({ ...alarm, days: "0,1,2,3,5,6" }, eight)).toBe(null);
    expect(dueKey({ ...alarm, pauseFrom: "2026-12-20", pauseTo: "2026-12-24" }, eight)).toBe(null);
    expect(dueKey({ ...alarm, pauseFrom: "2026-12-24" }, eight)).toBe(null);
    expect(dueKey({ ...alarm, pauseFrom: "2026-12-20", pauseTo: "2026-12-23" }, eight)).toBeTruthy();
    expect(dueKey({ ...alarm, active: false }, eight)).toBe(null);
  });
  it("uses the Bangladesh weekday just after midnight", () => {
    // Wednesday evening in UTC is already Thursday 00:30 here.
    expect(dueKey({ ...alarm, atTime: "00:30", days: "4" }, Date.parse("2026-12-23T18:30:00Z"))).toBe("2026-12-24 00:30");
  });
  it("checks what the form sends", () => {
    const body = { cameraId: 2, atTime: "08:00", days: [5, 0, 5], seconds: 10 };
    expect(cameraAlarmSchema.parse(body)).toMatchObject({ days: "0,5", active: true, skipHolidays: false, pauseFrom: "" });
    for (const bad of [{ atTime: "24:00" }, { days: [7] }, { seconds: 301 }, { pauseTo: "2026-12-24" }, { pauseFrom: "2026-12-24", pauseTo: "2026-12-01" }]) {
      expect(cameraAlarmSchema.safeParse({ ...body, ...bad }).success).toBe(false);
    }
  });
});

describe("siren", () => {
  const account = { appId: "a", appSecret: "s", region: "fk" };
  let sent;
  let answer;
  beforeEach(() => {
    vi.useFakeTimers();
    imou._tokens.clear();
    sent = [];
    answer = () => "0";
    vi.stubGlobal("fetch", async (url, init) => {
      const { params } = JSON.parse(init.body);
      if (url.endsWith("/accessToken")) return { json: async () => ({ result: { code: "0", data: { accessToken: "At", expireTime: 259000 } } }) };
      const what = params.serviceId.replace("detection.siren.", "");
      sent.push(what);
      return { json: async () => ({ result: { code: answer(what), data: {} } }) };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("stops by itself after its seconds, trying again if that fails", async () => {
    let refuse = 1;
    answer = (what) => (what === "stop" && refuse-- > 0 ? "DV1009" : "0");
    await ring(account, "SN", "0", 10);
    expect(sent).toEqual(["duration", "start"]);
    await vi.advanceTimersByTimeAsync(9900);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(sent).toEqual(["duration", "start", "stop", "stop"]);
  });
  it("is not cut short by an earlier ringing, and stops when told to", async () => {
    await ring(account, "SN", "0", 10);
    await vi.advanceTimersByTimeAsync(5000);
    await ring(account, "SN", "0", 60);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).not.toContain("stop");
    await stop(account, "SN", "0");
    expect(sent.filter((s) => s === "stop")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent.filter((s) => s === "stop")).toHaveLength(1);
  });
  it("says when the camera has no siren, but not when it only has no limit of its own", async () => {
    answer = (what) => (what === "duration" ? "DV2003" : "0");
    await ring(account, "SN", "0", 10);
    answer = () => "DV2003";
    await expect(ring(account, "SN", "0", 10)).rejects.toThrow("সাইরেন বাজানো যায় না");
  });
});

describe("jobs while nobody uses the site", () => {
  const min = 60_000;
  it("run as usual while it is used, and every 6 hours when quiet", () => {
    expect(mustRun(100 * min, 90 * min, 99 * min)).toBe(true);
    expect(mustRun(100 * min, 80 * min, 70 * min)).toBe(false);
    expect(mustRun(500 * min, 80 * min, 100 * min)).toBe(true);
  });
});
