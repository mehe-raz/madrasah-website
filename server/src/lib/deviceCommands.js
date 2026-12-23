// server/src/lib/deviceCommands.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৪ — the device_commands queue (database side).
// Neutral rows only: the machine's own command language lives in
// lib/zktecoCommands.js. Flow:
//   enqueue → (device polls /iclock/getrequest) claimForDevice → 'sent'
//   → (device posts /iclock/devicecmd) ackCommand → 'done' | 'failed'
// A 'sent' command the device never acknowledges is re-sent after
// RESEND_AFTER_MS, and marked 'failed' after MAX_ATTEMPTS tries.
// Must be called inside a tenant context (db.*() is tenant-routed).

const db = require("../db");
const { TYPES, toDeviceCommand, formatCommandLine } = require("./zktecoCommands");
const { connectionState, readSeenMap } = require("./deviceStatus");

const MAX_ATTEMPTS = 3;
const RESEND_AFTER_MS = 2 * 60 * 1000;
const BATCH_SIZE = 5;
// An unlock is only valid while someone is standing there: one the machine did
// not pick up in time is dropped, and one already sent is never sent again.
const UNLOCK_TTL_MS = 45 * 1000;

// Adds one command per active device. `supersede` = { field } removes older
// still-PENDING commands of the same type whose payload[field] is equal (so
// "gate open" then "gate closed" before the machine polled sends only the
// last state). An older one already sent but not yet acknowledged is marked
// 'superseded', so it is never re-sent after the newer one. Returns the
// number of commands queued.
async function enqueueForActiveDevices({ type, payload, supersede }) {
  const devices = await db.all("SELECT id FROM attendance_devices WHERE active = true");
  const now = new Date().toISOString();
  for (const device of devices) {
    if (supersede?.field && payload?.[supersede.field] !== undefined) {
      await db.run(
        `DELETE FROM device_commands
          WHERE "deviceId" = $1 AND status = 'pending' AND type = $2 AND payload::jsonb ->> $3 = $4`,
        [device.id, type, supersede.field, String(payload[supersede.field])]
      );
      await db.run(
        `UPDATE device_commands SET status = 'superseded', "doneAt" = $1
          WHERE "deviceId" = $2 AND status = 'sent' AND type = $3 AND payload::jsonb ->> $4 = $5`,
        [now, device.id, type, supersede.field, String(payload[supersede.field])]
      );
    }
    await db.run(
      `INSERT INTO device_commands ("deviceId", type, payload, status, attempts, "createdAt")
       VALUES ($1, $2, $3, 'pending', 0, $4)`,
      [device.id, type, JSON.stringify(payload || {}), now]
    );
  }
  return devices.length;
}

// "Open the door now" for one device. Returns the command id.
async function enqueueDoorUnlock(deviceId, now = Date.now()) {
  await db.run(`DELETE FROM device_commands WHERE "deviceId" = $1 AND status = 'pending' AND type = $2`, [
    deviceId,
    TYPES.DOOR_UNLOCK,
  ]);
  const row = await db.get(
    `INSERT INTO device_commands ("deviceId", type, payload, status, attempts, "createdAt")
     VALUES ($1, $2, '{}', 'pending', 0, $3) RETURNING id`,
    [deviceId, TYPES.DOOR_UNLOCK, new Date(now).toISOString()]
  );
  return row.id;
}

