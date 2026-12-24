// server/src/routes/cameras.js
//
// docs/CCTV_INTEGRATION_PLAN.md, Phase 2 — Admin-facing camera bridge +
// camera management CRUD. Mounted at /api/cameras in index.js.
//
// Route layout:
//   Bridges (the local machine running Frigate/MediaMTX):
//     GET    /bridges              — list all bridges
//     POST   /bridges              — add a bridge (returns secretKey once)
//     PATCH  /bridges/:id          — update name/location/active
//     POST   /bridges/:id/regen-key — regenerate secretKey (shown once)
//   Cameras (individual RTSP sources on a bridge):
//     GET    /                     — list all cameras
//     POST   /                     — add a camera
//     PATCH  /:id                  — update camera fields / active toggle
//     POST   /:id/turn             — move an Imou camera one step
//     GET    /:id/app-token        — the same, for the Android app's camera screen
//     POST   /:id/siren            — sound or stop an Imou camera's siren
//   The institution's own device as the camera server (lib/cameraHosts.js):
//     GET    /own                  — which devices serve now
//     POST   /own/token            — makes the asking device one of them
//     POST   /:id/own/ready        — can one of them show this camera
//     POST   /:id/own              — a viewer's offer; the device's answer
//   Siren alarms (rung by cameraAlarmScheduler.js):
//     GET, POST /alarms · PUT, DELETE /alarms/:id
//     GET    /alarm-plan           — alarms + holidays, for the Windows program
//     GET, POST /alarm-sounds · DELETE /alarm-sounds/:id · GET /alarm-sounds/:key/file
//     GET    /:id/own-sound        — can this camera play sounds of our own
//     POST   /:id/say              — our own sound through its loudspeaker, over the internet
//     POST   /:id/loudest          — its loudspeaker's volume to the highest
//   Imou account (cameras straight from the Imou cloud, docs/CAMERA_GUIDE.md):
//     GET    /imou                 — is an account connected (never the secret)
//     PUT    /imou                 — check App ID + App Secret, then save
//     DELETE /imou                 — forget the account
//     GET    /imou/usage           — free video used this month, as counted here
//     GET    /imou/devices         — cameras in that account, to pick from
//
// No hard DELETE on either resource — active toggle only. camera_events rows
// reference cameras which reference bridges; hard-deleting either would
// orphan history rows silently. If a genuine delete need arises later, add
// it as a separate task.
//
// secretKey is generated server-side (48 hex chars, same as
// attendanceDevices.js) and returned ONLY at creation or explicit regen —
// never re-exposed by GET. Whoever sets up the bridge machine copies it
// into the bridge's .env once.

const express = require("express");
const crypto = require("crypto");
const db = require("../db");
const { requirePermission } = require("../middleware/rbac");
const { validate } = require("../middleware/validate");
const { recordAudit } = require("../lib/auditLog");
const {
  cameraBridgeCreateSchema,
  cameraBridgeUpdateSchema,
  cameraCreateSchema,
  cameraUpdateSchema,
  cameraTurnSchema,
  cameraOwnSchema,
  cameraSirenSchema,
  cameraSaySchema,
  cameraAlarmSchema,
  alarmSoundSchema,
  imouAccountSchema,
} = require("../lib/cameraSchemas");
const { STREAM_TOKEN_TTL, signStreamToken, mediaLink } = require("../lib/cameraStreamAuth");
const { imouAccount, sealSecret, openSecret } = require("../lib/imouAccount");
const { ring, mix, stop } = require("../lib/cameraAlarms");
const { canPlay, soundLink, upload } = require("../lib/cameraSounds");
const { MAX_SOUNDS, lengthOf, soundFile } = require("../lib/alarmTones");
const { normalizeSchedule } = require("../lib/gateRules");
const { refresh: refreshAlarms } = require("../cameraAlarmScheduler");
const imou = require("../lib/imouCloud");
const cameraHosts = require("../lib/cameraHosts");
const { speak, hush } = require("../lib/imouTalk");
const { readUsage } = require("../lib/imouUsage");

const router = express.Router();
// Defense-in-depth: don't rely solely on the global rbacMiddleware in index.js
// — same pattern as routes/staff.js, routes/shifts.js.
router.use(requirePermission("cameras"));

// ── Helpers ──────────────────────────────────────────────────────────────────

