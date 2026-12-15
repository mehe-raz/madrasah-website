// server/src/lib/deviceCommandRetry.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৫ — "আবার পাঠান" for failed machine commands.
// A failed command is NOT simply re-queued as it was: it may be stale by now
// (a gate "open" from yesterday, a leave-pass grant whose pass has ended), and
// replaying it would put the machine in the wrong state. So:
//   * failed gate time-zone commands are dropped and the CURRENT gate state is
//     sent again (forced);
//   * failed "move to group 1" (pass) commands whose pass is no longer active
//     are dropped and the student is sent back to the student group instead;
//   * everything else (reverts, still-valid grants) is re-queued unchanged.
// Returns how many commands it re-queued/replaced.

const db = require("../db");
const { GROUP, TYPES } = require("./zktecoCommands");
const { ensureGateState, queuePassRevert } = require("./gateMachineSync");

async function retryFailedCommands(deviceDbId, now = Date.now()) {
  const nowIso = new Date(now).toISOString();
  let count = 0;

  // 1. stale passes: failed grants without an active pass
  const stale = await db.all(
    `SELECT c.id, (c.payload::jsonb ->> 'studentId')::int AS "studentId"
       FROM device_commands c
      WHERE c."deviceId" = $1 AND c.status = 'failed' AND c.type = $2
        AND c.payload::jsonb ->> 'groupNo' = $3
        AND NOT EXISTS (
          SELECT 1 FROM leave_passes p
           WHERE p."studentId" = (c.payload::jsonb ->> 'studentId')::int
             AND p.status = 'active' AND p."validUntil" > $4)`,
    [deviceDbId, TYPES.USER_GROUP, String(GROUP.ALWAYS), nowIso]
  );
  for (const row of stale) {
    await db.run("DELETE FROM device_commands WHERE id = $1", [row.id]);
    if (row.studentId) await queuePassRevert(row.studentId);
    count++;
  }

  // 2. gate time-zone commands: replace with the current state
  const gate = await db.all(
    `DELETE FROM device_commands WHERE "deviceId" = $1 AND status = 'failed' AND type = $2 RETURNING id`,
    [deviceDbId, TYPES.GROUP_TIMEZONE]
  );
  if (gate.length) {
    await ensureGateState({ force: true, now });
    count += gate.length;
  }

  // 3. the rest: re-queue as they were
  const rest = await db.all(
    `UPDATE device_commands
        SET status = 'pending', attempts = 0, error = NULL, "sentAt" = NULL, "doneAt" = NULL
      WHERE "deviceId" = $1 AND status = 'failed'
      RETURNING id`,
    [deviceDbId]
  );
  return count + rest.length;
}

module.exports = { retryFailedCommands };
