/**
 * Rings the site's alarms with this computer's loudspeaker, or sends the sound
 * to a camera's ("voice", talk.js). docs/CAMERA_GUIDE.md
 * The site hands over the timetable and the sounds; from then on it works
 * without internet and without anybody logged in, while this program runs.
 */
const fs = require("fs");
const path = require("path");

const GRACE_MINUTES = 2; // also after a restart at the very minute
const DHAKA_MS = 6 * 60 * 60 * 1000;
const HERE = ["computer", "both", "voice"]; // "camera" and "cloud" are the server's
const KEY = /^(siren|bell|chime|beep|s[1-9]\d{0,8})$/;
const COLLECT = { late: ["wake"], study: ["study"], both: ["wake", "study"] };
const MAX_BYTES = 1_000_000;

/** The name of this ringing ("2026-12-24 08:00") if it is due now, else null. The same rules as server/src/lib/cameraAlarms.js. */
function dueKey(alarm, holidays, now) {
  if (!HERE.includes(alarm.playOn)) return null;
  const here = new Date(now + DHAKA_MS);
  const today = here.toISOString().slice(0, 10);
  const late = here.getUTCHours() * 60 + here.getUTCMinutes() - (Number(alarm.atTime.slice(0, 2)) * 60 + Number(alarm.atTime.slice(3, 5)));
  if (late < 0 || late >= GRACE_MINUTES) return null;
  if (alarm.days && !alarm.days.split(",").includes(String(here.getUTCDay()))) return null;
  if (alarm.pauseFrom && today >= alarm.pauseFrom && today <= (alarm.pauseTo || alarm.pauseFrom)) return null;
  if (alarm.skipHolidays && holidays.includes(today)) return null;
  const key = `${today} ${alarm.atTime}`;
  // The server switches a one-time alarm off as soon as its minute comes: that is no reason not to ring.
  return alarm.active || (!alarm.days && alarm.lastRunKey === key) ? key : null;
}

/**
 * What the cameras should collect after this alarm today (people/classes.js),
 * or null: { id, title, kinds, cameraId, start, end }. Wherever it rings.
 */
function lessonOf(alarm, holidays, now) {
  if (!COLLECT[alarm.collect] || !alarm.collectCameraId) return null;
  const today = new Date(now + DHAKA_MS).toISOString().slice(0, 10);
  const start = Date.parse(`${today}T${alarm.atTime}:00+06:00`);
  if (!dueKey({ ...alarm, playOn: "computer" }, holidays, start)) return null;
  return { id: alarm.id, title: [alarm.atTime, alarm.name].filter(Boolean).join(" "), kinds: COLLECT[alarm.collect], cameraId: alarm.collectCameraId, start, end: start + alarm.collectMinutes * 60_000 };
}

/**
 * play(bytes, seconds), stopPlaying() and stayAwake(on) are Electron's part (alarmPlayer.js);
 * say() and sayNothing() are localCameras.js.
 */