function generateSecret() {
  // 48 hex chars — same length as attendanceDevices.js (randomBytes(24))
  return crypto.randomBytes(24).toString("hex");
}

// Columns returned from camera_bridges on every list/detail call.
// secretKey intentionally excluded — only returned at creation or regen.
// tunnelUrl IS included here (Phase 4) — unlike secretKey it isn't a
// credential by itself (viewing it needs the same "cameras" permission as
// everything else in this router), just the address the stream-url route
// below reads to build a proxied link.
const BRIDGE_COLS =
  'id, "deviceId", name, location, "tunnelUrl", active, "createdAt"';

// Columns returned from cameras on every list/detail call.
const CAMERA_COLS =
  'id, name, location, source, "bridgeDeviceId", "streamPath", "imouDeviceId", "imouChannelId", active, "createdAt"';

// Check that a bridgeDeviceId actually points at an active bridge row
// before saving a camera — surfaces as a clean 400 instead of an FK
// violation 500. Same "check first" pattern as assertUserExists in staff.js.
async function assertBridgeExists(bridgeDeviceId) {
  const bridge = await db.get(
    `SELECT id FROM camera_bridges WHERE "deviceId" = $1`,
    [bridgeDeviceId]
  );
  if (!bridge) {
    const err = new Error(
      "নির্বাচিত camera bridge পাওয়া যায়নি — আগে একটা bridge যোগ করুন"
    );
    err.status = 400;
    throw err;
  }
}

// ── Imou account ─────────────────────────────────────────────────────────────

// Shorter than the link itself: Imou's free video data is small.
const IMOU_STOP_AFTER = 5 * 60;

// Imou's own problems (offline camera, wrong secret, quota) are shown as they are.
const withImou = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (e) {
    if (!(e instanceof imou.ImouError)) throw e;
    res.status(400).json({ error: e.message });
  }
};

router.get("/imou", async (req, res) => {
  const row = await db.get('SELECT "appId", "secretEnc" FROM imou_account WHERE id = 1');
  res.json({ connected: Boolean(openSecret(row)), appId: row?.appId || "" });
});

router.put(
  "/imou",
  validate(imouAccountSchema),
  withImou(async (req, res) => {
    const { appId, appSecret } = req.body;
    const region = await imou.findRegion(appId, appSecret);
    await db.run(
      `INSERT INTO imou_account (id, "appId", "secretEnc", region, "updatedAt") VALUES (1, $1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET "appId" = excluded."appId", "secretEnc" = excluded."secretEnc",
         region = excluded.region, "updatedAt" = excluded."updatedAt"`,
      [appId, sealSecret(appSecret), region, new Date().toISOString()]
    );
    await recordAudit({
      action: "imou_account.connected",
      actor: req.user,
      entityType: "imou_account",
      entityId: 1,
      label: "Imou অ্যাকাউন্ট যুক্ত করা হয়েছে",
      details: { region },
    });
    res.json({ connected: true, appId });
  })
);

router.delete("/imou", async (req, res) => {
  await db.run("DELETE FROM imou_account WHERE id = 1");
  await recordAudit({
    action: "imou_account.disconnected",
    actor: req.user,
    entityType: "imou_account",
    entityId: 1,
    label: "Imou অ্যাকাউন্ট বিচ্ছিন্ন করা হয়েছে",
    details: {},
  });
  res.json({ connected: false, appId: "" });
});

router.get("/imou/usage", async (req, res) => {
  res.json(await readUsage());
});

router.get(
  "/imou/devices",
  withImou(async (req, res) => {
    res.json(await imou.listDevices(await imouAccount()));
  })
);

// ── Siren alarms ─────────────────────────────────────────────────────────────

const imouCamera = (id) =>
  db.get(
    `SELECT id, name, "imouDeviceId", "imouChannelId" FROM cameras WHERE id = $1 AND active = true AND source = 'imou'`,
    [Number(id)]
  );

const alarmDetails = (a) => ({ atTime: a.atTime, days: a.days, seconds: a.seconds, sound: a.sound, playOn: a.playOn, active: a.active, collect: a.collect });

