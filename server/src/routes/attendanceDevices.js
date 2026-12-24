// server/src/routes/attendanceDevices.js
// ============================================================================
// Admin-facing device management (docs/ATTENDANCE_DEVICE_PLAN.md, Phase 2)
// ============================================================================
// Mounted inside the normal authenticated /api chain in index.js (unlike
// routes/deviceAttendance.js, which is the device's own public-facing
// endpoint) — an Admin/Hostel Manager adds a device here and gets back its
// generated secretKey once, then hands that to whoever configures the
// hardware bridge/agent (Phase 5). Reuses the existing "attendance"
// permission (config/roles.js) rather than a new permission bucket — same
// role tier that already manages daily attendance.
// ============================================================================

const express = require("express");
const crypto = require("crypto");
const db = require("../db");
const { requirePermission } = require("../middleware/rbac");
const { validate } = require("../middleware/validate");
const {
  attendanceDeviceCreateSchema,
  attendanceDeviceUpdateSchema,
  devicePunchesSchema,
  machineTestNoteSchema,
} = require("../lib/opsSchemas");
const { recordAudit } = require("../lib/auditLog");
const tenantContext = require("../tenantContext");
const registryDb = require("../registryDb");
// docs/GATE_ACCESS_PLAN.md, ভাগ ৫ — per-machine contact/command status.
const { connectionState, readSeenMap } = require("../lib/deviceStatus");
const { retryFailedCommands } = require("../lib/deviceCommandRetry");
const { enqueueDoorUnlock } = require("../lib/deviceCommands");
const { recordDevicePunch } = require("../lib/devicePunch");
const { nearby } = require("../lib/deviceContacts");
const { signMachinePass } = require("../lib/machinePass");
const machineTests = require("../lib/machineTests");
const { clientKey } = require("../lib/clientIp");
const { isRecordedTime } = require("../lib/bdTime");

const { kioskKey } = require("../lib/kioskKey");

const { isClockTime } = require("../lib/kioskWindow");

const router = express.Router();
// Defense-in-depth: don't rely solely on the global rbacMiddleware in
// index.js — same pattern as routes/attendance.js.
router.use(requirePermission("attendance"));

function generateSecret() {
  return crypto.randomBytes(24).toString("hex");
}

// The address a machine must call. The site itself may live on another host
// (Vercel) that does not serve /iclock, so the page cannot guess it. Render sets
// RENDER_EXTERNAL_HOSTNAME by itself; null = the page's own address is right.
function machineServerHost() {
  return process.env.DEVICE_SERVER_HOST || process.env.RENDER_EXTERNAL_HOSTNAME || null;
}

// secretKey deliberately excluded here — only ever returned once, at
// creation (POST /) or on explicit regeneration, same "shown once" pattern
// as an API key. Listing devices never re-exposes an existing secret.
router.get("/", async (req, res) => {
  const rows = await db.all(
    `SELECT id, "deviceId", name, location, active, protocol, "testMode", "createdAt", "kioskHideMeta", "kioskFrom", "kioskTo"
     FROM attendance_devices ORDER BY "createdAt" DESC`
  );

  // ভাগ ৫ — last contact + machine command queue per device.
  const [seen, counts, errors] = await Promise.all([
    readSeenMap(),
    db.all(
      `SELECT "deviceId", status, COUNT(*)::int AS n FROM device_commands
        WHERE status IN ('pending', 'sent', 'failed') AND type <> 'door_unlock' GROUP BY "deviceId", status`
    ),
    db.all(
      `SELECT DISTINCT ON ("deviceId") "deviceId", error FROM device_commands
        WHERE status = 'failed' AND type <> 'door_unlock' ORDER BY "deviceId", id DESC`
    ),
  ]);
  const now = Date.now();
  res.json(
    rows.map((d) => {
      const n = (status) => counts.find((c) => c.deviceId === d.id && c.status === status)?.n || 0;
      const lastSeenAt = seen.get(d.deviceId) || null;
      return {
        ...d,
        lastSeenAt,
        connection: connectionState(lastSeenAt, now),
        pendingCommands: n("pending") + n("sent"),
        failedCommands: n("failed"),
        lastError: errors.find((e) => e.deviceId === d.id)?.error || null,
      };
    })
  );
});

