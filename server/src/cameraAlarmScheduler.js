// Rings the camera alarms at their time (lib/cameraAlarms.js), for every
// institution. The list is kept in memory: the clock is checked every 5 seconds,
// but the database is asked only when an alarm is due, when the list changes
// (routes/cameras.js calls refresh) and once in 6 hours.
const db = require("./db");
const tenantContext = require("./tenantContext");
const { imouAccount } = require("./lib/imouAccount");
const { normalizeSchedule } = require("./lib/gateRules");
const { bdDate } = require("./lib/bdTime");
const { dueKey, ring, mix } = require("./lib/cameraAlarms");
const { soundLink } = require("./lib/cameraSounds");
const { soundFile } = require("./lib/alarmTones");
const { speak } = require("./lib/imouTalk");
const { addUsage } = require("./lib/imouUsage");

const CHECK_MS = 5000;
const RELOAD_MS = 6 * 60 * 60 * 1000;
const TRIES = 3;
const RETRY_MS = 10_000;

const plans = new Map(); // institution code ("" = single institution) -> alarms

/** Reads the current institution's list again. */
async function refresh() {
  plans.set(
    tenantContext.get()?.institution?.code || "",
    await db.all("SELECT * FROM camera_alarms WHERE active = true")
  );
}

function inInstitution(code, fn) {
  return code ? require("./middleware/tenantResolve").withTenantByCode(code, fn) : fn();
}

async function loadAll() {
  if (process.env.MULTI_TENANT_MODE !== "true") return refresh();
  const registryDb = require("./registryDb");
  for (const inst of await registryDb.listInstitutions()) {
    if (!registryDb.isAccessAllowed(inst)) {
      plans.delete(inst.code);
      continue;
    }
    try {
      await inInstitution(inst.code, refresh);
    } catch (err) {
      console.error(`[camera-alarm] ${inst.code} list not read:`, err.message);
    }
  }
}

async function isHoliday(alarm) {
  if (!alarm.skipHolidays) return false;
  const row = await db.get("SELECT value FROM settings WHERE key = 'gateSchedule'");
  return normalizeSchedule(row?.value).holidays.includes(bdDate());
}

// Marks this ringing as taken, so it cannot happen twice (two servers run side
// by side for a moment during every update). A one-time alarm switches off here.
async function claim(id, key) {
  const alarm = await db.get("SELECT * FROM camera_alarms WHERE id = $1", [id]);
  if (!alarm || dueKey(alarm) !== key || (await isHoliday(alarm))) return null;
  const mine = await db.get(
    `UPDATE camera_alarms SET "lastRunKey" = $2, active = (days <> '')
     WHERE id = $1 AND "lastRunKey" <> $2 RETURNING id`,
    [id, key]
  );
  if (!mine) return null;
  const camera = await db.get(
    `SELECT "imouDeviceId", "imouChannelId" FROM cameras WHERE id = $1 AND active = true AND source = 'imou'`,
    [alarm.cameraId]
  );
  // The Windows program rings by itself (desktop/src/alarms.js).
  if (alarm.playOn === "computer" || alarm.playOn === "voice") return { alarm, computerOnly: true };
  const wav = alarm.playOn === "cloud" ? (await soundFile(alarm.sound)) || (await soundFile("siren")) : null;
  const own = alarm.sound && !wav ? { key: alarm.sound, link: soundLink(alarm.sound) } : null;
  return { alarm, camera, own, wav, account: camera && (await imouAccount().catch(() => null)) };
}

async function fire(code, id, key) {
  const job = await inInstitution(code, () => claim(id, key));
  if (!job) return;
  if (job.computerOnly) return inInstitution(code, refresh);
  let note = "";
  let result = "ক্যামেরা বা Imou অ্যাকাউন্ট চালু নেই";
  for (let n = 1; job.account && n <= TRIES; n++) {
    try {
      const where = [job.account, job.camera.imouDeviceId, job.camera.imouChannelId || "0"];
      if (job.wav && job.alarm.sirenFirst) {
        note = await mix(...where, job.wav, job.alarm);
        result = "";
        break; // it has tried again by itself, and must not start anew
      }
      if (job.wav && n < TRIES) {
        const { done } = await speak(...where, job.wav, job.alarm.seconds);
        done.catch((e) => console.error(`[camera-alarm] ${code || "main"} #${id} cut short:`, e.message));
      } else {
        // The camera does not take our sound: its siren is better than silence.
        const why = await ring(...where, job.alarm.seconds, job.own);
        note = job.wav ? result : why;
      }
      result = "";
      break;
    } catch (e) {
      result = e.message;
      if (n < TRIES) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  if (result) console.error(`[camera-alarm] ${code || "main"} #${id} did not ring:`, result);
  await inInstitution(code, async () => {
    await db.run('UPDATE camera_alarms SET "lastError" = $2, "lastNote" = $3 WHERE id = $1', [id, result, note]);
    await addUsage(); // the requests just made
    await refresh();
  });
}

function check(now = Date.now()) {
  const fired = [];
  for (const [code, alarms] of plans) {
    for (const alarm of alarms) {
      const key = dueKey(alarm, now);
      if (!key) continue;
      alarm.lastRunKey = key; // not again at the next check
      fired.push(fire(code, alarm.id, key).catch((err) => console.error("[camera-alarm] failed:", err.message)));
    }
  }
  return Promise.all(fired);
}

function startCameraAlarmJob() {
  const load = () => loadAll().catch((err) => console.error("[camera-alarm] list not read:", err.message));
  load();
  setInterval(load, RELOAD_MS).unref();
  setInterval(() => check(), CHECK_MS).unref();
}

module.exports = { startCameraAlarmJob, refresh, check, loadAll };