/** Sends an alarm's sound to the camera beforehand, so that it rings on time. */
async function sendAhead(alarm) {
  if (!alarm.sound || !["camera", "both"].includes(alarm.playOn) || !alarm.active) return;
  const camera = await imouCamera(alarm.cameraId);
  const account = camera && (await imouAccount().catch(() => null));
  if (!account) return;
  const own = { key: alarm.sound, link: soundLink(alarm.sound) };
  // Not waited for: the camera needs some seconds to fetch it.
  void canPlay(account, camera.imouDeviceId)
    .then((can) => can && upload(account, camera.imouDeviceId, own))
    .catch((e) => console.error("[camera-alarm] sound not sent ahead:", e.message));
}

router.get("/alarm-plan", async (_req, res) => {
  const schedule = await db.get("SELECT value FROM settings WHERE key = 'gateSchedule'");
  res.json({
    alarms: await db.all(
      `SELECT a.*, c."imouDeviceId", c."imouChannelId" FROM camera_alarms a
       LEFT JOIN cameras c ON c.id = a."cameraId" AND c.active = true AND c.source = 'imou' ORDER BY a.id`
    ),
    holidays: normalizeSchedule(schedule?.value).holidays,
  });
});

router.get("/alarm-sounds", async (_req, res) => {
  res.json(await db.all("SELECT id, name, seconds FROM alarm_sounds ORDER BY id"));
});

router.get("/alarm-sounds/:key/file", async (req, res) => {
  const { key } = req.params;
  const file = /^(siren|bell|chime|beep|s[1-9]\d{0,8})$/.test(key) ? await soundFile(key) : null;
  if (!file) return res.status(404).json({ error: "আওয়াজটা পাওয়া যায়নি" });
  res.type("audio/wav").set("Cache-Control", "private, max-age=86400").send(file);
});

router.post("/alarm-sounds", validate(alarmSoundSchema), async (req, res) => {
  const bytes = Buffer.from(req.body.data, "base64");
  const seconds = lengthOf(bytes);
  if (!seconds) return res.status(400).json({ error: "আওয়াজটা পড়া যায়নি, বা ২০ সেকেন্ডের বেশি" });
  const row = await db.get(
    `INSERT INTO alarm_sounds (name, data, seconds, "createdAt")
     SELECT $1, $2, $3, $4 WHERE (SELECT count(*) FROM alarm_sounds) < $5 RETURNING id, name, seconds`,
    [req.body.name, bytes.toString("base64"), Math.ceil(seconds), new Date().toISOString(), MAX_SOUNDS]
  );
  if (!row) return res.status(409).json({ error: `সর্বোচ্চ ${MAX_SOUNDS}টা আওয়াজ রাখা যায়। আগে একটা মুছুন` });
  await recordAudit({ action: "alarm_sound.created", actor: req.user, entityType: "alarm_sound", entityId: row.id, label: `অ্যালার্মের আওয়াজ যোগ: ${row.name}`, details: { seconds: row.seconds } });
  res.status(201).json(row);
});

router.delete("/alarm-sounds/:id", async (req, res) => {
  const id = Number(req.params.id) || 0;
  const user = await db.get("SELECT \"atTime\" FROM camera_alarms WHERE sound = $1 LIMIT 1", [`s${id}`]);
  if (user) return res.status(409).json({ error: `${user.atTime}-এর অ্যালার্মে এই আওয়াজ দেওয়া আছে। আগে সেটা বদলান` });
  const row = await db.get("DELETE FROM alarm_sounds WHERE id = $1 RETURNING id, name", [id]);
  if (!row) return res.status(404).json({ error: "আওয়াজটা পাওয়া যায়নি" });
  await recordAudit({ action: "alarm_sound.deleted", actor: req.user, entityType: "alarm_sound", entityId: id, label: `অ্যালার্মের আওয়াজ মোছা: ${row.name}`, details: {} });
  res.json({ ok: true });
});

router.get("/alarms", async (_req, res) => {
  res.json(await db.all('SELECT * FROM camera_alarms ORDER BY "atTime", id'));
});

const SAY_WAIT_MS = 25_000;
const ALARM_FIELDS = ["cameraId", "name", "atTime", "days", "seconds", "sound", "playOn", "skipHolidays", "pauseFrom", "pauseTo", "active", "collect", "collectMinutes", "collectCameraId", "sirenFirst", "rounds"];

