// server/src/routes/gate.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ১ — gate rule book API (/api/gate).
// Admin/Super Admin only (permission "gate"): the weekly time windows and
// holidays, the staff default, and per-person overrides (always / scheduled
// / blocked), plus (ভাগ ২) the day's "গেট চালু/বন্ধ" switch. Leave passes
// (ভাগ ৩) and sending anything to the machine (ভাগ ৪) come later — until
// then open/close is the software's state only.

const express = require("express");
const db = require("../db");
const { requirePermission } = require("../middleware/rbac");
const { validate } = require("../middleware/validate");
const { gateScheduleSchema, gateStaffDefaultSchema, gateAccessSetSchema, gateOpenSchema } = require("../lib/gateSchemas");
const {
  normalizeSchedule,
  normalizeState,
  isGateOpen,
  buildOpenState,
  buildClosedState,
  effectiveMode,
  bdWeekday,
  TIME_RE,
} = require("../lib/gateRules");
const { readGateState, writeGateState, closeStaleGateSafely } = require("../lib/gateState");
const { syncGateState, syncPersonGroup } = require("../lib/gateMachineSync");
const { machineQueueStats } = require("../lib/deviceCommands");
const { bdDate, bdTime } = require("../lib/bdTime");
const { recordAudit } = require("../lib/auditLog");

const router = express.Router();
// Defense-in-depth: don't rely solely on the global rbacMiddleware in
// index.js — same pattern as routes/shifts.js.
router.use(requirePermission("gate"));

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

function readStaffDefault(raw) {
  return raw === "scheduled" ? "scheduled" : "always";
}

// Everything the "গেটের নিয়ম" screen needs in one call.
router.get("/rules", async (_req, res) => {
  await closeStaleGateSafely();
  const [schedule, staffDefault, state] = await Promise.all([
    readSetting("gateSchedule"),
    readSetting("gateStaffDefault"),
    readSetting("gateState"),
  ]);
  res.json({
    schedule: normalizeSchedule(schedule),
    staffDefault: readStaffDefault(staffDefault),
    state: normalizeState(state),
  });
});

// ── ভাগ ২ — গেট চালু/বন্ধ ────────────────────────────────────────────────
// What the gate screen shows: the stored state, whether it counts as open
// RIGHT NOW (isGateOpen also closes a flag left over from an earlier day or
// past autoCloseAt), today's holiday flag, and who may enter while it is
// closed (everyone whose effective mode is "always" — rule 2).
router.get("/status", async (_req, res) => {
  await closeStaleGateSafely();
  const now = Date.now();
  const [stateRaw, scheduleRaw, staffDefaultRaw, accessRows, staffRows, studentRows] = await Promise.all([
    readSetting("gateState"),
    readSetting("gateSchedule"),
    readSetting("gateStaffDefault"),
    db.all('SELECT "personType", "personId", mode FROM gate_access'),
    db.all("SELECT id, name, designation FROM staff WHERE status = 'Active' ORDER BY name"),
    db.all(
      `SELECT s.id, s.name, s.class, s.roll
         FROM gate_access g JOIN students s ON s.id = g."personId"
        WHERE g."personType" = 'student' AND g.mode = 'always' AND s.status = 'Active'
        ORDER BY s.name`
    ),
  ]);

  const state = normalizeState(stateRaw);
  const schedule = normalizeSchedule(scheduleRaw);
  const staffDefault = readStaffDefault(staffDefaultRaw);

  const alwaysStaff = staffRows
    .filter((st) => effectiveMode({ type: "staff", id: st.id }, accessRows, staffDefault) === "always")
    .map((st) => ({ id: st.id, name: st.name, designation: st.designation }));

  res.json({
    state,
    isOpen: isGateOpen(state, now),
    todayHoliday: schedule.holidays.includes(bdDate(now)),
    todayWindows: schedule.days[String(bdWeekday(now))] || [],
    nowBd: bdTime(now),
    machine: await machineQueueStats().catch(() => ({ pending: 0, failed: 0, lastFailed: null, devices: 0, lastSeenAt: null, connection: "none" })),
    alwaysAllowed: {
      staff: alwaysStaff,
      students: studentRows.map((s) => ({ id: s.id, name: s.name, class: s.class, roll: s.roll })),
    },
  });
});

router.post("/open", (req, _res, next) => { if (req.body == null) req.body = {}; next(); }, validate(gateOpenSchema), async (req, res) => {
  const now = Date.now();
  const autoCloseAt = req.body.autoCloseAt || null;

  const current = await readGateState();
  if (isGateOpen(current, now)) {
    return res.status(409).json({ error: "গেট আগে থেকেই চালু আছে" });
  }
  if (autoCloseAt) {
    if (!TIME_RE.test(autoCloseAt)) return res.status(400).json({ error: "স্বয়ংক্রিয় বন্ধের সময় HH:MM হতে হবে" });
    if (autoCloseAt <= bdTime(now)) {
      return res.status(400).json({ error: "স্বয়ংক্রিয় বন্ধের সময় এখনকার সময়ের পরে হতে হবে" });
    }
  }

  const state = buildOpenState({ now, byUserId: req.user?.id || null, autoCloseAt });
  await writeGateState(state);
  await recordAudit({
    action: "gate.opened",
    actor: req.user,
    entityType: "settings",
    entityId: 0,
    label: autoCloseAt ? `গেট চালু করা হয়েছে (স্বয়ংক্রিয় বন্ধ ${autoCloseAt})` : "গেট চালু করা হয়েছে",
    details: state,
  });
  // ভাগ ৪ — queue the machine command (never throws; the sweep repairs a miss).
  const machineQueued = await syncGateState({ isOpen: true });
  res.json({ state, isOpen: isGateOpen(state, now), machineQueued });
});

