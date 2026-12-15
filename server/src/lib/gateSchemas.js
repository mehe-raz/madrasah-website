// server/src/lib/gateSchemas.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ১ — Zod schemas for routes/gate.js. Same
// split as shiftSchemas.js/opsSchemas.js: shape and range only; checks that
// need the database (does this student/staff row exist?) stay in the route.

const { z } = require("zod");
const { TIME_RE, isValidDate } = require("./gateRules");

const timeField = () => z.string().trim().regex(TIME_RE, "সময় অবশ্যই HH:MM (২৪-ঘণ্টা) ফরম্যাটে দিতে হবে");

const windowSchema = z
  .object({ from: timeField(), to: timeField() })
  .refine((w) => w.from !== w.to, { message: "শুরু ও শেষের সময় এক হতে পারবে না" });

// Day keys "0".."6" (0 = রবি … 6 = শনি, see lib/gateRules.js).
const gateScheduleSchema = z.object({
  days: z
    .record(z.string().regex(/^[0-6]$/, "দিনের কী ০ থেকে ৬ হতে হবে"), z.array(windowSchema).max(6, "এক দিনে সর্বোচ্চ ৬টি সময়ের জানালা"))
    .default({}),
  holidays: z
    .array(z.string().trim().refine(isValidDate, "ছুটির তারিখ YYYY-MM-DD ফরম্যাটে সঠিক তারিখ হতে হবে"))
    .max(400, "সর্বোচ্চ ৪০০টি ছুটির দিন")
    .default([]),
});

// Staff may only default to always/scheduled — a default of "blocked" would
// lock every teacher out at once.
const gateStaffDefaultSchema = z.object({
  mode: z.enum(["always", "scheduled"]),
});

// mode "default" removes the person's gate_access row (back to the default).
const gateAccessSetSchema = z.object({
  personType: z.enum(["student", "staff"]),
  personId: z.coerce.number().int().positive(),
  mode: z.enum(["always", "scheduled", "blocked", "default"]),
});

// ভাগ ২ — "গেট চালু করুন". autoCloseAt is optional ("" / null = no automatic
// close; the gate still never stays open past Bangladesh midnight).
const gateOpenSchema = z.object({
  autoCloseAt: z
    .union([timeField(), z.literal(""), z.null()])
    .optional()
    .transform((v) => (v ? v : null)),
});

// ভাগ ৩ — POST /api/gate-passes. `minutes` blank = the default length; the
// upper limit (settings-dependent) is checked in the route.
const gatePassCreateSchema = z.object({
  studentId: z.coerce.number().int().positive(),
  minutes: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().min(1, "মেয়াদ কমপক্ষে ১ মিনিট").optional()),
  reason: z.string().trim().max(200, "কারণ সর্বোচ্চ ২০০ অক্ষর").optional().default(""),
});

module.exports = { gateScheduleSchema, gateStaffDefaultSchema, gateAccessSetSchema, gateOpenSchema, gatePassCreateSchema };
