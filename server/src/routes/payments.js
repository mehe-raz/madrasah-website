const express = require("express");
const db = require("../db");
const { requirePermission } = require("../middleware/rbac");
const { requirePlanFeature } = require("../middleware/planGate");
const { nextReceipt } = require("../lib/receiptCounter");
const { recordAudit, lastActorName } = require("../lib/auditLog");
const { idempotent } = require("../middleware/idempotency");
const { isApprovalRole } = require("../lib/deleteRequests");
const { createNotification } = require("../lib/notifications");
const {
  computePaymentOutcome,
  computeDueAfterPayment,
  isOverpayment,
  overpaymentMessage,
  httpError,
  queuedPaymentDate,
} = require("../lib/paymentLogic");
const { bdDate } = require("../lib/bdTime");
const { sendGuardianSms } = require("../lib/guardianSms");
const { readConfig, saveConfig, applyMonthlyFeesSafely } = require("../lib/monthlyFee");

const router = express.Router();
const ALREADY_RESOLVED = "এই পেমেন্টটি ইতিমধ্যে অন্য কেউ নিষ্পত্তি করেছেন";
// Defense-in-depth: don't rely solely on the global rbacMiddleware in index.js.
// (payments maps to the "income" permission, matching ROUTE_PERMISSION in rbac.js)
router.use(requirePermission("income"));
// Phase 6: fees/payments collection is a Standard+ plan feature.
router.use(requirePlanFeature("feesCollection"));

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

router.get("/monthly-fee", async (req, res) => {
  res.json(await readConfig());
});

router.put("/monthly-fee", async (req, res) => {
  if (!isApprovalRole(req.user?.role)) return res.status(403).json({ error: "Approval access required" });
  const { enabled, startMonth } = req.body || {};
  if (typeof enabled !== "boolean" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth || "")) {
    return res.status(400).json({ error: "শুরুর মাস সঠিকভাবে দিন" });
  }
  await saveConfig({ enabled, startMonth });
  await recordAudit({
    action: "payment.monthly-fee-config",
    actor: req.user,
    entityType: "settings",
    label: `Automatic monthly fee ${enabled ? "enabled" : "disabled"} (from ${startMonth})`,
    details: { enabled, startMonth },
  });
  await applyMonthlyFeesSafely();
  res.json({ enabled, startMonth });
});