router.post("/alarms", validate(cameraAlarmSchema), async (req, res) => {
  if (!(await imouCamera(req.body.cameraId))) return res.status(400).json({ error: "Imou ক্যামেরা বেছে নিন" });
  const row = await db.get(
    `INSERT INTO camera_alarms (${ALARM_FIELDS.map((f) => `"${f}"`).join(", ")}, "createdAt")
     VALUES (${ALARM_FIELDS.map((_, i) => `$${i + 1}`).join(", ")}, $${ALARM_FIELDS.length + 1}) RETURNING *`,
    [...ALARM_FIELDS.map((f) => req.body[f]), new Date().toISOString()]
  );
  await refreshAlarms();
  await sendAhead(row);
  await recordAudit({
    action: "camera_alarm.created",
    actor: req.user,
    entityType: "camera_alarm",
    entityId: row.id,
    label: `সাইরেনের অ্যালার্ম যোগ: ${row.atTime} ${row.name}`.trim(),
    details: alarmDetails(row),
  });
  res.status(201).json(row);
});

router.put("/alarms/:id", validate(cameraAlarmSchema), async (req, res) => {
  if (!(await imouCamera(req.body.cameraId))) return res.status(400).json({ error: "Imou ক্যামেরা বেছে নিন" });
  const row = await db.get(
    `UPDATE camera_alarms SET ${ALARM_FIELDS.map((f, i) => `"${f}" = $${i + 2}`).join(", ")} WHERE id = $1 RETURNING *`,
    [Number(req.params.id), ...ALARM_FIELDS.map((f) => req.body[f])]
  );
  if (!row) return res.status(404).json({ error: "অ্যালার্ম পাওয়া যায়নি" });
  await refreshAlarms();
  await sendAhead(row);
  await recordAudit({
    action: "camera_alarm.updated",
    actor: req.user,
    entityType: "camera_alarm",
    entityId: row.id,
    label: `সাইরেনের অ্যালার্ম আপডেট: ${row.atTime} ${row.name}`.trim(),
    details: alarmDetails(row),
  });
  res.json(row);
});

router.delete("/alarms/:id", async (req, res) => {
  const row = await db.get("DELETE FROM camera_alarms WHERE id = $1 RETURNING *", [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: "অ্যালার্ম পাওয়া যায়নি" });
  await refreshAlarms();
  await recordAudit({
    action: "camera_alarm.deleted",
    actor: req.user,
    entityType: "camera_alarm",
    entityId: row.id,
    label: `সাইরেনের অ্যালার্ম মোছা: ${row.atTime} ${row.name}`.trim(),
    details: alarmDetails(row),
  });
  res.json({ ok: true });
});

router.post("/:id/siren", validate(cameraSirenSchema), withImou(async (req, res) => {
  const camera = await imouCamera(req.params.id);
  if (!camera) return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  const account = await imouAccount();
  const where = [account, camera.imouDeviceId, camera.imouChannelId || "0"];
  const { sound } = req.body;
  const note = await (req.body.on ? ring(...where, req.body.seconds, sound ? { key: sound, link: soundLink(sound) } : null) : (hush(...where), stop(...where)));
  await recordAudit({
    action: req.body.on ? "camera_siren.on" : "camera_siren.off",
    actor: req.user,
    entityType: "camera",
    entityId: camera.id,
    label: `সাইরেন ${req.body.on ? "বাজানো" : "থামানো"} হয়েছে: ${camera.name}`,
    details: req.body.on ? { seconds: req.body.seconds, sound } : {},
  });
  res.json({ ok: true, note: note || "" });
}));

router.post("/:id/say", validate(cameraSaySchema), withImou(async (req, res) => {
  const camera = await imouCamera(req.params.id);
  if (!camera) return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  const wav = await soundFile(req.body.sound);
  if (!wav) return res.status(404).json({ error: "আওয়াজটা পাওয়া যায়নি" });
  const where = [await imouAccount(), camera.imouDeviceId, camera.imouChannelId || "0"];
  let note = "";
  if (req.body.sirenFirst) {
    // Answers when our sound begins, so that the page can say why it did not.
    note = await new Promise((resolve, reject) => {
      mix(...where, wav, { ...req.body, onSpeak: () => resolve("") }).then(resolve, reject);
      setTimeout(() => resolve(""), SAY_WAIT_MS).unref();
    });
  } else {
    const { done } = await speak(...where, wav, req.body.seconds);
    done.catch((e) => console.error("[camera-say]", e.message));
  }
  await recordAudit({
    action: "camera_say",
    actor: req.user,
    entityType: "camera",
    entityId: camera.id,
    label: `ক্যামেরায় আওয়াজ বাজানো হয়েছে: ${camera.name}`,
    details: req.body,
  });
  res.json({ ok: true, note });
}));