// Closing an already-closed gate is harmless: no change, no audit row.
router.post("/close", async (req, res) => {
  const now = Date.now();
  const current = await readGateState();
  if (!current.open) return res.json({ state: current, isOpen: false });

  const state = buildClosedState({ now, byUserId: req.user?.id || null });
  await writeGateState(state);
  await recordAudit({
    action: "gate.closed",
    actor: req.user,
    entityType: "settings",
    entityId: 0,
    label: "গেট বন্ধ করা হয়েছে",
    details: { previous: current },
  });
  const machineQueued = await syncGateState({ isOpen: false });
  res.json({ state, isOpen: false, machineQueued });
});

router.put("/schedule", validate(gateScheduleSchema), async (req, res) => {
  const schedule = normalizeSchedule(req.body);
  await writeSetting("gateSchedule", JSON.stringify(schedule));
  const windowCount = Object.values(schedule.days).reduce((n, list) => n + list.length, 0);
  await recordAudit({
    action: "gate.schedule.updated",
    actor: req.user,
    entityType: "settings",
    entityId: 0,
    label: `গেটের সময়সূচি আপডেট: ${windowCount}টি জানালা, ${schedule.holidays.length}টি ছুটি`,
    details: schedule,
  });
  res.json(schedule);
});

router.put("/staff-default", validate(gateStaffDefaultSchema), async (req, res) => {
  const { mode } = req.body;
  await writeSetting("gateStaffDefault", mode);
  // Tell the machine about every staff member who follows the default.
  const followers = await db.all(
    `SELECT id FROM staff st WHERE status = 'Active'
        AND NOT EXISTS (SELECT 1 FROM gate_access g WHERE g."personType" = 'staff' AND g."personId" = st.id)`
  );
  for (const { id } of followers) await syncPersonGroup("staff", id);
  await recordAudit({
    action: "gate.staffDefault.updated",
    actor: req.user,
    entityType: "settings",
    entityId: 0,
    label: `স্টাফের ডিফল্ট গেট-নিয়ম: ${mode}`,
    details: { mode },
  });
  res.json({ staffDefault: mode });
});

// Only people with a non-default mode have a row; everyone else follows the
// defaults (staff: gateStaffDefault, students: scheduled).
router.get("/access", async (_req, res) => {
  const rows = await db.all(
    `SELECT g.id, g."personType", g."personId", g.mode, g."updatedAt",
            COALESCE(s.name, st.name) AS name, s.class AS class, s.roll AS roll, st.designation AS designation
       FROM gate_access g
       LEFT JOIN students s ON g."personType" = 'student' AND s.id = g."personId"
       LEFT JOIN staff st ON g."personType" = 'staff' AND st.id = g."personId"
      ORDER BY g."personType", name`
  );
  res.json(rows);
});

router.put("/access", validate(gateAccessSetSchema), async (req, res) => {
  const { personType, personId, mode } = req.body;

  const person =
    personType === "student"
      ? await db.get("SELECT id, name FROM students WHERE id = $1", [personId])
      : await db.get("SELECT id, name FROM staff WHERE id = $1", [personId]);
  if (!person) return res.status(404).json({ error: "ব্যক্তি খুঁজে পাওয়া যায়নি" });

  if (mode === "default") {
    await db.run('DELETE FROM gate_access WHERE "personType" = $1 AND "personId" = $2', [personType, personId]);
  } else {
    await db.run(
      `INSERT INTO gate_access ("personType", "personId", mode, "updatedBy", "updatedAt")
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT ("personType", "personId")
       DO UPDATE SET mode = EXCLUDED.mode, "updatedBy" = EXCLUDED."updatedBy", "updatedAt" = EXCLUDED."updatedAt"`,
      [personType, personId, mode, req.user?.id || null, new Date().toISOString()]
    );
  }

  // A block also ends any running leave pass; then the machine is told.
  if (personType === "student" && mode === "blocked") {
    await db.run(`UPDATE leave_passes SET status = 'cancelled' WHERE "studentId" = $1 AND status = 'active'`, [personId]);
  }
  const machineQueued = await syncPersonGroup(personType, personId);

  await recordAudit({
    action: "gate.access.updated",
    actor: req.user,
    entityType: "gate_access",
    entityId: personId,
    label: `গেট-অনুমতি: ${person.name} (${personType}) → ${mode}`,
    details: { personType, personId, mode },
  });

  res.json({ personType, personId, mode, name: person.name, machineQueued });
});

module.exports = router;
