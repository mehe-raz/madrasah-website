// server/src/lib/cameraSchemas.js
//
// docs/CCTV_INTEGRATION_PLAN.md, Phase 2 — Zod schemas for routes/cameras.js.
// Same split as shiftSchemas.js/staffSchemas.js: shape/type only here;
// business rules that need a DB lookup (e.g. "this bridgeDeviceId actually
// exists") stay in the route handler.

const { z } = require("zod");

// ── Camera Bridges ───────────────────────────────────────────────────────────
//
// "deviceId" is a human-readable slug chosen by the Admin (e.g.
// "main-building-bridge"), not an auto-generated UUID — same convention as
// attendance_devices.deviceId. It must be unique; uniqueness is enforced
// by the DB unique constraint, not here. secretKey is generated server-side
// (never sent by the client) — see routes/cameras.js.

const cameraBridgeCreateSchema = z.object({
  deviceId: z
    .string()
    .trim()
    .min(2, "ডিভাইস আইডি কমপক্ষে ২ অক্ষরের হতে হবে")
    .max(60)
    // Only URL-safe characters — this value ends up in API paths and
    // config files on the bridge machine, so spaces/special chars would
    // cause friction there even if the DB accepts them.
    .regex(
      /^[a-zA-Z0-9_-]+$/,
      "ডিভাইস আইডিতে শুধু a-z, A-Z, 0-9, _ এবং - ব্যবহার করা যাবে"
    ),
  name: z.string().trim().min(1, "নাম আবশ্যক").max(100),
  location: z.string().trim().max(200).optional().default(""),
  // docs/CCTV_INTEGRATION_PLAN.md Phase 4 — where this bridge's MediaMTX
  // HLS server is reachable from the internet (a Cloudflare Tunnel or
  // Tailscale URL per §৩), e.g. "https://bridge-abc.trycloudflare.com".
  // Optional here: a bridge can be registered before its tunnel exists;
  // the stream-url route rejects with a clear error if this is still
  // empty when someone tries to view that bridge's cameras.
  tunnelUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === "" || /^https?:\/\/.+/.test(v), {
      message: "Tunnel URL অবশ্যই http:// বা https:// দিয়ে শুরু হতে হবে",
    })
    .optional()
    .default(""),
});

// PATCH: every field optional (partial update) + active toggle.
// No hard DELETE (active toggle only — same reasoning as staff.js/shifts.js:
// camera_events rows reference cameras which reference bridges; orphaning
// those via a hard delete would break history).
const cameraBridgeUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  location: z.string().trim().max(200).optional(),
  active: z.boolean().optional(),
  tunnelUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === "" || /^https?:\/\/.+/.test(v), {
      message: "Tunnel URL অবশ্যই http:// বা https:// দিয়ে শুরু হতে হবে",
    })
    .optional(),
});

// ── Cameras ──────────────────────────────────────────────────────────────────
//
// "bridgeDeviceId" is the text deviceId of the camera_bridge this camera
// belongs to (real FK in the DB on camera_bridges."deviceId"). "streamPath"
// is the MediaMTX stream identifier for this camera (e.g. "cam1" or
// "entrance") — MediaMTX uses this to build the HLS URL:
// http://<bridge-tunnel>/<streamPath>/index.m3u8

//
// source "imou" (docs/CAMERA_GUIDE.md) comes straight from the Imou cloud and
// has imouDeviceId + imouChannelId instead.

const cameraBase = {
  name: z.string().trim().min(1, "নাম আবশ্যক").max(100),
  location: z.string().trim().max(200).optional().default(""),
};

const imouCameraCreateSchema = z.object({
  ...cameraBase,
  source: z.literal("imou"),
  imouDeviceId: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/, "তালিকা থেকে ক্যামেরা বেছে নিন"),
  imouChannelId: z.string().trim().regex(/^[0-9]{1,4}$/).optional().default("0"),
});

const bridgeCameraCreateSchema = z.object({
  ...cameraBase,
  source: z.literal("bridge"),
  bridgeDeviceId: z
    .string()
    .trim()
    .min(1, "bridge ডিভাইস আইডি আবশ্যক")
    .max(60),
  streamPath: z
    .string()
    .trim()
    .min(1, "স্ট্রিম পাথ আবশ্যক")
    .max(100)
    // Same URL-safe restriction as cameraBridgeCreateSchema.deviceId —
    // this value becomes part of the HLS URL path on the bridge.
    .regex(
      /^[a-zA-Z0-9_/-]+$/,
      "স্ট্রিম পাথে শুধু a-z, A-Z, 0-9, _, / এবং - ব্যবহার করা যাবে"
    ),
});

// A body without "source" is an older app version: the bridge form.
const cameraCreateSchema = z.preprocess(
  (body) => (body && typeof body === "object" ? { source: "bridge", ...body } : body),
  z.discriminatedUnion("source", [imouCameraCreateSchema, bridgeCameraCreateSchema])
);

// Whether they are right is for Imou to say (lib/imouCloud.js findRegion).
const imouAccountSchema = z.object({
  appId: z.string().trim().min(1).max(200),
  appSecret: z.string().trim().min(1).max(200),
});

const cameraTurnSchema = z.object({ direction: z.enum(["left", "right", "up", "down"]) });

