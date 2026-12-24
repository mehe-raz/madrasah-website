import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const imou = require("../imouCloud.js");
const { dueKey, ring, mix, stop } = require("../cameraAlarms.js");
const { mustRun } = require("../idle.js");
const { cameraAlarmSchema } = require("../cameraSchemas.js");
const sounds = require("../cameraSounds.js");
const { TONES, lengthOf, soundFile, wav } = require("../alarmTones.js");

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
    expect(cameraAlarmSchema.parse({ ...body, collect: "both", collectCameraId: 1 })).toMatchObject({ collect: "both", collectMinutes: 30, collectCameraId: 1 });
    for (const bad of [{ atTime: "24:00" }, { days: [7] }, { seconds: 301 }, { sound: "s0" }, { sound: "../x" }, { playOn: "phone" }, { pauseTo: "2026-12-24" }, { collect: "late" }, { sirenFirst: 61 }, { rounds: 0 }, { collect: "faces", collectCameraId: 1 }, { collect: "study", collectCameraId: 1, collectMinutes: 1 }, { pauseFrom: "2026-12-24", pauseTo: "2026-12-01" }]) {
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

  describe("in turns with our own sound", () => {
    const talk = (fails = 0) => async () => {
      if (fails-- > 0) throw new Error("ব্যস্ত");
      sent.push("sound");
      return { done: new Promise((r) => setTimeout(r, 7000)) };
    };
    const heard = () => sent.filter((s) => s !== "duration");
    const start = (more) => {
      const over = mix(account, "SN", "0", Buffer.alloc(0), { sirenFirst: 5, seconds: 7, rounds: 2, talk: talk(), ...more });
      over.catch(() => {});
      return over;
    };

    it("siren, pause, sound, and again", async () => {
      const over = start();
      await vi.advanceTimersByTimeAsync(7900);
      expect(heard()).toEqual(["start", "stop"]);
      await vi.advanceTimersByTimeAsync(200);
      expect(heard()).toEqual(["start", "stop", "sound"]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(heard()).toEqual(["start", "stop", "sound", "start", "stop", "sound"]);
      expect(await over).toBe("");
    });
    it("ends when told to", async () => {
      const over = start({ rounds: 5 });
      await vi.advanceTimersByTimeAsync(2000);
      await stop(account, "SN", "0");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(heard()).toEqual(["start", "stop"]);
      expect(await over).toBe("");
    });
    it("one of them alone is better than silence", async () => {
      let over = start({ talk: talk(1) });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(await over).toBe(""); // tried again
      over = start({ talk: talk(99) });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(await over).toBe("ব্যস্ত");
      answer = () => "DV2003"; // no siren
      sent = [];
      over = start({ rounds: 1 });
      await vi.advanceTimersByTimeAsync(120_000);
      expect([await over, sent.includes("sound")]).toEqual(["", true]);
      over = start({ rounds: 1, talk: talk(99) });
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(over).rejects.toThrow("ব্যস্ত");
    });
  });
});

describe("another sound than the siren", () => {
  const account = { appId: "a", appSecret: "s", region: "fk" };
  const bell = { key: "bell", link: "https://school.example/bell.wav" };
  let camera; // what the pretend camera holds and was told
  beforeEach(() => {
    vi.useFakeTimers();
    imou._tokens.clear();
    sounds._forget();
    const siren = { name: "Siren", type: "0", index: 1, state: "0", url: "", ringMode: "0", ringSet: 1, relateType: "0" };
    camera = { can: true, takes: true, list: [siren], heard: [], added: 0 };
    vi.stubGlobal("fetch", async (url, init) => {
      const { params } = JSON.parse(init.body);
      const say = (data, code = "0") => ({ json: async () => ({ result: { code, data } }) });
      if (url.endsWith("/accessToken")) return say({ accessToken: "At", expireTime: 259000 });
      if (url.endsWith("device.property.get")) {
        if (!camera.can) return say({}, "DV2003");
        return say({ properties: params.properties[0].endsWith("maxCount") ? { "audio.ring.maxCount": { defaultCnt: 1, customCnt: 2 } } : { "audio.ring.alarmConfig": camera.list } });
      }
      if (url.endsWith("device.property.set")) camera.list = params.properties["audio.ring.alarmConfig"];
      else if (params.serviceId === "audio.ring.add") {
        camera.added++;
        const { index, name, url: from } = params.inputData;
        camera.list = [...camera.list, { ...siren, name, index: index + 5000, url: from, ringMode: "1", ringSet: 0, state: camera.takes ? "0" : "1" }];
      } else if (params.serviceId === "audio.ring.delete") {
        camera.list = camera.list.filter((e) => !e.name.startsWith(`erp-${params.inputData.index}-`));
      } else if (params.serviceId === "detection.siren.start") camera.heard.push(camera.list.find((e) => e.ringSet === 1)?.name);
      return say({});
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const ringNow = async (own, seconds = 5) => {
    const rung = ring(account, "SN", "0", seconds, own);
    await vi.advanceTimersByTimeAsync(20_000);
    return rung;
  };

  it("sends it once, rings it, and goes back to the siren", async () => {
    expect(await ringNow(bell)).toBe("");
    expect(await ringNow(bell)).toBe("");
    expect(await ringNow(null)).toBe("");
    expect(camera.heard).toEqual(["erp-200-bell", "erp-200-bell", "Siren"]);
    expect(camera.added).toBe(1);
  });
  it("makes room when the camera is full", async () => {
    for (const key of ["bell", "chime", "s4"]) await ringNow({ ...bell, key });
    expect(camera.list).toHaveLength(3);
    expect(camera.heard).toEqual(["erp-200-bell", "erp-201-chime", "erp-202-s4"]);
  });
  it("rings the siren and says why when the camera cannot, or does not take it", async () => {
    camera.takes = false;
    expect(await ringNow(bell)).toContain("নিতে পারেনি");
    sounds._forget();
    camera.can = false;
    expect(await ringNow(bell)).toContain("অন্য আওয়াজ বাজাতে পারে না");
    expect(camera.heard).toEqual(["Siren", "Siren"]);
  });
  it("sets the loudspeaker to the top of this model's scale", async () => {
    const levels = [];
    let top = 3;
    vi.stubGlobal("fetch", async (url, init) => {
      const { params } = JSON.parse(init.body);
      const say = (data, code = "0") => ({ json: async () => ({ result: { code, data } }) });
      if (url.endsWith("/accessToken")) return say({ accessToken: "At", expireTime: 259000 });
      if (url.endsWith("device.property.get")) return top ? say({ properties: { "audio.volume.level": "1" } }) : say({}, "DV2003");
      const level = params.properties["audio.volume.level"];
      levels.push(level);
      return say({}, Number(level) > top ? "DV2004" : "0");
    });
    expect(await imou.loudest(account, "SN")).toBe(true);
    expect(levels).toEqual(["5", "3"]);
    top = 0;
    expect(await imou.loudest(account, "SN")).toBe(false);
  });
  it("has its ready sounds, and takes only recordings of the right kind", async () => {
    for (const key of Object.keys(TONES)) expect(lengthOf(await soundFile(key))).toBeGreaterThan(1);
    expect(lengthOf(wav(new Array(21 * 16000).fill(0)))).toBe(null);
    expect(lengthOf(wav(new Array(16000).fill(0), 8000))).toBe(null);
    expect(lengthOf(Buffer.from("<html>".repeat(20)))).toBe(null);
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
