// server/src/routes/gatePasses.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৩ — leave passes (/api/gate-passes).
// A pass lets one scheduled student out of the gate for a short, fixed time
// (rule 4). Permission "gatePass": Admin/Super Admin for any student, Teacher
// only for students of their own classes (lib/teacherScope.js).
//
// Mounted under its own prefix, not /api/gate: rbacMiddleware matches the
// first path segment only, and "gate" is Admin/Super Admin only.
//
// ভাগ ৪: creating/cancelling a pass also queues a machine command (move the
// student to the "always" group / back). Deliberately NOT written to
// the attendance row: a pass is permission to leave, not a departure — the
// real exit time arrives from the machine punch.

const express = require("express");
const db = require("../db");
const { requirePermission } = require("../middleware/rbac");
const { validate } = require("../middleware/validate");
const { attachTeacherClasses } = require("../lib/teacherScope");
const { gatePassCreateSchema } = require("../lib/gateSchemas");
const { buildPassWindow } = require("../lib/gateRules");
const { readPassLimits, expireOldPassesSafely } = require("../lib/gatePasses");
const { queuePassGrant, queuePassRevert } = require("../lib/gateMachineSync");
const { sendGuardianSms } = require("../lib/guardianSms");
const { recordAudit } = require("../lib/auditLog");
const { bdTime } = require("../lib/bdTime");

const router = express.Router();
// Defense-in-depth: don't rely solely on the global rbacMiddleware in index.js.
router.use(requirePermission("gatePass"));
router.use(attachTeacherClasses);

const OUT_OF_SCOPE_ERROR = "আপনার নির্ধারিত ক্লাসের বাইরের শিক্ষার্থীকে ছুটি দেওয়া যাবে না";
const STATUSES = ["active", "expired", "used", "cancelled"];

function outOfScope(req, studentClass) {
  return !!req.teacherClasses && !req.teacherClasses.includes(studentClass);
}

const PASS_SELECT = `SELECT p.id, p."studentId", p."grantedByUserId", p."grantedByName", p.reason,
       p."validFrom", p."validUntil", p.status, p."usedAt", p."createdAt",
       s.name AS "studentName", s.roll AS "studentRoll", s.class AS "studentClass"
  FROM leave_passes p JOIN students s ON s.id = p."studentId"`;

// Passes, newest first. Default: only active ones. A Teacher sees only
// their own classes' students.
router.get("/", async (req, res) => {
  await expireOldPassesSafely();
  const status = STATUSES.includes(req.query.status) ? req.query.status : req.query.status === "all" ? null : "active";

  if (req.teacherClasses && req.teacherClasses.length === 0) return res.json([]);

  const params = [];
  const where = [];
  if (status) {
    params.push(status);
    where.push(`p.status = $${params.length}`);
  }
  if (req.teacherClasses) {
    params.push(req.teacherClasses);
    where.push(`s.class = ANY($${params.length})`);
  }
  const rows = await db.all(
    `${PASS_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY p."createdAt" DESC LIMIT 200`,
    params
  );
  res.json(rows);
});