router.get("/:id/own-sound", withImou(async (req, res) => {
  const camera = await imouCamera(req.params.id);
  if (!camera) return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  res.json({ can: await canPlay(await imouAccount(), camera.imouDeviceId) });
}));

router.post("/:id/loudest", withImou(async (req, res) => {
  const camera = await imouCamera(req.params.id);
  if (!camera) return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  const done = await imou.loudest(await imouAccount(), camera.imouDeviceId);
  if (done) {
    await recordAudit({
      action: "camera_volume.loudest",
      actor: req.user,
      entityType: "camera",
      entityId: camera.id,
      label: `ক্যামেরার স্পিকার ফুল করা হয়েছে: ${camera.name}`,
    });
  }
  res.json({ done });
}));

// ── Camera Bridge routes ──────────────────────────────────────────────────────

// GET /bridges — list all bridges (secretKey never included)
router.get("/bridges", async (req, res) => {
  const rows = await db.all(
    `SELECT ${BRIDGE_COLS} FROM camera_bridges ORDER BY "createdAt" DESC`
  );
  res.json(rows);
});

// POST /bridges — create a new bridge; secretKey returned once here only
router.post("/bridges", validate(cameraBridgeCreateSchema), async (req, res) => {
  const { deviceId, name, location, tunnelUrl } = req.body;
  const secretKey = generateSecret();

  let row;
  try {
    row = await db.get(
      `INSERT INTO camera_bridges ("deviceId", "secretKey", name, location, "tunnelUrl", active, "createdAt")
       VALUES ($1, $2, $3, $4, $5, true, $6)
       RETURNING ${BRIDGE_COLS}`,
      [deviceId, secretKey, name, location || "", tunnelUrl || "", new Date().toISOString()]
    );
  } catch (e) {
    // Unique violation on deviceId
    if (e.message && e.message.includes("unique")) {
      return res
        .status(409)
        .json({ error: `ডিভাইস আইডি "${deviceId}" ইতিমধ্যে ব্যবহৃত হচ্ছে` });
    }
    throw e;
  }

  await recordAudit({
    action: "camera_bridge.created",
    actor: req.user,
    entityType: "camera_bridge",
    entityId: row.id,
    label: `নতুন camera bridge যোগ: ${row.deviceId} (${row.name})`,
    details: { deviceId: row.deviceId, location: row.location },
  });

  // Return row + secretKey together — this is the only time the caller
  // sees secretKey. Same pattern as attendanceDevices.js POST.
  res.status(201).json({ ...row, secretKey });
});

// PATCH /bridges/:id — update name, location, or active toggle
router.patch(
  "/bridges/:id",
  validate(cameraBridgeUpdateSchema),
  async (req, res) => {
    const id = Number(req.params.id);
    const existing = await db.get(
      "SELECT * FROM camera_bridges WHERE id = $1",
      [id]
    );
    if (!existing) {
      return res.status(404).json({ error: "Camera bridge পাওয়া যায়নি" });
    }

    const { name, location, active, tunnelUrl } = req.body;
    const sets = [];
    const params = [];
    function set(col, value) {
      params.push(value);
      sets.push(`${col} = $${params.length}`);
    }

    if (name !== undefined) set("name", name);
    if (location !== undefined) set("location", location);
    if (active !== undefined) set("active", active);
    if (tunnelUrl !== undefined) set('"tunnelUrl"', tunnelUrl);

    if (sets.length > 0) {
      params.push(id);
      await db.run(
        `UPDATE camera_bridges SET ${sets.join(", ")} WHERE id = $${params.length}`,
        params
      );
    }

    const row = await db.get(
      `SELECT ${BRIDGE_COLS} FROM camera_bridges WHERE id = $1`,
      [id]
    );
    await recordAudit({
      action: "camera_bridge.updated",
      actor: req.user,
      entityType: "camera_bridge",
      entityId: id,
      label: `Camera bridge আপডেট: ${row.deviceId}`,
      details: { fields: Object.keys(req.body) },
    });
    res.json(row);
  }
);