function createAlarms({ folder, play, stopPlaying, stayAwake, say, sayNothing = () => {}, now = Date.now }) {
  const file = path.join(folder, "alarms.json");
  const soundPath = (key) => path.join(folder, `${key}.wav`);
  let state = { on: false, alarms: [], holidays: [], rang: {} };
  try {
    state = { ...state, ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    // the first start, or a damaged file: the site sends everything again
  }

  const save = () => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file + ".new", JSON.stringify(state));
    fs.renameSync(file + ".new", file);
  };
  const awake = () => stayAwake(state.on && state.alarms.some((a) => a.active && HERE.includes(a.playOn)));
  awake();

  const has = (key) => KEY.test(key) && fs.existsSync(soundPath(key));
  /** A missing sound must not mean silence. */
  const bytesOf = (key) => [key || "siren", "siren", "beep"].filter(has).map((k) => fs.readFileSync(soundPath(k)))[0] ?? null;

  /** A camera that cannot be reached must not mean silence: then this computer rings. */
  async function ringCamera(alarm, bytes) {
    const failed = (why) => {
      const rang = state.rang[alarm.id];
      if (rang) rang.why = why;
      save();
      play(bytes, alarm.seconds);
    };
    const why = alarm.deviceId ? await say({ ...alarm, wav: bytes }, failed) : "NO_CAMERA";
    if (why) failed(why);
  }

  const stop = () => {
    stopPlaying();
    sayNothing();
  };

  function check() {
    if (!state.on) return;
    for (const alarm of state.alarms) {
      const key = dueKey(alarm, state.holidays, now());
      const before = state.rang[alarm.id];
      if (!key || before?.key === key) continue;
      // Rung once already, and the site has not said anything new about it since.
      const once = alarm.days ? null : `${alarm.atTime} ${alarm.lastRunKey}`;
      if (once && before?.once === once) continue;
      const bytes = bytesOf(alarm.sound);
      state.rang[alarm.id] = { key, once, failed: !bytes };
      save();
      if (!bytes) continue;
      if (alarm.playOn === "voice") ringCamera(alarm, bytes).catch((err) => console.error("[alarm]", err.message));
      else play(bytes, alarm.seconds);
    }
  }

  return {
    check,
    lessons: () => state.alarms.map((a) => lessonOf(a, state.holidays, now())).filter(Boolean),
    status: () => ({ on: state.on, rang: Object.fromEntries(Object.entries(state.rang).map(([id, r]) => [id, { at: r.key, failed: r.failed, why: r.why || "" }])) }),
    setOn(on) {
      state.on = on === true;
      save();
      awake();
      if (!state.on) stop();
    },
    /** The whole timetable; returns the sounds still missing here. */
    setPlan({ alarms, holidays }) {
      const text = (v) => (typeof v === "string" ? v.slice(0, 60) : "");
      state.alarms = alarms.slice(0, 500).filter((a) => /^\d\d:\d\d$/.test(a.atTime)).map((a) => ({
        id: Number(a.id),
        name: text(a.name),
        collect: Object.hasOwn(COLLECT, a.collect ?? "") ? a.collect : "",
        collectMinutes: Math.min(300, Math.max(5, Number(a.collectMinutes) || 30)),
        collectCameraId: Number(a.collectCameraId) || 0,
        atTime: a.atTime,
        days: text(a.days),
        seconds: Math.min(300, Math.max(3, Number(a.seconds) || 10)),
        sound: KEY.test(a.sound) ? a.sound : "",
        playOn: text(a.playOn),
        deviceId: /^[\w-]{1,64}$/.test(a.imouDeviceId ?? "") ? a.imouDeviceId : "",
        channel: Number(a.imouChannelId) || 0,
        skipHolidays: a.skipHolidays === true,
        pauseFrom: text(a.pauseFrom),
        pauseTo: text(a.pauseTo),
        active: a.active === true,
        lastRunKey: text(a.lastRunKey),
      }));
      state.holidays = holidays.map(text);
      for (const id of Object.keys(state.rang)) if (!state.alarms.some((a) => a.id === Number(id))) delete state.rang[id];
      save();
      awake();
      const wanted = new Set(["siren", ...state.alarms.filter((a) => HERE.includes(a.playOn)).map((a) => a.sound || "siren")]);
      for (const name of fs.readdirSync(folder)) if (/^s\d+\.wav$/.test(name) && !wanted.has(name.slice(0, -4))) fs.rmSync(path.join(folder, name));
      return [...wanted].filter((key) => !has(key));
    },
    saveSound(key, bytes) {
      const data = Buffer.from(bytes);
      if (!KEY.test(key) || data.length > MAX_BYTES || data.toString("latin1", 0, 4) !== "RIFF") return false;
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(soundPath(key) + ".new", data);
      fs.renameSync(soundPath(key) + ".new", soundPath(key));
      return true;
    },
    /** Now, through the camera: "" or why not. */
    say: ({ deviceId, channel, sound, seconds }) => {
      const bytes = KEY.test(sound || "siren") && bytesOf(sound);
      return bytes ? say({ deviceId, channel, seconds: Math.min(300, Math.max(3, Number(seconds) || 10)), wav: bytes }) : "NO_SOUND";
    },
    stop,
  };
}

module.exports = { createAlarms, dueKey, lessonOf };