// ── Trying a machine, also in the shop (docs/MACHINE_SHOP_TEST.md) ───────────

// Machines on the asker's own internet that called us and are not registered.
router.get("/nearby", requirePermission("gate"), (req, res) => {
  res.json({ machines: nearby(clientKey(req)), serverHost: machineServerHost() });
});

router.post("/app-pass", requirePermission("gate"), (_req, res) => {
  res.json({ token: signMachinePass() });
});

// Machines tried so far, the most suitable first.
router.get("/machine-tests", requirePermission("gate"), async (_req, res) => {
  res.json(await machineTests.list());
});

router.get("/machine-tests/export", requirePermission("gate"), async (_req, res) => {
  res.json({ text: machineTests.exportText(await machineTests.list(", report")) });
});

router.put("/machine-tests/:id", requirePermission("gate"), validate(machineTestNoteSchema), async (req, res) => {
  const { model, shop, price, note } = req.body;
  const row = await db.get(
    `UPDATE machine_tests SET model = $1, shop = $2, price = $3, note = $4, "updatedAt" = now() WHERE id = $5 RETURNING id`,
    [model, shop, price, note, Number(req.params.id) || 0]
  );
  if (!row) return res.status(404).json({ error: "পরীক্ষাটা খুঁজে পাওয়া যায়নি" });
  res.json({ ok: true });
});

router.delete("/machine-tests/:id", requirePermission("gate"), async (req, res) => {
  const row = await db.get("DELETE FROM machine_tests WHERE id = $1 RETURNING id, model, serial", [Number(req.params.id) || 0]);
  if (!row) return res.status(404).json({ error: "পরীক্ষাটা খুঁজে পাওয়া যায়নি" });
  await recordAudit({
    action: "machineTest.deleted",
    actor: req.user,
    entityType: "machine_tests",
    entityId: row.id,
    label: `মেশিন পরীক্ষা মুছে ফেলা: ${row.model || row.serial || row.id}`,
  });
  res.json({ ok: true });
});

// What a machine has sent lately: polled while somebody is trying it.
router.get("/:id/recent", requirePermission("gate"), async (req, res) => {
  const id = Number(req.params.id);
  const device = Number.isInteger(id) && (await db.get('SELECT "deviceId" FROM attendance_devices WHERE id = $1', [id]));
  if (!device) return res.status(404).json({ error: "ডিভাইস খুঁজে পাওয়া যায়নি" });
  const [seen, punches] = await Promise.all([
    readSeenMap(),
    db.all(
      `SELECT l.id, l."punchAt", l."receivedAt", l.identifier, COALESCE(s.name, st.name) AS name
         FROM attendance_logs l
         LEFT JOIN students s ON s.id = l."studentId"
         LEFT JOIN staff st ON st.id = l."staffId"
        WHERE l."deviceId" = $1 ORDER BY l.id DESC LIMIT 10`,
      [id]
    ),
  ]);
  const lastSeenAt = seen.get(device.deviceId) || null;
  res.json({ lastSeenAt, connection: connectionState(lastSeenAt), punches });
});