// POST /bridges/:id/regen-key — regenerate secretKey; returned once here only.
// Useful if the bridge machine is compromised or the key is lost. Same
// "explicit regen" pattern as attendanceDevices.js.
router.post("/bridges/:id/regen-key", async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.get(
    `SELECT id, "deviceId" FROM camera_bridges WHERE id = $1`,
    [id]
  );
  if (!existing) {
    return res.status(404).json({ error: "Camera bridge পাওয়া যায়নি" });
  }

  const secretKey = generateSecret();
  await db.run(
    `UPDATE camera_bridges SET "secretKey" = $1 WHERE id = $2`,
    [secretKey, id]
  );

  await recordAudit({
    action: "camera_bridge.key_regenerated",
    actor: req.user,
    entityType: "camera_bridge",
    entityId: id,
    label: `Camera bridge secretKey পুনরায় তৈরি: ${existing.deviceId}`,
    details: {},
  });

  res.json({ id, deviceId: existing.deviceId, secretKey });
});

// ── Camera routes ─────────────────────────────────────────────────────────────

// GET / — list all cameras (optionally filtered by bridgeDeviceId)
router.get("/", async (req, res) => {
  const { bridgeDeviceId } = req.query;
  let sql = `SELECT ${CAMERA_COLS} FROM cameras`;
  const params = [];

  if (bridgeDeviceId) {
    params.push(bridgeDeviceId);
    sql += ` WHERE "bridgeDeviceId" = $1`;
  }

  sql += ` ORDER BY "createdAt" DESC`;
  const rows = await db.all(sql, params);
  res.json(rows);
});

// POST / — add a new camera
router.post("/", validate(cameraCreateSchema), async (req, res) => {
  const { name, location, source, bridgeDeviceId, streamPath, imouDeviceId, imouChannelId } = req.body;

  if (source === "bridge") {
    try {
      await assertBridgeExists(bridgeDeviceId);
    } catch (e) {
      if (e.status === 400) return res.status(400).json({ error: e.message });
      throw e;
    }
  }

  const row = await db.get(
    `INSERT INTO cameras (name, location, source, "bridgeDeviceId", "streamPath", "imouDeviceId", "imouChannelId", active, "createdAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8)
     RETURNING ${CAMERA_COLS}`,
    [
      name,
      location || "",
      source,
      bridgeDeviceId || null,
      streamPath || "",
      imouDeviceId || "",
      imouChannelId || "",
      new Date().toISOString(),
    ]
  );

  await recordAudit({
    action: "camera.created",
    actor: req.user,
    entityType: "camera",
    entityId: row.id,
    label: `নতুন ক্যামেরা যোগ: ${row.name} (${source === "imou" ? "Imou" : `bridge: ${row.bridgeDeviceId}`})`,
    details: { source, bridgeDeviceId: row.bridgeDeviceId, streamPath: row.streamPath },
  });

  res.status(201).json(row);
});

// PATCH /:id — update camera fields or active toggle
router.patch("/:id", validate(cameraUpdateSchema), async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.get("SELECT * FROM cameras WHERE id = $1", [id]);
  if (!existing) {
    return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  }

  const { name, location, bridgeDeviceId, streamPath, active } = req.body;

  // If bridgeDeviceId is being changed, confirm the new bridge exists
  if (bridgeDeviceId !== undefined) {
    try {
      await assertBridgeExists(bridgeDeviceId);
    } catch (e) {
      if (e.status === 400) return res.status(400).json({ error: e.message });
      throw e;
    }
  }

  const sets = [];
  const params = [];
  function set(col, value) {
    params.push(value);
    sets.push(`${col} = $${params.length}`);
  }

  if (name !== undefined) set("name", name);
  if (location !== undefined) set("location", location);
  if (bridgeDeviceId !== undefined) set('"bridgeDeviceId"', bridgeDeviceId);
  if (streamPath !== undefined) set('"streamPath"', streamPath);
  if (active !== undefined) set("active", active);

  if (sets.length > 0) {
    params.push(id);
    await db.run(
      `UPDATE cameras SET ${sets.join(", ")} WHERE id = $${params.length}`,
      params
    );
  }

  const row = await db.get(
    `SELECT ${CAMERA_COLS} FROM cameras WHERE id = $1`,
    [id]
  );
  await recordAudit({
    action: "camera.updated",
    actor: req.user,
    entityType: "camera",
    entityId: id,
    label: `ক্যামেরা আপডেট: ${row.name}`,
    details: { fields: Object.keys(req.body) },
  });
  res.json(row);
});

