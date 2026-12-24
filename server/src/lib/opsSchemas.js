// server/src/lib/opsSchemas.js
//
// Zod schemas for expenses, attendance, hifz — these had only ad-hoc/no
// shape validation before. (income.js and results.js are now covered by
// lib/financeSchemas.js. students.js's validateAdmission() is deliberately
// left as-is: it's already a thorough, well-tested required-field +
// enum-whitelist + document-shape validator, and converting it to Zod would
// be a large rewrite of business logic for little extra safety — higher
// regression risk than value for this batch.)

const { z } = require("zod");

const expenseCreateSchema = z.object({
  cat: z.string().trim().min(1, "ক্যাটাগরি আবশ্যক").max(60),
  // The `expenses.amount` column is `integer` (see sql/supabase_schema.sql) —
  // without .int() here, a decimal amount (e.g. "500.50") passed validation
  // and was only rejected by Postgres at INSERT time, as an uncaught error
  // that surfaced to the user as a bare, unexplained "HTTP 500" with the
  // entry never saved. Enforcing it here turns that into a clean, in-form
  // 400 message instead.
  amount: z.coerce.number().int("পূর্ণ সংখ্যা লিখুন (টাকা, দশমিক ছাড়া)").positive("সঠিক পরিমাণ আবশ্যক"),
  note: z.string().trim().max(300).optional().default(""),
  // Sent by an entry queued offline: the day the money was actually spent.
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const expenseUpdateSchema = z.object({
  cat: z.string().trim().min(1, "ক্যাটাগরি আবশ্যক").max(60).optional(),
  amount: z.coerce.number().int("পূর্ণ সংখ্যা লিখুন (টাকা, দশমিক ছাড়া)").positive("সঠিক পরিমাণ আবশ্যক").optional(),
  note: z.string().trim().max(300).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // What the screen showed before the edit: see lib/editConflict.js.
  _base: z.record(z.string(), z.unknown()).optional(),
});

const ATTENDANCE_STATUSES = ["উপস্থিত", "অনুপস্থিত", "দেরিতে"];

// docs/SHIFT_SCHEDULE_PLAN.md, Phase 4 — entryTime/exitTime accepted here
// now (optional, unused by routes/attendance.js yet) so the field exists
// ahead of the Phase 8 UI that will actually send it; omitting it keeps
// today's manual-save behavior identical.
const attendanceRecordSchema = z.object({
  studentId: z.coerce.number().int().positive(),
  status: z.enum(ATTENDANCE_STATUSES),
  // What the sheet showed before this change (lib/attendanceConflict.js).
  base: z.string().trim().max(20).optional(),
  entryTime: z.string().trim().max(40).optional(),
  exitTime: z.string().trim().max(40).optional(),
});

const attendanceSaveSchema = z.object({
  date: z.string().trim().min(1).max(10).optional(),
  records: z.array(attendanceRecordSchema).max(5000, "একবারে সর্বোচ্চ ৫০০০ রেকর্ড পাঠানো যাবে"),
});

// docs/STAFF_ATTENDANCE_PLAN.md, Phase 3 — same 3-state vocabulary as
// student attendance (plan doc §6, open question 3 defaulted to "no
// separate Leave status for now"), just keyed by staffId instead of
// studentId. A much smaller cap than the 5000-record student version is
// enough here — an institution's staff count is a handful to a few dozen,
// never thousands.
// Phase 4 — same optional entryTime/exitTime prep as attendanceRecordSchema
// above.
const staffAttendanceRecordSchema = z.object({
  staffId: z.coerce.number().int().positive(),
  status: z.enum(ATTENDANCE_STATUSES),
  base: z.string().trim().max(20).optional(),
  entryTime: z.string().trim().max(40).optional(),
  exitTime: z.string().trim().max(40).optional(),
});

const staffAttendanceSaveSchema = z.object({
  date: z.string().trim().min(1).max(10).optional(),
  records: z.array(staffAttendanceRecordSchema).max(500, "একবারে সর্বোচ্চ ৫০০ রেকর্ড পাঠানো যাবে"),
});

const hifzParaSchema = z.object({
  para: z.coerce.number().int().min(0).max(30, "পারা ০-৩০ এর মধ্যে হতে হবে"),
  // What the screen showed before this change; missing = overwrite.
  _base: z.object({ para: z.coerce.number() }).optional(),
});

const hifzSabaqSchema = z.object({
  sabaq: z.string().trim().max(1000).optional().default(""),
  // Sent by an entry queued offline: the day the lesson was heard.
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

// docs/ATTENDANCE_DEVICE_PLAN.md Phase 2 — device-facing punch + admin
// device-management schemas. Kept in this file alongside attendance*
// above rather than a new file, since these are also attendance-domain
// validation and this file is already the "ops" catch-all (see file
// header comment).
const devicePunchSchema = z.object({
  deviceId: z.string().trim().min(1, "ডিভাইস আইডি আবশ্যক").max(100),
  secretKey: z.string().trim().min(1, "সিক্রেট কী আবশ্যক").max(200),
  identifier: z.string().trim().min(1, "fingerprintId/cardUid আবশ্যক").max(200),
  identifierType: z.enum(["fingerprint", "card"]),
  // Device record time, "YYYY-MM-DD HH:MM:SS" (sent by hardware-bridge/).
  punchedAt: z.string().trim().max(25).optional(),
});

// docs/ATTENDANCE_DEVICE_CENTRALIZED_INGESTION_PLAN.md, Phase 1 — "ধরন"
// field. Defaults to push_adms (the common case) so the selfservice plan's
// existing create form keeps working unchanged until it's updated to send
// this explicitly.
const DEVICE_PROTOCOLS = ["push_adms", "key_reader", "pull_sdk"];

const attendanceDeviceCreateSchema = z.object({
  deviceId: z.string().trim().min(1, "ডিভাইস আইডি আবশ্যক").max(100),
  name: z.string().trim().max(120).optional().default(""),
  location: z.string().trim().max(200).optional().default(""),
  protocol: z.enum(DEVICE_PROTOCOLS).optional().default("push_adms"),
  testMode: z.boolean().optional().default(false),
});

const attendanceDeviceUpdateSchema = z.object({
  name: z.string().trim().max(120).optional(),
  location: z.string().trim().max(200).optional(),
  active: z.boolean().optional(),
  testMode: z.boolean().optional(),
});

// Punches that did not come from the machine itself: its USB file, or a card
// reader that types into the page.
const devicePunchesSchema = z.object({
  type: z.enum(["fingerprint", "card"]).optional().default("fingerprint"),
  punches: z
    .array(z.object({ identifier: z.string().trim().min(1).max(200), punchedAt: z.string().trim().max(25).optional() }))
    .min(1)
    .max(200),
});

const answer = z.enum(["yes", "no", "unknown"]).optional();
const amount = z.number().int().min(0).max(100_000_000).optional();
// One machine tried in the shop, from the Android app (MachineTests.java).
const machineTestSchema = z.object({
  token: z.string().max(2000),
  testId: z.string().regex(/^[A-Za-z0-9-]{8,40}$/),
  serial: z.string().regex(/^[A-Za-z0-9_-]{0,32}$/).optional().default(""),
  model: z.string().trim().max(80).optional().default(""),
  shop: z.string().trim().max(120).optional().default(""),
  price: z.number().int().min(0).max(10_000_000).nullish(),
  note: z.string().trim().max(500).optional().default(""),
  report: z.string().max(40_000).optional().default(""),
  facts: z.object({
    connected: z.boolean().optional(),
    live: z.boolean().optional(),
    clockOk: z.boolean().optional(),
    noServerSetting: z.boolean().optional(),
    commKey: z.boolean().optional(),
    firmware: z.string().max(120).optional(),
    platform: z.string().max(120).optional(),
    internet: answer,
    ip: answer,
    url: answer,
    finger: answer,
    door: answer,
    people: amount,
    fingers: amount,
    punches: amount,
    mostPeople: amount,
    mostFingers: amount,
    mostPunches: amount,
    settings: z.record(z.string().max(40), z.string().max(200)).refine((s) => Object.keys(s).length <= 40).optional(),
  }),
});
const machineTestNoteSchema = z.object({
  model: z.string().trim().max(80),
  shop: z.string().trim().max(120),
  price: z.number().int().min(0).max(10_000_000).nullable(),
  note: z.string().trim().max(500),
});

module.exports = {
  machineTestSchema,
  machineTestNoteSchema,
  expenseCreateSchema,
  expenseUpdateSchema,
  attendanceSaveSchema,
  staffAttendanceSaveSchema,
  ATTENDANCE_STATUSES,
  hifzParaSchema,
  hifzSabaqSchema,
  devicePunchSchema,
  attendanceDeviceCreateSchema,
  attendanceDeviceUpdateSchema,
  devicePunchesSchema,
  DEVICE_PROTOCOLS,
};
