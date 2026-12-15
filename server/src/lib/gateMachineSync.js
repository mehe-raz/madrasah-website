// server/src/lib/gateMachineSync.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৪ — turns software gate events into machine
// commands (queued; the machine fetches them on its next poll). Mapping:
//   গেট চালু/বন্ধ   → group 2 (students) uses time zone 2 / 3   [one command]
//   ছুটির পাস দিলে   → that student → group 1 (সবসময়)
//   পাস শেষ/বাতিল   → that student back → group 2
//   প্রতিদিন রাতে    → everything back to the default (safety net below)
// Group/time-zone numbers and the one-time machine setup: lib/zktecoCommands.js.
// None of these functions ever throws into the caller: the software state
// (gate flag, pass) is already saved and must not roll back because the
// machine queue had a problem — failures are logged, and the periodic sweep
// (ensureGateState / dailyReset) repairs them.

const db = require("../db");
const { GROUP, TIMEZONE, TYPES, isValidPin } = require("./zktecoCommands");
const { enqueueForActiveDevices } = require("./deviceCommands");
const { isGateOpen } = require("./gateRules");
const { readGateState } = require("./gateState");
const { bdDate, bdMinutesOfDay } = require("./bdTime");

const RESET_AFTER_MINUTE = 5; // daily reset runs once, after 00:05 Bangladesh time
const LOOKBACK_MS = 48 * 60 * 60 * 1000;

async function readSetting(key) {
  const row = await db.get("SELECT value FROM settings WHERE key = $1", [key]);
  return row ? row.value : null;
}

async function writeSetting(key, value) {
  await db.run(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [key, value]
  );
}

function studentTimezoneFor(isOpen) {
  return isOpen ? TIMEZONE.STUDENT_WINDOWS : TIMEZONE.NEVER;
}

// Queue "group 2 → time zone 2/3" unless the machine was already told this
// (setting gateMachineApplied). `force` re-sends regardless (new device,
// daily reset). Returns true if something was queued.
async function syncGateState({ isOpen, force = false }) {
  try {
    const timezoneNo = studentTimezoneFor(isOpen);
    if (!force) {
      const applied = Number(await readSetting("gateMachineApplied"));
      if (applied === timezoneNo) return false;
    }
    const queued = await enqueueForActiveDevices({
      type: TYPES.GROUP_TIMEZONE,
      payload: { groupNo: GROUP.STUDENT, timezoneNo },
      supersede: { field: "groupNo" },
    });
    if (queued > 0) await writeSetting("gateMachineApplied", String(timezoneNo));
    return queued > 0;
  } catch (err) {
    console.error("[gate-machine] gate state sync failed:", err.message);
    return false;
  }
}

// Same, but works out open/closed from the stored gate state.
async function ensureGateState({ force = false, now = Date.now() } = {}) {
  try {
    return await syncGateState({ isOpen: isGateOpen(await readGateState(), now), force });
  } catch (err) {
    console.error("[gate-machine] ensureGateState failed:", err.message);
    return false;
  }
}

// Move one student to a group on every machine. Students without a usable
// fingerprintId (the machine PIN) cannot be addressed — skipped.
async function queueStudentGroup(studentId, groupNo) {
  try {
    const s = await db.get(
      `SELECT id, name, "nameEn", "fingerprintId", "cardUid" FROM students WHERE id = $1`,
      [studentId]
    );
    const pin = String(s?.fingerprintId ?? "").trim();
    if (!s || !isValidPin(pin)) return false;
    await enqueueForActiveDevices({
      type: TYPES.USER_GROUP,
      payload: { studentId: s.id, pin, groupNo, name: s.nameEn || s.name, card: s.cardUid || "" },
      supersede: { field: "pin" },
    });
    return true;
  } catch (err) {
    console.error("[gate-machine] student group command failed:", err.message);
    return false;
  }
}

const queuePassGrant = (studentId) => queueStudentGroup(studentId, GROUP.ALWAYS);
const queuePassRevert = (studentId) => queueStudentGroup(studentId, GROUP.STUDENT);

// Once per Bangladesh day (after 00:05): re-send the gate state and put back
// every student who was moved to group 1 by a pass in the last 48 hours and
// has no active pass now. Idempotent, so a stuck revert can never leave a
// student "always allowed" for long (plan §৭).
async function dailyReset(now = Date.now()) {
  try {
    const today = bdDate(now);
    if (Math.floor(bdMinutesOfDay(now)) < RESET_AFTER_MINUTE) return false;
    if ((await readSetting("gateLastReset")) === today) return false;

    await ensureGateState({ force: true, now });

    const since = new Date(now - LOOKBACK_MS).toISOString();
    const rows = await db.all(
      `SELECT DISTINCT (payload::jsonb ->> 'studentId')::int AS "studentId"
         FROM device_commands
        WHERE type = $1 AND payload::jsonb ->> 'groupNo' = $2 AND "createdAt" >= $3
          AND payload::jsonb ->> 'studentId' IS NOT NULL`,
      [TYPES.USER_GROUP, String(GROUP.ALWAYS), since]
    );
    for (const { studentId } of rows) {
      const active = await db.get(
        `SELECT 1 AS x FROM leave_passes WHERE "studentId" = $1 AND status = 'active' AND "validUntil" > $2`,
        [studentId, new Date(now).toISOString()]
      );
      if (!active) await queuePassRevert(studentId);
    }
    await writeSetting("gateLastReset", today);
    return true;
  } catch (err) {
    console.error("[gate-machine] daily reset failed:", err.message);
    return false;
  }
}

module.exports = { studentTimezoneFor, syncGateState, ensureGateState, queuePassGrant, queuePassRevert, dailyReset };