router.get("/own", (_req, res) => {
  res.json({ servers: cameraHosts.serversOf(cameraHosts.institutionCode()) });
});

router.post("/own/token", async (_req, res) => {
  const cameras = await db.all(`SELECT "imouDeviceId" AS id FROM cameras WHERE active = true AND source = 'imou' ORDER BY id LIMIT 50`);
  const ids = [...new Set(cameras.map((c) => c.id).filter(Boolean))];
  res.json({ token: cameraHosts.signHostToken(ids), cameras: ids, days: cameraHosts.TOKEN_DAYS });
});

const ownCamera = (id) =>
  db.get(`SELECT "imouDeviceId" AS camera, "imouChannelId" AS channel FROM cameras WHERE id = $1 AND active = true AND source = 'imou'`, [Number(id) || 0]);

router.post("/:id/own/ready", async (req, res) => {
  const camera = await ownCamera(req.params.id);
  if (!camera || !cameraHosts.canServe(cameraHosts.institutionCode(), camera.camera)) return res.json({ ready: false });
  res.json({ ready: true, ice: await cameraHosts.iceServers() });
});

router.post("/:id/own", validate(cameraOwnSchema), async (req, res) => {
  const camera = await ownCamera(req.params.id);
  if (!camera) return res.json({ error: "NO_HOST" });
  const { offer, quality } = req.body;
  const request = { ...camera, channel: camera.channel || "0", quality, offer, ice: await cameraHosts.iceServers() };
  res.json(await cameraHosts.ask(cameraHosts.institutionCode(), request));
});

// GET /:id/stream-url — docs/CCTV_INTEGRATION_PLAN.md Phase 4.
// Looks up this camera's bridge tunnel URL + streamPath and returns a
// short-lived signed URL pointing at the proxy route in
// routes/cameraStream.js (mounted publicly at /api/camera-stream), NOT the
// bridge's actual tunnel URL — a client with "cameras" permission never
// sees the real bridge address, only this app's own domain.
//
// The token is self-contained (verified independently of the staff login
// cookie) rather than relying on requireAuth on the proxy route itself,
// because the consumer is a <video>/hls.js element, and hls.js does not
// send cookies by default (its XHR wrapper needs an explicit
// `xhrSetup`/`withCredentials` override to do that) — a bearer token in
// the URL works with zero extra client-side config, same principle as an
// S3/CloudFront presigned URL.
//
// An Imou camera's link carries Imou's real address sealed inside it
// (lib/cameraStreamAuth.js), played through the same proxy.
router.get("/:id/stream-url", withImou(async (req, res) => {
  const id = Number(req.params.id);
  const camera = await db.get(
    `SELECT ${CAMERA_COLS} FROM cameras WHERE id = $1 AND active = true`,
    [id]
  );
  if (!camera) {
    return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  }
  if (camera.source === "imou") {
    const quality = req.query.quality === "hd" ? "hd" : "sd";
    const address = await imou.liveAddress(
      await imouAccount(),
      camera.imouDeviceId,
      camera.imouChannelId || "0",
      quality
    );
    return res.json({
      streamUrl: mediaLink(camera.id, address, signStreamToken(camera.id)),
      stopAfter: IMOU_STOP_AFTER,
    });
  }
  if (!camera.streamPath) {
    return res
      .status(400)
      .json({ error: "এই ক্যামেরার স্ট্রিম পাথ সেট করা নেই" });
  }

  const bridge = camera.bridgeDeviceId
    ? await db.get(
        `SELECT "tunnelUrl" FROM camera_bridges WHERE "deviceId" = $1 AND active = true`,
        [camera.bridgeDeviceId]
      )
    : null;
  if (!bridge) {
    return res
      .status(400)
      .json({ error: "এই ক্যামেরার bridge সংযুক্ত নেই বা নিষ্ক্রিয়" });
  }
  if (!bridge.tunnelUrl) {
    return res.status(400).json({
      error: "এই bridge-এর Tunnel URL এখনও সেট করা হয়নি — আগে সেট করুন",
    });
  }

  // Relative path — same origin as the rest of the API, works behind
  // whatever domain/tunnel this app itself is already served from.
  res.json({
    streamUrl: `/api/camera-stream/${camera.id}/index.m3u8?token=${signStreamToken(camera.id)}`,
    // The player stops itself just before the link does.
    stopAfter: STREAM_TOKEN_TTL - 15,
  });
}));