// The institution's own camera server (lib/cameraHosts.js)
const SERIAL = z.string().regex(/^[\w-]{1,64}$/);
const SDP = z.string().min(10).max(30_000);
const HOST_TOKEN = z.string().min(20).max(8000);
const cameraHostWaitSchema = z.object({ token: HOST_TOKEN, host: SERIAL, name: z.string().trim().max(40).default(""), cameras: z.array(SERIAL).max(50) });
const cameraHostAnswerSchema = z.object({ token: HOST_TOKEN, id: SERIAL, answer: SDP.optional(), error: z.string().regex(/^[A-Z_]{1,20}$/).optional() });
const cameraOwnSchema = z.object({ offer: SDP, quality: z.enum(["hd", "sd"]) });

const SIREN_SECONDS = z.number().int().min(3, "কমপক্ষে ৩ সেকেন্ড").max(300, "সর্বোচ্চ ৩০০ সেকেন্ড");
// "" = the siren, a ready tone, or "s12" = the institution's own (lib/alarmTones.js)
const SOUND = z.string().regex(/^(|bell|chime|beep|s[1-9]\d{0,8})$/).optional().default("");
const cameraSirenSchema = z.object({ on: z.boolean(), seconds: SIREN_SECONDS.optional().default(10), sound: SOUND });
// The camera's siren for so many seconds before our own sound (0 = not at all), and both so many times.
const SIREN_FIRST = z.number().int().min(0).max(60, "সাইরেন সর্বোচ্চ ৬০ সেকেন্ড").optional().default(0);
const ROUNDS = z.number().int().min(1).max(10, "সর্বোচ্চ ১০ বার").optional().default(1);
const cameraSaySchema = z.object({ seconds: SIREN_SECONDS.optional().default(10), sound: SOUND, sirenFirst: SIREN_FIRST, rounds: ROUNDS });
const alarmSoundSchema = z.object({ name: z.string().trim().min(1, "একটা নাম দিন").max(40), data: z.string().min(60).max(900_000) });

const DATE_OR_EMPTY = z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]);
const cameraAlarmSchema = z
  .object({
    cameraId: z.number().int().positive(),
    name: z.string().trim().max(60).optional().default(""),
    atTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "সময় ঠিক করে দিন"),
    // Weekdays, 0 = Sunday. None = once, at the next such time.
    days: z.array(z.number().int().min(0).max(6)).max(7).transform((d) => [...new Set(d)].sort().join(",")),
    seconds: SIREN_SECONDS,
    sound: SOUND,
    playOn: z.enum(["camera", "cloud", "computer", "both", "voice"]).optional().default("camera"),
    sirenFirst: SIREN_FIRST,
    rounds: ROUNDS,
    skipHolidays: z.boolean().optional().default(false),
    pauseFrom: DATE_OR_EMPTY.optional().default(""),
    pauseTo: DATE_OR_EMPTY.optional().default(""),
    active: z.boolean().optional().default(true),
    collect: z.enum(["", "late", "study", "both"]).optional().default(""),
    collectMinutes: z.number().int().min(5).max(300).optional().default(30),
    collectCameraId: z.number().int().positive().nullable().optional().default(null),
  })
  .refine((a) => !a.collect || a.collectCameraId, { message: "কোন ক্যামেরা দেখে তথ্য জমাবে, বেছে দিন" })
  .refine((a) => !a.pauseTo || (a.pauseFrom && a.pauseTo >= a.pauseFrom), {
    message: "বন্ধ রাখার শেষ তারিখ শুরুর তারিখের পরে হতে হবে",
  });

const cameraUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  location: z.string().trim().max(200).optional(),
  bridgeDeviceId: z.string().trim().min(1).max(60).optional(),
  streamPath: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[a-zA-Z0-9_/-]+$/)
    .optional(),
  active: z.boolean().optional(),
});

// ── Camera Events (Phase 3) ─────────────────────────────────────────────────
//
// Body sent by the camera-bridge machine (Phase 5, outside this repo) to
// POST /api/camera-bridge/event whenever Frigate reports a detection.
// deviceId/secretKey authenticate the bridge itself (same shape as
// devicePunchSchema in opsSchemas.js — the bridge has no staff JWT).
// cameraId is the numeric id of a `cameras` row (not the text streamPath —
// see routes/cameraEvents.js for why), which is what the bridge's own
// config maps its local camera names to when it's set up in Phase 5.
//
// CAMERA_EVENT_TYPES is exported for reuse (e.g. a future UI filter) — the
// camera_events.type column itself stays plain text at the DB level (see
// that table's schema comment), this enum is where the actual validation
// lives, per this file's own header note.
const CAMERA_EVENT_TYPES = ["motion", "human", "vehicle"];

const cameraEventSchema = z.object({
  deviceId: z.string().trim().min(1, "ডিভাইস আইডি আবশ্যক").max(100),
  secretKey: z.string().trim().min(1, "সিক্রেট কী আবশ্যক").max(200),
  cameraId: z.coerce.number().int().positive(),
  type: z.enum(CAMERA_EVENT_TYPES),
  // ISO datetime string — kept as a validated non-empty string rather than
  // z.coerce.date(), matching this project's project-wide "timestamps are
  // text" convention (see camera_events schema comment in
  // supabase_schema.sql).
  detectedAt: z.string().trim().min(1, "detectedAt আবশ্যক").max(40),
  clipPath: z.string().trim().max(500).optional(),
});

module.exports = {
  cameraBridgeCreateSchema,
  cameraBridgeUpdateSchema,
  cameraCreateSchema,
  cameraUpdateSchema,
  cameraTurnSchema,
  cameraHostWaitSchema,
  cameraHostAnswerSchema,
  cameraOwnSchema,
  cameraSirenSchema,
  cameraSaySchema,
  cameraAlarmSchema,
  alarmSoundSchema,
  imouAccountSchema,
  cameraEventSchema,
  CAMERA_EVENT_TYPES,
};
