// server/src/lib/deviceCommandRetry.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৫ — "আবার পাঠান" for failed machine commands.
// A failed command is NOT simply re-queued as it was: it may be stale by now
// (a gate "open" from yesterday, a leave-pass grant whose pass has ended), and
// replaying it would put the machine in the wrong state. So:
//   * failed gate time-zone commands are dropped and the CURRENT gate state is
//     sent again (forced);
//   * failed group moves (pass, block, allow) are dropped and each person is
//     sent the group they belong in NOW;
//   * a failed door unlock is never repeated (nobody is waiting there now);
//   * everything else is re-queued unchanged.
// Returns how many commands it re-queued/replaced.

const db = require("../db");
const { TYPES } = require("./zktecoCommands");
const { ensureGateState, syncPersonGroup } = require("./gateMachineSync");

async function retryFailedCommands(deviceDbId, now = Date.now()) {
  let count = 0;

  // 1. group moves: replace with each person's current group
  const moves = await db.all(
    `DELETE FROM device_commands WHERE "deviceId" = $1 AND status = 'failed' AND type = $2 RETURNING payload`,
    [deviceDbId, TYPES.USER_GROUP]
  );
  const people = new Map();
  for (const { payload } of moves) {
    const { studentId, staffId } = JSON.parse(payload);
    if (studentId) people.set(`student:${studentId}`, ["student", studentId]);
    else if (staffId) people.set(`staff:${staffId}`, ["staff", staffId]);
  }
  for (const [personType, personId] of people.values()) {
    await syncPersonGroup(personType, personId, now);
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
      WHERE "deviceId" = $1 AND status = 'failed' AND type <> $2
      RETURNING id`,
    [deviceDbId, TYPES.DOOR_UNLOCK]
  );
  return count + rest.length;
}

module.exports = { retryFailedCommands };