router.get("/", async (req, res) => {
  await applyMonthlyFeesSafely();
  const limit = clampInt(req.query.limit, 25, 1, 100);
  const page = clampInt(req.query.page, 1, 1, 100000);
  const paginate = req.query.paginate === "1" || req.query.paginate === "true" || req.query.page != null || req.query.limit != null;

  const baseSql = `FROM payments ORDER BY id DESC`;
  if (paginate) {
    const totalRow = await db.get("SELECT COUNT(*)::int AS total FROM payments");
    const total = totalRow?.total || 0;
    const offset = (page - 1) * limit;
    const rows = await db.all(`SELECT * ${baseSql} LIMIT $1 OFFSET $2`, [limit, offset]);
    return res.json({
      items: rows,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  }

  res.json(await db.all("SELECT * FROM payments ORDER BY id DESC"));
});

router.post("/", idempotent(async (req, res) => {
  const { studentId, amount, method } = req.body;

  const payAmount = Number(amount);
  // payments.amount (and income.amount, which this also writes to via the
  // Student Fee mirror below) is an `integer` column — a decimal here would
  // otherwise pass this check and only fail at the INSERT, surfacing as an
  // unexplained 500 with the payment never recorded.
  if (!payAmount || payAmount <= 0 || !Number.isInteger(payAmount)) {
    return res.status(400).json({ error: "সঠিক পরিমাণ আবশ্যক (পূর্ণ সংখ্যা, দশমিক ছাড়া)" });
  }

  // Bangladesh date, not UTC: between 00:00 and 06:00 BD time the UTC date is
  // still "yesterday", which put early-morning payments on the wrong day (and,
  // on the 1st, in the wrong month vs. the dashboard, which uses bdDate()).
  const today = bdDate();
  // A fee queued offline carries the day it was collected.
  const date = queuedPaymentDate(req.body.date, today);
  const wasQueued = req.body.date !== undefined;

  // Offline-first Phase 5: a queued payment (see client/src/lib/offlineDb.ts)
  // can reach the server well after it was collected, so by sync time
  // another payment for the same student — queued from a different device,
  // or taken live in the meantime — may have already cleared the due to 0.
  // The idempotency middleware only catches an exact retry of the SAME
  // request; it does nothing for two genuinely different payments. Rather
  // than guess which one is "real" and silently double-book income, treat
  // "due already 0" as a conflict: keep the payment row (nothing is lost)
  // but withhold the income entry and due deduction until a Super
  // Admin/Admin reviews it via POST /:id/resolve-flag below.
  //
  // The student row is read INSIDE the transaction with FOR UPDATE. Reading
  // `due` before the transaction (as this used to) let two simultaneous
  // payments for one student both see the same old due, both pass the
  // conflict check, and the second UPDATE overwrite the first — collected
  // money booked as income but due only reduced once. Now the second request
  // waits for the first to commit and sees the real, updated due.
  //
  // receipt is generated inside the transaction via an atomic
  // UPDATE ... RETURNING on receipt_counters, so two concurrent payment
  // requests can never both compute the same next number the way the old
  // "SELECT MAX(id) FROM payments" (done before the transaction, with no
  // retry) could. A flagged payment still gets a real receipt number (it's a
  // real record awaiting review, not a no-op).
  let outcome;
  try {
    outcome = await db.withTransaction(async (tx) => {
      const student = await tx.get("SELECT id, name, roll, due FROM students WHERE id = $1 FOR UPDATE", [studentId]);
      if (!student) throw httpError(404, "Student not found");

      const currentDue = Number(student.due || 0);
      // Same student, day and amount again: usually two people took the same fee.
      const twin = req.body.confirmDuplicate === true ? null : await tx.get(
        `SELECT id, receipt FROM payments
          WHERE "studentId" = $1 AND amount = $2 AND date = $3 AND status <> 'Voided' ORDER BY id DESC LIMIT 1`,
        [studentId, payAmount, date]
      );
      const expected = computePaymentOutcome(currentDue, payAmount);
      // Someone is at the counter: ask them. A fee queued offline was already
      // taken, so it is kept and an admin decides (like due already 0).
      if (twin && !expected.isConflict && !wasQueued) {
        throw Object.assign(httpError(409, `আজ এই ছাত্রের ৳${payAmount} একবার জমা হয়েছে (রসিদ ${twin.receipt})`), { twin });
      }
      const isConflict = expected.isConflict || !!twin;
      const status = isConflict ? "Flagged" : expected.status;
      if (!isConflict && isOverpayment(currentDue, payAmount)) {
        throw httpError(400, overpaymentMessage(currentDue));
      }
      const flagReason = twin
        ? `একই দিনে এই শিক্ষার্থীর ৳${payAmount} আগেও জমা হয়েছে (রসিদ ${twin.receipt}) — সম্ভবত দুইজন একই বেতন লিখেছেন।`
        : isConflict
        ? `এই শিক্ষার্থীর বকেয়া ইতিমধ্যে ০, কিন্তু ৳${payAmount} এর আরেকটি পেমেন্ট এসেছে — সম্ভবত অফলাইনে দুইজন একই বেতন নিয়েছেন।`
        : null;

      const receipt = await nextReceipt(tx, { table: "payments", key: "payment_receipt", prefix: `RCP-${today.slice(0, 4)}-`, pad: 3 });
      const payment = {
        studentId,
        student: student.name,
        roll: student.roll,
        amount: payAmount,
        date,
        receipt,
        method: method || "Cash",
        status,
        flagReason,
      };

      const result = await tx.run(
        `INSERT INTO payments ("studentId", student, roll, amount, date, receipt, method, status, "flagReason")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [payment.studentId, payment.student, payment.roll, payment.amount, payment.date, payment.receipt, payment.method, payment.status, payment.flagReason]
      );

      if (!isConflict) {
        await tx.run(
          `INSERT INTO income (category, amount, date, note, method, receipt, "studentId", status)
           VALUES ('Student Fee', $1, $2, $3, $4, $5, $6, 'Completed')`,
          [payAmount, date, `Fee from ${student.name}`, payment.method, receipt, studentId]
        );
        // Relative update (not "= newDue"): correct even if something else
        // touched due earlier in this same transaction.
        await tx.run("UPDATE students SET due = GREATEST(0, due - $1) WHERE id = $2", [payAmount, studentId]);
      }
      return { insertId: result.insertId, payment, isConflict };
    });
  } catch (err) {
    if (err?.twin) {
      return res.status(409).json({ error: err.message, code: "duplicate_payment", by: await lastActorName("payment", err.twin.id) });
    }
    if (err?.httpStatus) return res.status(err.httpStatus).json({ error: err.message });
    throw err;
  }
  const { insertId, payment, isConflict } = outcome;

  await recordAudit({
    action: isConflict ? "payment.flagged" : "payment.created",
    actor: req.user,
    entityType: "payment",
    entityId: insertId,
    label: isConflict
      ? `Flagged payment ৳${payment.amount} from ${payment.student} (Roll ${payment.roll}) — ${payment.flagReason}`
      : `Payment ৳${payment.amount} from ${payment.student} (Roll ${payment.roll})`,
    details: { studentId: payment.studentId, amount: payment.amount, method: payment.method, receipt: payment.receipt, status: payment.status },
  });

  if (isConflict) {
    await createNotification({
      type: "payment-flagged",
      title: "একটি পেমেন্ট পর্যালোচনা প্রয়োজন",
      body: `${payment.student} (রোল ${payment.roll}) — ${payment.flagReason}`,
      entityType: "payment",
      entityId: insertId,
      link: "/income",
      targetRoles: ["Admin", "Super Admin"],
    });
  }

  res.status(201).json({ id: insertId, ...payment });
}));

// List of payments awaiting review (see isConflict above). Kept as its own
// small endpoint rather than filtering the paginated GET / client-side,
// since a flagged entry could be on any page and there are normally very
// few of them.
router.get("/flagged", async (req, res) => {
  if (!isApprovalRole(req.user?.role)) return res.status(403).json({ error: "Approval access required" });
  const rows = await db.all(`SELECT * FROM payments WHERE status = 'Flagged' ORDER BY id DESC LIMIT 100`);
  res.json(rows);
});

// Super Admin/Admin resolves a flagged payment: "confirm" books it now
// (income entry + due deduction, computed against the student's CURRENT
// due since time has passed since it was queued); "void" marks it as not
// counted, keeping the row for the audit trail instead of deleting it
// (deleting would lose the receipt history — same lesson as the payments
// ON DELETE CASCADE issue elsewhere in this codebase).
router.post("/:id/resolve-flag", async (req, res) => {
  if (!isApprovalRole(req.user?.role)) return res.status(403).json({ error: "Approval access required" });
  const id = Number(req.params.id);
  const action = req.body?.action;
  if (action !== "confirm" && action !== "void") {
    return res.status(400).json({ error: "action must be 'confirm' or 'void'" });
  }

  const row = await db.get("SELECT * FROM payments WHERE id = $1", [id]);
  if (!row) return res.status(404).json({ error: "Payment not found" });
  if (row.status !== "Flagged") return res.status(400).json({ error: "Payment is not flagged" });

  if (action === "void") {
    // "AND status" makes this a no-op if someone else resolved it meanwhile.
    const voided = await db.get(
      `UPDATE payments SET status = 'Voided', "flagReason" = $1 WHERE id = $2 AND status = 'Flagged' RETURNING id`,
      [`${row.flagReason || ""} (বাতিল করেছেন ${req.user?.name || "Admin"})`.trim(), id]
    );
    if (!voided) return res.status(409).json({ error: ALREADY_RESOLVED });
    await recordAudit({
      action: "payment.flag-voided",
      actor: req.user,
      entityType: "payment",
      entityId: id,
      label: `Voided flagged payment ৳${row.amount} from ${row.student} (Roll ${row.roll})`,
      details: { amount: row.amount, studentId: row.studentId },
    });
    return res.json({ ok: true, status: "Voided" });
  }

  // Student row locked inside the transaction (same reason as POST / above):
  // the due used for the deduction must be the real, current one.
  const outcome = await db.withTransaction(async (tx) => {
    // Lock the payment and re-check: two admins confirming at once must not
    // book the income twice.
    const current = await tx.get("SELECT status FROM payments WHERE id = $1 FOR UPDATE", [id]);
    if (current?.status !== "Flagged") return null;
    const student = await tx.get("SELECT id, due FROM students WHERE id = $1 FOR UPDATE", [row.studentId]);
    const { newDue, status: finalStatus } = computeDueAfterPayment(Number(student?.due || 0), row.amount);
    await tx.run(`UPDATE payments SET status = $1, "flagReason" = NULL WHERE id = $2`, [finalStatus, id]);
    await tx.run(
      `INSERT INTO income (category, amount, date, note, method, receipt, "studentId", status)
       VALUES ('Student Fee', $1, $2, $3, $4, $5, $6, 'Completed')`,
      [row.amount, row.date, `Fee from ${row.student} (পর্যালোচনার পর নিশ্চিত)`, row.method, row.receipt, row.studentId]
    );
    if (student) await tx.run("UPDATE students SET due = GREATEST(0, due - $1) WHERE id = $2", [row.amount, row.studentId]);
    return { newDue, finalStatus };
  });
  if (!outcome) return res.status(409).json({ error: ALREADY_RESOLVED });
  const { newDue, finalStatus } = outcome;

  await recordAudit({
    action: "payment.flag-confirmed",
    actor: req.user,
    entityType: "payment",
    entityId: id,
    label: `Confirmed flagged payment ৳${row.amount} from ${row.student} (Roll ${row.roll})`,
    details: { amount: row.amount, studentId: row.studentId, newDue },
  });

  res.json({ ok: true, status: finalStatus });
});

// BUSINESS_READINESS_ROADMAP.md Phase 8D — "fee-due-reminder", manual/
// on-demand variant (user's explicit choice over an automatic cron — see
// docs/CURRENT_TASK.md: no new dependency like node-cron needed, and the
// threshold is simply "any due > 0", not a separate amount/day cutoff).
// Admin/Accountant (the "income" permission already required by
// router.use above) presses a button; this SMSes every student's
// guardian who currently has due > 0, best-effort via the existing
// sendGuardianSms() (Phase 8C) — same "never throws" contract already
// used by routes/results.js's publish hook: no phone on file, the
// institution's plan not including "sms", an empty SMS wallet, or a
// provider error all just count as "not sent" and move on to the next
// student, they never fail this request.
router.post("/send-due-reminders", async (req, res) => {
  const students = await db.all(
    `SELECT id, name, roll, class, due, phone FROM students WHERE due > 0 ORDER BY id`
  );

  let sent = 0;
  let noPhone = 0;
  let notSent = 0;
  for (const student of students) {
    if (!student.phone) {
      noPhone += 1;
      continue;
    }
    const result = await sendGuardianSms({
      to: student.phone,
      message: `${student.name} (রোল ${student.roll}) এর বকেয়া বেতন ৳${student.due}। অনুগ্রহ করে দ্রুত পরিশোধ করুন।`,
      reference: `fee-due-reminder:${student.id}`,
      notificationType: "feeDueReminder",
    });
    if (result.sent) sent += 1;
    else notSent += 1;
  }

  await recordAudit({
    action: "payment.due-reminders-sent",
    actor: req.user,
    entityType: "payment",
    label: `বকেয়া reminder: ${students.length} জন বকেয়া, ${sent} জনকে SMS পাঠানো হয়েছে`,
    details: { totalDue: students.length, sent, noPhone, notSent },
  });

  res.json({ totalDue: students.length, sent, noPhone, notSent });
});

// Exposed for unit testing only; does not affect route behavior.
router.clampInt = clampInt;

module.exports = router;