router.post("/:id/punches", requirePermission("gate"), validate(devicePunchesSchema), async (req, res) => {
  const device = await db.get("SELECT * FROM attendance_devices WHERE id = $1 AND active = true", [Number(req.params.id) || 0]);
  if (!device) return res.status(404).json({ error: "ডিভাইস খুঁজে পাওয়া যায়নি" });
  const { type, punches } = req.body;
  const count = { saved: 0, unknown: 0, skipped: 0 };
  for (const { identifier, punchedAt } of punches) {
    // Without a usable time an old punch would count as one of right now.
    if (punchedAt !== undefined && !isRecordedTime(punchedAt)) {
      count.skipped++;
      continue;
    }
    const result = await recordDevicePunch({ device, identifier, identifierType: type, punchedAt, logUnknown: punchedAt === undefined });
    count[result.matched || result.test ? "saved" : "unknown"]++;
  }
  await recordAudit({
    action: "attendanceDevice.punchesAdded",
    actor: req.user,
    entityType: "attendance_devices",
    entityId: device.id,
    label: `পাতা থেকে হাজিরা যোগ: ${device.name || device.deviceId}`,
    details: count,
  });
  res.json(count);
});

// ভাগ ৫ — the latest machine commands for one device (newest first).
router.get("/:id/commands", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "অবৈধ আইডি" });
  const rows = await db.all(
    `SELECT id, type, status, attempts, "createdAt", "sentAt", "doneAt", error
       FROM device_commands WHERE "deviceId" = $1 ORDER BY id DESC LIMIT 30`,
    [id]
  );
  res.json(rows);
});

// ভাগ ৫ — "আবার পাঠান". Admin/Super Admin only (permission "gate"): it can
// change who is let through the gate. See lib/deviceCommandRetry.js for why a
// failed command is replaced by the current state rather than replayed.
router.post("/:id/commands/retry", requirePermission("gate"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "অবৈধ আইডি" });
  const device = await db.get(`SELECT id, "deviceId" FROM attendance_devices WHERE id = $1`, [id]);
  if (!device) return res.status(404).json({ error: "ডিভাইস খুঁজে পাওয়া যায়নি" });

  const retried = await retryFailedCommands(device.id);
  await recordAudit({
    action: "attendanceDevice.commandsRetried",
    actor: req.user,
    entityType: "attendance_devices",
    entityId: device.id,
    label: `ব্যর্থ নির্দেশ আবার পাঠানো: ${device.deviceId} (${retried}টি)`,
  });
  res.json({ ok: true, retried });
});

// Open the door once, from the phone. Refused unless the machine is in contact:
// the command must reach it within seconds or not at all.
router.post("/:id/unlock", requirePermission("gate"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "অবৈধ আইডি" });
  const device = await db.get(
    `SELECT id, "deviceId", name FROM attendance_devices WHERE id = $1 AND active = true AND protocol = 'push_adms'`,
    [id]
  );
  if (!device) return res.status(404).json({ error: "চালু কোনো Push/ADMS মেশিন পাওয়া যায়নি" });
  const lastSeenAt = (await readSeenMap()).get(device.deviceId) || null;
  if (connectionState(lastSeenAt) !== "online") {
    return res.status(409).json({ error: "মেশিনের সাথে এখন যোগাযোগ নেই, তাই দরজা খোলা যাচ্ছে না" });
  }

  const commandId = await enqueueDoorUnlock(device.id);
  await recordAudit({
    action: "attendanceDevice.doorUnlocked",
    actor: req.user,
    entityType: "attendance_devices",
    entityId: device.id,
    label: `দরজা খোলার নির্দেশ: ${device.name || device.deviceId}`,
  });
  res.json({ ok: true, commandId });
});

// docs/ATTENDANCE_DEVICE_SELFSERVICE_PLAN.md, Phase 2C — staff-
// authenticated (this router's "attendance" permission, applied above),
// deliberately separate from the public GET /device/latest-punch/:deviceId
// in routes/deviceAttendance.js. That kiosk-facing endpoint never exposes
// a raw fingerprintId/cardUid (only matched student info), so a random
// kiosk poller can't "listen in" on another student's scan; this one does
// expose it, but only to an authenticated staff member with the
// "attendance" permission, for the student-enrollment flow in
// Students.tsx (Phase 2B's fingerprintId/cardUid fields). Uses the
// numeric attendance_devices.id, same as PUT/regenerate-secret above (not
// the string deviceId, which is what deviceAttendance.js's public
// endpoints key on).
router.get("/:id/latest-scan", async (req, res) => {
  const log = await db.get(
    `SELECT "punchAt", identifier
     FROM attendance_logs
     WHERE "deviceId" = $1
     ORDER BY "punchAt" DESC
     LIMIT 1`,
    [req.params.id]
  );
  if (!log) return res.json({ punchAt: null, identifier: null });
  res.json({ punchAt: log.punchAt, identifier: log.identifier });
});

