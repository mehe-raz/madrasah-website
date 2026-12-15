// server/src/lib/gatePasses.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৩ — database side of leave passes. The rules
// (does a pass let a student out? how long may it last?) are pure and live in
// lib/gateRules.js (decideAccess, buildPassWindow). Statuses: 'active' →
// 'expired' (validUntil passed) | 'cancelled' (by a teacher/Admin) | 'used'
// (set by ভাগ ৪ once the machine lets the student through).

const db = require("../db");
const { normalizePassLimits } = require("./gateRules");
const { queuePassRevert } = require("./gateMachineSync");

async function readPassLimits() {
  const row = await db.get("SELECT value FROM settings WHERE key = $1", ["gatePassSettings"]);
  return normalizePassLimits(row ? row.value : null);
}

// Marks every active pass whose time is up as 'expired'. Cheap (indexed by
// studentId/status), so the pass routes call it before reading, and the gate
// scheduler sweeps it too. ভাগ ৪: each expired pass also queues the machine
// command that puts the student back in the student group. Returns how many
// passes it expired.
async function expireOldPasses(now = Date.now()) {
  const rows = await db.all(
    `UPDATE leave_passes SET status = 'expired'
      WHERE status = 'active' AND "validUntil" <= $1
      RETURNING id, "studentId"`,
    [new Date(now).toISOString()]
  );
  for (const row of rows) await queuePassRevert(row.studentId);
  return rows.length;
}

async function expireOldPassesSafely() {
  try {
    await expireOldPasses();
  } catch (err) {
    console.error("[gate-passes] expire failed:", err.message);
  }
}

module.exports = { readPassLimits, expireOldPasses, expireOldPassesSafely };
