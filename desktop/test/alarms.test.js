const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createAlarms, dueKey } = require("../src/alarms");
const { mayUse } = require("../src/rules");

const at = (time) => Date.parse(`2026-12-24T${time}+06:00`); // a Thursday (4)
const alarm = { id: 1, atTime: "08:00", days: "", seconds: 10, sound: "bell", playOn: "computer", skipHolidays: false, pauseFrom: "", pauseTo: "", active: true, lastRunKey: "" };
const wav = (text) => Buffer.from("RIFF" + text);

test("an alarm is due at its minute in Bangladesh, on this computer only if asked", () => {
  const due = (more, time = "08:00:00") => dueKey({ ...alarm, ...more }, ["2026-12-24"], at(time));
  assert.equal(due({}), "2026-12-24 08:00");
  assert.equal(due({}, "07:59:59"), null);
  assert.equal(due({}, "08:01:59"), "2026-12-24 08:00");
  assert.equal(due({}, "08:02:00"), null);
  assert.equal(due({ playOn: "camera" }), null);
  assert.ok(due({ playOn: "both", days: "4" }));
  assert.equal(due({ days: "0,5" }), null);
  assert.equal(due({ skipHolidays: true }), null);
  assert.equal(due({ pauseFrom: "2026-12-20", pauseTo: "2026-12-24" }), null);
  assert.equal(due({ active: false }), null);
  assert.ok(due({ active: false, lastRunKey: "2026-12-24 08:00" }), "the server was a second earlier");
});

test("rings once, also after a restart, and never stays silent for want of a sound", () => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "alarms-")), "alarms");
  const played = [];
  const awake = [];
  let time = at("07:59:00");
  const open = () => createAlarms({ folder, play: (b, s) => played.push([b.toString(), s]), stopPlaying: () => {}, stayAwake: (on) => awake.push(on), now: () => time });
  let alarms = open();
  assert.deepEqual(alarms.setPlan({ alarms: [alarm, { ...alarm, id: 2, sound: "s7", days: "4" }], holidays: [] }).sort(), ["bell", "s7", "siren"]);
  assert.ok(alarms.saveSound("bell", wav("bell")) && alarms.saveSound("siren", wav("siren")));
  assert.equal(alarms.saveSound("../x", wav("")), false);
  assert.equal(alarms.saveSound("beep", Buffer.from("MZ")), false);

  time = at("08:00:01");
  alarms.check();
  assert.deepEqual(played, [], "switched off on this computer");
  alarms.setOn(true);
  assert.equal(awake.at(-1), true);
  alarms.check();
  alarms.check();
  assert.deepEqual(played, [["RIFFbell", 10], ["RIFFsiren", 10]], "number 7 was not here: the siren instead");
  assert.equal(alarms.status().rang[1].at, "2026-12-24 08:00");

  alarms = open();
  alarms.check();
  time += 24 * 60 * 60 * 1000;
  alarms.check();
  assert.equal(played.length, 2, "one-time: not again the next day, although the site has not been heard of");
  time += 6 * 24 * 60 * 60 * 1000;
  alarms.check();
  assert.equal(played.length, 3, "every Thursday");
});

test("a camera's own loudspeaker: rung by this computer, which rings itself if the camera cannot be reached", async () => {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "alarms-")), "alarms");
  const said = [];
  const played = [];
  let answer = "";
  let breakOff;
  const alarms = createAlarms({
    folder, play: (b, s) => played.push([b.toString(), s]), stopPlaying: () => {}, stayAwake: () => {}, now: () => at("08:00:01"),
    say: async (request, onEnd) => ((breakOff = onEnd), said.push([request.deviceId, request.channel, request.seconds, request.wav.toString()]), answer),
  });
  alarms.setOn(true);
  const plan = (more) => ({ alarms: [{ ...alarm, playOn: "voice", imouDeviceId: "SN1", imouChannelId: "0", ...more }], holidays: [] });
  alarms.setPlan(plan({}));
  alarms.saveSound("bell", wav("bell"));
  alarms.check();
  await new Promise(setImmediate);
  assert.deepEqual([said, played], [[["SN1", 0, 10, "RIFFbell"]], []]);
  breakOff("CLOSED");
  assert.deepEqual(played, [["RIFFbell", 10]]);
  assert.equal(alarms.status().rang[1].why, "CLOSED");
  answer = "NO_CODE";
  alarms.setPlan(plan({ id: 2 }));
  alarms.check();
  await new Promise(setImmediate);
  assert.equal(alarms.status().rang[2].why, "NO_CODE");
  alarms.setPlan(plan({ id: 3, imouDeviceId: undefined }));
  alarms.check();
  await new Promise(setImmediate);
  assert.equal(alarms.status().rang[3].why, "NO_CAMERA");
  assert.equal(played.length, 3);
});

test("the site may use the microphone, not the camera, and nobody else either", () => {
  const site = "https://school.example";
  assert.equal(mayUse("media", site + "/cameras", site, ["audio"]), true);
  assert.equal(mayUse("media", site, site, ["audio", "video"]), false);
  assert.equal(mayUse("media", site, site, []), false);
  assert.equal(mayUse("media", "https://other.example", site, ["audio"]), false);
});
