// Camera siren alarms: when one is due, and ringing it (docs/CAMERA_GUIDE.md).
// Times are Bangladesh time. Day numbers follow getDay(): 0 = Sunday.
const { bdDate, bdMinutesOfDay } = require("./bdTime");
const imou = require("./imouCloud");
const sounds = require("./cameraSounds");

// A server that was restarting at the exact minute still rings a little late.
const GRACE_MINUTES = 2;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

/**
 * The name of this ringing ("2026-12-24 08:00") when it is due now, else null.
 * lastRunKey holds the previous one, so each ringing happens once.
 */
function dueKey(alarm, now = Date.now()) {
  if (!alarm.active) return null;
  const at = Number(alarm.atTime.slice(0, 2)) * 60 + Number(alarm.atTime.slice(3, 5));
  const late = bdMinutesOfDay(now) - at;
  if (late < 0 || late >= GRACE_MINUTES) return null;
  const today = bdDate(now);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  if (alarm.days && !alarm.days.split(",").includes(String(weekday))) return null;
  if (alarm.pauseFrom && today >= alarm.pauseFrom && today <= (alarm.pauseTo || alarm.pauseFrom)) return null;
  const key = `${today} ${alarm.atTime}`;
  return alarm.lastRunKey === key ? null : key;
}

// camera -> number of its newest ringing, so an older one does not cut it short.
const ringing = new Map();
const cameraKey = (account, deviceId, channelId) => `${account.appId}/${deviceId}/${channelId}`;

async function silence(account, deviceId, channelId, tries = 3) {
  for (let left = tries; ; left--) {
    try {
      return await imou.sirenOff(account, deviceId, channelId);
    } catch (e) {
      if (left <= 1) throw e;
      await wait(3000);
    }
  }
}

/**
 * Starts the siren and stops it after so many seconds. own: { key, link }, a sound
 * to use instead. If the camera does not take it, the siren sounds: better than
 * silence. Returns why ("" = as wanted).
 */
async function ring(account, deviceId, channelId, seconds, own = null) {
  const camera = cameraKey(account, deviceId, channelId);
  const turn = (ringing.get(camera) || 0) + 1;
  ringing.set(camera, turn);
  const stopLater = () =>
    setTimeout(() => {
      if (ringing.get(camera) !== turn) return;
      silence(account, deviceId, channelId)
        .then(() => sounds.useSiren(account, deviceId))
        .catch((e) => console.error("[camera-alarm] siren not stopped:", e.message));
    }, seconds * 1000).unref();
  let why = "";
  try {
    await (own ? sounds.use(account, deviceId, own) : sounds.useSiren(account, deviceId));
  } catch (e) {
    why = e.message;
  }
  if (ringing.get(camera) !== turn) return why; // stopped meanwhile
  try {
    await imou.sirenOn(account, deviceId, channelId, seconds);
  } catch (e) {
    // No answer does not mean it is not sounding.
    if (e.code === "NETWORK") stopLater();
    throw e;
  }
  stopLater();
  return why;
}

/** "Stop" pressed by a person. */
async function stop(account, deviceId, channelId) {
  const camera = cameraKey(account, deviceId, channelId);
  ringing.set(camera, (ringing.get(camera) || 0) + 1);
  await silence(account, deviceId, channelId);
  sounds.useSiren(account, deviceId).catch((e) => console.error("[camera-alarm] sound not changed back:", e.message));
}

module.exports = { dueKey, ring, stop };