// Called when the device polls. Returns the reply lines ("C:id:command") for
// the next batch and marks them 'sent'. Commands that cannot be translated
// are failed immediately (they would never succeed).
async function claimForDevice(deviceId, now = Date.now()) {
  const nowIso = new Date(now).toISOString();
  const staleBefore = new Date(now - RESEND_AFTER_MS).toISOString();

  await db.run(
    `UPDATE device_commands SET status = 'failed', "doneAt" = $1, error = 'মেশিন সাড়া দেয়নি'
      WHERE "deviceId" = $2 AND status = 'sent' AND "sentAt" <= $3 AND (attempts >= $4 OR type = $5)`,
    [nowIso, deviceId, staleBefore, MAX_ATTEMPTS, TYPES.DOOR_UNLOCK]
  );
  await db.run(
    `UPDATE device_commands SET status = 'failed', "doneAt" = $1, error = 'সময়মতো মেশিনে পৌঁছায়নি, দরজা খোলা হয়নি'
      WHERE "deviceId" = $2 AND status = 'pending' AND type = $3 AND "createdAt" <= $4`,
    [nowIso, deviceId, TYPES.DOOR_UNLOCK, new Date(now - UNLOCK_TTL_MS).toISOString()]
  );

  const rows = await db.all(
    `WITH due AS (
       SELECT id FROM device_commands
        WHERE "deviceId" = $1
          AND (status = 'pending' OR (status = 'sent' AND "sentAt" <= $2 AND attempts < $3))
        ORDER BY id
        LIMIT $4
        FOR UPDATE SKIP LOCKED
     )
     UPDATE device_commands c
        SET status = 'sent', "sentAt" = $5, attempts = c.attempts + 1
       FROM due
      WHERE c.id = due.id
      RETURNING c.id, c.type, c.payload`,
    [deviceId, staleBefore, MAX_ATTEMPTS, BATCH_SIZE, nowIso]
  );
  rows.sort((a, b) => a.id - b.id);

  const lines = [];
  for (const row of rows) {
    const built = toDeviceCommand(row);
    if (!built.ok) {
      await db.run(
        `UPDATE device_commands SET status = 'failed', "doneAt" = $1, error = $2 WHERE id = $3`,
        [nowIso, built.error, row.id]
      );
      continue;
    }
    lines.push(formatCommandLine(row.id, built.command));
  }
  return lines;
}

// Device's result for one command (Return code from /iclock/devicecmd).
// Only this device's own, not-yet-finished commands can be acknowledged.
async function ackCommand({ deviceId, id, returnCode }) {
  const ok = returnCode >= 0;
  await db.run(
    `UPDATE device_commands SET status = $1, "doneAt" = $2, error = $3
      WHERE id = $4 AND "deviceId" = $5 AND status IN ('sent', 'pending')`,
    [ok ? "done" : "failed", new Date().toISOString(), ok ? null : `মেশিন Return=${returnCode} দিয়েছে`, id, deviceId]
  );
}

// Counts for the warning on the gate screen (ভাগ ৫ shows per-device detail).
async function machineQueueStats() {
  // Door unlocks are one-off: they say nothing about the gate's lasting state.
  const rows = await db.all(
    `SELECT status, COUNT(*)::int AS n FROM device_commands
      WHERE status IN ('pending', 'sent', 'failed') AND type <> $1 GROUP BY status`,
    [TYPES.DOOR_UNLOCK]
  );
  const count = (s) => rows.find((r) => r.status === s)?.n || 0;
  const lastFailed = await db.get(
    `SELECT type, error, "doneAt" FROM device_commands WHERE status = 'failed' AND type <> $1 ORDER BY id DESC LIMIT 1`,
    [TYPES.DOOR_UNLOCK]
  );
  // ভাগ ৫ — is any machine registered, and when did one last contact us?
  const devices = await db.all("SELECT \"deviceId\" FROM attendance_devices WHERE active = true");
  const seen = await readSeenMap();
  let lastSeenAt = null;
  for (const d of devices) {
    const t = seen.get(d.deviceId);
    if (t && (!lastSeenAt || t > lastSeenAt)) lastSeenAt = t;
  }
  return {
    pending: count("pending") + count("sent"),
    failed: count("failed"),
    lastFailed: lastFailed || null,
    devices: devices.length,
    lastSeenAt,
    connection: devices.length ? connectionState(lastSeenAt) : "none",
  };
}

module.exports = {
  MAX_ATTEMPTS,
  RESEND_AFTER_MS,
  UNLOCK_TTL_MS,
  enqueueForActiveDevices,
  enqueueDoorUnlock,
  claimForDevice,
  ackCommand,
  machineQueueStats,
};