router.post("/", validate(gatePassCreateSchema), async (req, res) => {
  const { studentId, minutes, reason } = req.body;

  const student = await db.get(
    "SELECT id, name, roll, class, phone FROM students WHERE id = $1 AND status = 'Active'",
    [studentId]
  );
  if (!student) return res.status(404).json({ error: "শিক্ষার্থী খুঁজে পাওয়া যায়নি" });
  if (outOfScope(req, student.class)) return res.status(403).json({ error: OUT_OF_SCOPE_ERROR });

  const access = await db.get('SELECT mode FROM gate_access WHERE "personType" = \'student\' AND "personId" = $1', [student.id]);
  if (access?.mode === "blocked") {
    return res.status(409).json({ error: "এই শিক্ষার্থীকে গেটে ব্লক করা আছে — আগে “গেটের নিয়ম” পাতায় ব্লক তুলুন" });
  }

  const now = Date.now();
  const window = buildPassWindow({ now, minutes, limits: await readPassLimits() });
  if (window.error === "too_long") {
    return res.status(400).json({ error: `ছুটির মেয়াদ সর্বোচ্চ ${window.maxMinutes} মিনিট হতে পারবে` });
  }
  if (window.error) return res.status(400).json({ error: "ছুটির মেয়াদ সঠিক নয়" });

  await expireOldPassesSafely();
  const existing = await db.get(
    "SELECT id, \"validUntil\" FROM leave_passes WHERE \"studentId\" = $1 AND status = 'active'",
    [student.id]
  );
  if (existing) {
    return res.status(409).json({ error: `এই শিক্ষার্থীর একটি ছুটির পাস ইতিমধ্যে চালু আছে (${bdTime(existing.validUntil)} পর্যন্ত)` });
  }

  const grantedByName = req.user?.name || "";
  const pass = await db.get(
    `INSERT INTO leave_passes ("studentId", "grantedByUserId", "grantedByName", reason, "validFrom", "validUntil", status, "createdAt")
     VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
     RETURNING id, "studentId", "grantedByUserId", "grantedByName", reason, "validFrom", "validUntil", status, "usedAt", "createdAt"`,
    [student.id, req.user?.id || null, grantedByName, reason, window.validFrom, window.validUntil, new Date(now).toISOString()]
  );

  await recordAudit({
    action: "gate.pass.created",
    actor: req.user,
    entityType: "leave_passes",
    entityId: pass.id,
    label: `ছুটির পাস: ${student.name} (রোল ${student.roll}) — ${window.minutes} মিনিট`,
    details: { studentId: student.id, validFrom: window.validFrom, validUntil: window.validUntil, reason },
  });

  // ভাগ ৪ — put the student in the "always allowed" machine group for the
  // pass (reverted on cancel/expiry). Queued; the machine fetches it on its
  // next poll. Never fails the request.
  const machineQueued = await queuePassGrant(student.id);

  // Best-effort guardian SMS: a failed/blocked SMS never cancels the pass.
  // Uses the existing "attendancePunch" toggle (an attendance-type message)
  // so no new notification type has to be added to the SMS settings page.
  let sms = { sent: false, reason: "no_phone" };
  try {
    sms = await sendGuardianSms({
      to: student.phone,
      message: `${student.name} (রোল ${student.roll})-কে মাদরাসা থেকে বের হওয়ার অনুমতি দেওয়া হয়েছে (${bdTime(window.validUntil)} পর্যন্ত)।`,
      reference: `leave-pass:${pass.id}`,
      notificationType: "attendancePunch",
    });
  } catch (err) {
    console.error("[gate-passes] guardian SMS failed:", err.message);
  }

  res.status(201).json({
    ...pass,
    studentName: student.name,
    studentRoll: student.roll,
    studentClass: student.class,
    smsSent: !!sms.sent,
    machineQueued,
  });
});

// Cancel an active pass. Anything else (expired/used/cancelled) is final.
router.delete("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "অবৈধ আইডি" });

  await expireOldPassesSafely();
  const pass = await db.get(
    `SELECT p.id, p.status, p."studentId", s.name, s.roll, s.class
       FROM leave_passes p JOIN students s ON s.id = p."studentId" WHERE p.id = $1`,
    [id]
  );
  if (!pass) return res.status(404).json({ error: "ছুটির পাস খুঁজে পাওয়া যায়নি" });
  if (outOfScope(req, pass.class)) return res.status(403).json({ error: OUT_OF_SCOPE_ERROR });
  if (pass.status !== "active") return res.status(409).json({ error: "এই পাসটি আর চালু নেই" });

  const changed = await db.all(
    "UPDATE leave_passes SET status = 'cancelled' WHERE id = $1 AND status = 'active' RETURNING id",
    [id]
  );
  if (!changed.length) return res.status(409).json({ error: "এই পাসটি আর চালু নেই" });

  await recordAudit({
    action: "gate.pass.cancelled",
    actor: req.user,
    entityType: "leave_passes",
    entityId: id,
    label: `ছুটির পাস বাতিল: ${pass.name} (রোল ${pass.roll})`,
    details: { studentId: pass.studentId },
  });
  const machineQueued = await queuePassRevert(pass.studentId);
  res.json({ ok: true, id, status: "cancelled", machineQueued });
});

module.exports = router;