// A new nonce cancels older links, and clearing the token disconnects the
// paired tablet. The machine's secret key is not touched.
async function resetKiosk(id) {
  return db.get(
    `UPDATE attendance_devices SET "kioskNonce" = $1, "kioskTokenHash" = NULL WHERE id = $2
     RETURNING "deviceId", "secretKey", "kioskNonce"`,
    [crypto.randomBytes(8).toString("hex"), Number(id)]
  );
}

async function auditKiosk(req, action, label) {
  await recordAudit({ action, actor: req.user, entityType: "attendanceDevice", entityId: Number(req.params.id), label });
}

router.post("/:id/kiosk-link", requirePermission("gate"), async (req, res) => {
  const device = await resetKiosk(req.params.id);
  if (!device) return res.status(404).json({ error: "ডিভাইস খুঁজে পাওয়া যায়নি" });
  await auditKiosk(req, "attendanceDevice.kioskLinked", `New kiosk link for ${device.deviceId}`);
  res.json({ path: `/kiosk/${encodeURIComponent(device.deviceId)}#key=${kioskKey(device.secretKey, device.kioskNonce)}` });
});

router.post("/:id/kiosk-revoke", requirePermission("gate"), async (req, res) => {
  const device = await resetKiosk(req.params.id);
  if (!device) return res.status(404).json({ error: "ডিভাইস খুঁজে পাওয়া যায়নি" });
  await auditKiosk(req, "attendanceDevice.kioskRevoked", `Kiosk access revoked for ${device.deviceId}`);
  res.json({ ok: true });
});

router.put("/:id/kiosk-options", requirePermission("gate"), async (req, res) => {
  const { hideMeta, from = "", to = "" } = req.body || {};
  const timesOk = (from === "" && to === "") || (isClockTime(from) && isClockTime(to));
  if (typeof hideMeta !== "boolean" || !timesOk) {
    return res.status(400).json({ error: "শুরু ও শেষ দুটো সময়ই দিন, অথবা দুটোই খালি রাখুন" });
  }
  const row = await db.get(
    `UPDATE attendance_devices SET "kioskHideMeta" = $1, "kioskFrom" = $2, "kioskTo" = $3 WHERE id = $4 RETURNING id`,
    [hideMeta, from, to, Number(req.params.id)]
  );
  if (!row) return res.status(404).json({ error: "ডিভাইস খুঁজে পাওয়া যায়নি" });
  await auditKiosk(req, "attendanceDevice.kioskOptions", `Kiosk options changed (${from || "always"} ${to})`);
  res.json({ ok: true });
});

