// server/src/lib/gateMachineSync.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৪ — turns software gate events into machine
// commands (queued; the machine fetches them on its next poll). Mapping:
//   গেট চালু/বন্ধ   → group 2 (students) uses time zone 2 / 3   [one command]
//   ছুটির পাস দিলে   → that student → group 1 (সবসময়)
//   পাস শেষ/বাতিল   → that student back → their own group
//   গেট-অনুমতি       → ব্লক = group 3, সবসময় = group 1, সময়সূচি = group 2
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
const RETRY_FAILED_MS = 30 * 60 * 1000; // gap before a failed open/close is sent again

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

// True when some active machine's latest open/close command failed a while ago.
async function lastStateCommandFailed(now) {
  const row = await db.get(
    `SELECT 1 AS x FROM device_commands c
       JOIN attendance_devices d ON d.id = c."deviceId" AND d.active = true
      WHERE c.type = $1 AND c.status = 'failed' AND c."doneAt" <= $2
        AND NOT EXISTS (SELECT 1 FROM device_commands n
                         WHERE n."deviceId" = c."deviceId" AND n.type = c.type AND n.id > c.id)
      LIMIT 1`,
    [TYPES.GROUP_TIMEZONE, new Date(now - RETRY_FAILED_MS).toISOString()]
  );
  return !!row;
}

// Queue "group 2 → time zone 2/3" unless the machine was already told this
// (setting gateMachineApplied). `force` re-sends regardless (new device,
// daily reset). Returns true if something was queued.
async function syncGateState({ isOpen, force = false, now = Date.now() }) {
  try {
    const timezoneNo = studentTimezoneFor(isOpen);
    if (!force) {
      const applied = Number(await readSetting("gateMachineApplied"));
      if (applied === timezoneNo && !(await lastStateCommandFailed(now))) return false;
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
    return await syncGateState({ isOpen: isGateOpen(await readGateState(), now), force, now });
  } catch (err) {
    console.error("[gate-machine] ensureGateState failed:", err.message);
    return false;
  }
}

// The machine group a person belongs in right now. A block wins over a pass.
async function groupFor(personType, personId, now) {
  const row = await db.get('SELECT mode FROM gate_access WHERE "personType" = $1 AND "personId" = $2', [personType, personId]);
  let mode = row?.mode;
  if (mode === "blocked") return GROUP.BLOCKED;
  if (personType === "student") {
    const pass = await db.get(
      `SELECT 1 AS x FROM leave_passes WHERE "studentId" = $1 AND status = 'active' AND "validUntil" > $2`,
      [personId, new Date(now).toISOString()]
    );
    if (pass) return GROUP.ALWAYS;
  }
  if (!mode) mode = personType === "staff" ? (await readSetting("gateStaffDefault")) || "always" : "scheduled";
  return mode === "always" ? GROUP.ALWAYS : GROUP.STUDENT;
}

// Put one student or staff member into the right group on every machine.
// People without a usable fingerprintId (the machine PIN) cannot be
// addressed — skipped.
async function syncPersonGroup(personType, personId, now = Date.now()) {
  try {
    const person = await db.get(
      personType === "staff"
        ? `SELECT id, name, "fingerprintId", "cardUid" FROM staff WHERE id = $1`
        : `SELECT id, name, "nameEn", "fingerprintId", "cardUid" FROM students WHERE id = $1`,
      [personId]
    );
    const pin = String(person?.fingerprintId ?? "").trim();
    if (!person || !isValidPin(pin)) return false;
    const queued = await enqueueForActiveDevices({
      type: TYPES.USER_GROUP,
      payload: {
        [personType === "staff" ? "staffId" : "studentId"]: person.id,
        pin,
        groupNo: await groupFor(personType, person.id, now),
        name: person.nameEn || person.name,
        card: person.cardUid || "",
      },
      supersede: { field: "pin" },
    });
    return queued > 0;
  } catch (err) {
    console.error("[gate-machine] group command failed:", err.message);
    return false;
  }
}

// Called after the pass row changed, so groupFor sees the new state.
const queuePassGrant = (studentId) => syncPersonGroup("student", studentId);
const queuePassRevert = (studentId) => syncPersonGroup("student", studentId);

// Once per Bangladesh day (after 00:05): re-send the gate state and put back
// every student who was moved to group 1 by a pass in the last 48 hours, and
// every blocked person (repairs a failed or missed block). Idempotent, so a stuck revert can never leave a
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
    const blocked = await db.all(`SELECT "personType", "personId" FROM gate_access WHERE mode = 'blocked'`);
    const people = new Map(rows.map((r) => [`student:${r.studentId}`, ["student", r.studentId]]));
    for (const b of blocked) people.set(`${b.personType}:${b.personId}`, [b.personType, b.personId]);
    for (const [personType, personId] of people.values()) await syncPersonGroup(personType, personId, now);
    await writeSetting("gateLastReset", today);
    return true;
  } catch (err) {
    console.error("[gate-machine] daily reset failed:", err.message);
    return false;
  }
}

module.exports = { studentTimezoneFor, syncGateState, ensureGateState, syncPersonGroup, queuePassGrant, queuePassRevert, dailyReset };