// For the Android app's own camera screen (android/), which has no login: lets it
// turn this one camera for as long as a video link lasts.
router.get("/:id/app-token", async (req, res) => {
  const camera = await imouCamera(req.params.id);
  if (!camera) return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  res.json({ token: signStreamToken(camera.id) });
});

// Not in the audit log: it is pressed many times in a row and changes no record.
router.post("/:id/turn", validate(cameraTurnSchema), withImou(async (req, res) => {
  const camera = await imouCamera(req.params.id);
  if (!camera) return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  await imou.turn(await imouAccount(), camera.imouDeviceId, camera.imouChannelId || "0", req.body.direction);
  res.json({ ok: true });
}));

// ── Camera Events routes (Phase 8) ───────────────────────────────────────────
//
// GET  /events         — paginated list, newest first, optional ?cameraId filter
//                        and ?unacknowledgedOnly=true for the notification badge.
// PATCH /events/:id/acknowledge — flip acknowledged=true; idempotent (already-
//                        acknowledged rows just return 200 without a second audit
//                        write, same as staff.js's active-toggle pattern).

// Columns returned on every events query. camera name is joined in so the
// UI can show "Main Gate — human" without a separate request per event.
const EVENT_COLS = `
  e.id,
  e."cameraId",
  c.name AS "cameraName",
  c.location AS "cameraLocation",
  e.type,
  e."detectedAt",
  e."clipPath",
  e.acknowledged,
  e."createdAt"
`.trim();

// GET /events — list camera events, newest first.
// Query params:
//   cameraId          — filter to a single camera (integer)
//   unacknowledgedOnly — "true" → only rows where acknowledged = false
//   limit              — max rows returned (default 50, max 200)
// No cursor/offset pagination: the UI shows the last N events in a timeline;
// infinite scroll is out of scope for Phase 8.
router.get("/events", async (req, res) => {
  const { cameraId, unacknowledgedOnly, limit: limitParam } = req.query;

  const limit = Math.min(Number.isFinite(Number(limitParam)) ? Number(limitParam) : 50, 200);

  const conditions = [];
  const params = [];

  if (cameraId) {
    params.push(Number(cameraId));
    conditions.push(`e."cameraId" = $${params.length}`);
  }

  if (unacknowledgedOnly === "true") {
    conditions.push("e.acknowledged = false");
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  params.push(limit);
  const rows = await db.all(
    `SELECT ${EVENT_COLS}
     FROM camera_events e
     LEFT JOIN cameras c ON c.id = e."cameraId"
     ${where}
     ORDER BY e."detectedAt" DESC
     LIMIT $${params.length}`,
    params
  );

  res.json(rows);
});

// PATCH /events/:id/acknowledge — mark one event as seen.
// Idempotent: already-acknowledged rows return 200 with the existing row,
// no audit write (nothing actually changed), matching the active-toggle
// pattern in staff.js and shifts.js.
router.patch("/events/:id/acknowledge", async (req, res) => {
  const id = Number(req.params.id);

  const existing = await db.get(
    `SELECT ${EVENT_COLS}
     FROM camera_events e
     LEFT JOIN cameras c ON c.id = e."cameraId"
     WHERE e.id = $1`,
    [id]
  );
  if (!existing) {
    return res.status(404).json({ error: "ইভেন্ট পাওয়া যায়নি" });
  }

  if (!existing.acknowledged) {
    await db.run(
      `UPDATE camera_events SET acknowledged = true WHERE id = $1`,
      [id]
    );
    await recordAudit({
      action: "camera_event.acknowledged",
      actor: req.user,
      entityType: "camera_event",
      entityId: id,
      label: `Camera event acknowledge: ${existing.cameraName ?? "unknown"} (${existing.type})`,
      details: { cameraId: existing.cameraId, type: existing.type, detectedAt: existing.detectedAt },
    });
  }

  const row = await db.get(
    `SELECT ${EVENT_COLS}
     FROM camera_events e
     LEFT JOIN cameras c ON c.id = e."cameraId"
     WHERE e.id = $1`,
    [id]
  );
  res.json(row);
});


module.exports = router;