router.post("/", requirePermission("gate"), validate(attendanceDeviceCreateSchema), async (req, res) => {
  const { deviceId, name, location, protocol, testMode } = req.body;
  const secretKey = generateSecret();

  let row;
  try {
    row = await db.get(
      `INSERT INTO attendance_devices ("deviceId", "secretKey", name, location, active, protocol, "createdAt", "testMode")
       VALUES ($1, $2, $3, $4, true, $5, $6, $7)
       RETURNING id, "deviceId", name, location, active, protocol, "createdAt", "testMode"`,
      [deviceId, secretKey, name, location, protocol, new Date().toISOString(), testMode]
    );
  } catch (err) {
    // attendance_devices_device_id_unique (Phase 1 schema) — same
    // "translate the DB's own uniqueness error into a clean 409" pattern
    // used for payments_receipt_unique elsewhere in this codebase.
    if (err.code === "23505") {
      return res.status(409).json({ error: "এই ডিভাইস আইডি ইতিমধ্যে ব্যবহৃত হচ্ছে" });
    }
    throw err;
  }

  // docs/ATTENDANCE_DEVICE_CENTRALIZED_INGESTION_PLAN.md, Phase 1 — also
  // register this deviceId in the cross-tenant global registry, so a
  // bridge-free Push/ADMS request (which only carries a raw deviceId, no
  // subdomain to resolve the tenant from) can later be routed back to this
  // institution/schema. Only applies in multi-tenant mode — single-tenant
  // deployments have no institution to register against (same "no
  // institution in context -> skip" reasoning as middleware/planGate.js).
  const institution = tenantContext.get()?.institution;
  if (institution) {
    try {
      await registryDb.registerDevice({
        deviceId: row.deviceId,
        institutionId: institution.id,
        schemaName: institution.schema_name,
        secretOrCommKey: secretKey,
        protocol: row.protocol,
      });
    } catch (err) {
      // deviceId is globally unique in the registry (stricter than the
      // per-tenant unique index this tenant-side insert just satisfied) —
      // roll back the tenant-side row so the two stores never disagree
      // about whether this deviceId exists here.
      await db.run(`DELETE FROM attendance_devices WHERE id = $1`, [row.id]);
      if (err.status === 409) {
        return res.status(409).json({ error: err.message });
      }
      throw err;
    }
  }

  await recordAudit({
    action: "attendanceDevice.created",
    actor: req.user,
    entityType: "attendance_devices",
    entityId: row.id,
    label: `নতুন হাজিরা ডিভাইস যোগ: ${row.deviceId}`,
  });

  res.status(201).json({ ...row, secretKey, serverHost: machineServerHost() });
});

router.put("/:id", requirePermission("gate"), validate(attendanceDeviceUpdateSchema), async (req, res) => {
  const { name, location, active, testMode } = req.body;
  const row = await db.get(
    `UPDATE attendance_devices
     SET name = COALESCE($1, name),
         location = COALESCE($2, location),
         active = COALESCE($3, active),
         "testMode" = COALESCE($5, "testMode")
     WHERE id = $4
     RETURNING id, "deviceId", name, location, active, protocol, "testMode"`,
    [name ?? null, location ?? null, active ?? null, req.params.id, testMode ?? null]
  );
  if (!row) return res.status(404).json({ error: "ডিভাইস খুঁজে পাওয়া যায়নি" });

  // Keep the global registry's active flag in sync (Phase 1) — a
  // deactivated device must stop being routable via deviceId lookup too.
  // No-op if this device was never registered globally (see
  // registryDb.updateDeviceRegistryActive's comment).
  if (tenantContext.get()?.institution && active !== undefined && active !== null) {
    await registryDb.updateDeviceRegistryActive(row.deviceId, row.active);
  }

  res.json(row);
});

router.post("/:id/regenerate-secret", requirePermission("gate"), async (req, res) => {
  const secretKey = generateSecret();
  const row = await db.get(
    `UPDATE attendance_devices SET "secretKey" = $1, "kioskTokenHash" = NULL WHERE id = $2
     RETURNING id, "deviceId"`,
    [secretKey, req.params.id]
  );
  if (!row) return res.status(404).json({ error: "ডিভাইস খুঁজে পাওয়া যায়নি" });

  // Same sync reasoning as PUT above — the global registry's
  // secret_or_comm_key must match the tenant-side secretKey it mirrors.
  if (tenantContext.get()?.institution) {
    await registryDb.updateDeviceRegistrySecret(row.deviceId, secretKey);
  }

  await recordAudit({
    action: "attendanceDevice.secretRegenerated",
    actor: req.user,
    entityType: "attendance_devices",
    entityId: row.id,
    label: `ডিভাইস সিক্রেট রিজেনারেট: ${row.deviceId}`,
  });

  res.json({ id: row.id, deviceId: row.deviceId, secretKey, serverHost: machineServerHost() });
});

module.exports = router;
