const express = require("express");
const db = require("../db");
const { getIncomeCategories, setIncomeCategories } = require("../lib/incomeCategories");
const { createDeleteRequest, isApprovalRole } = require("../lib/deleteRequests");
const { requirePermission } = require("../middleware/rbac");
const { requirePlanFeature } = require("../middleware/planGate");
const { nextReceipt } = require("../lib/receiptCounter");
const { recordAudit, lastActorName } = require("../lib/auditLog");
const { findEditConflicts, findDeleteConflicts, conflictMessage, splitBase } = require("../lib/editConflict");
const { deleteToBin } = require("../lib/recycleBin");
const { validate } = require("../middleware/validate");
const { isOverpayment, overpaymentMessage, httpError } = require("../lib/paymentLogic");
const { bdDate } = require("../lib/bdTime");
const { idempotent } = require("../middleware/idempotency");
const { incomeCreateSchema, incomeUpdateSchema } = require("../lib/financeSchemas");

const router = express.Router();
// Defense-in-depth: don't rely solely on the global rbacMiddleware in index.js.
router.use(requirePermission("income"));
// Phase 6: same Income screen as payments.js (tabs share one page client-side).
router.use(requirePlanFeature("feesCollection"));

router.get("/categories", async (_req, res) => {
  res.json(await getIncomeCategories());
});

router.get("/summary", async (req, res) => {
  const { from, to } = req.query;
  const params = [];
  let where = "";
  if (from && to) {
    params.push(from, to);
    where = `WHERE date >= $1 AND date <= $2`;
  }
  const [totalRow, catRows] = await Promise.all([
    db.get(`SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::int AS total FROM income ${where}`, params),
    db.all(`SELECT category, COALESCE(SUM(amount), 0)::int AS total FROM income ${where} GROUP BY category ORDER BY total DESC`, params),
  ]);
  res.json({
    total: totalRow?.total || 0,
    count: totalRow?.count || 0,
    byCategory: catRows.map((r) => ({ cat: r.category, total: r.total })),
  });
});

router.put("/categories", async (req, res) => {
  const { categories } = req.body;
  if (!Array.isArray(categories)) return res.status(400).json({ error: "categories array required" });
  try {
    res.json(await setIncomeCategories(categories));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseListOptions(query) {
  const limit = clampInt(query.limit, 25, 1, 500);
  const page = clampInt(query.page, 1, 1, 100000);
  const paginate = query.paginate === "1" || query.paginate === "true" || query.page != null || query.limit != null;
  return { limit, page, paginate };
}

router.get("/", async (req, res) => {
  const { from, to, category } = req.query;
  const { limit, page, paginate } = parseListOptions(req.query);
  let sql = `SELECT i.id, i.category, i.amount, i.date, i.note, i.method, i.receipt, i."studentId", i.status, s.name as "studentName", s.roll as "studentRoll"
       FROM income i LEFT JOIN students s ON s.id = i."studentId"`;
  const conditions = [];
  const params = [];
  if (from && to) {
    params.push(from, to);
    conditions.push(`i.date >= $${params.length - 1} AND i.date <= $${params.length}`);
  }
  if (category) {
    params.push(category);
    conditions.push(`i.category = $${params.length}`);
  }
  if (conditions.length) sql += ` WHERE ${conditions.join(" AND ")}`;
  sql += " ORDER BY i.id DESC";

  if (paginate) {
    const totalRow = await db.get(`SELECT COUNT(*)::int AS total FROM income i ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}`, params);
    const total = totalRow?.total || 0;
    const offset = (page - 1) * limit;
    const rows = await db.all(`${sql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset]);
    return res.json({
      items: rows.map((r) => ({
        id: r.id,
        category: r.category,
        amount: r.amount,
        date: r.date,
        note: r.note,
        method: r.method,
        receipt: r.receipt,
        studentId: r.studentId,
        student: r.studentName,
        roll: r.studentRoll,
        status: r.status,
      })),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  }

  const rows = await db.all(sql, params);
  res.json(
    rows.map((r) => ({
      id: r.id,
      category: r.category,
      amount: r.amount,
      date: r.date,
      note: r.note,
      method: r.method,
      receipt: r.receipt,
      studentId: r.studentId,
      student: r.studentName,
      roll: r.studentRoll,
      status: r.status,
    }))
  );
});

router.post("/", validate(incomeCreateSchema), idempotent(async (req, res) => {
  const { category, amount, note, method, studentId, date } = req.body;
  const CATEGORIES = await getIncomeCategories();
  if (!category || !CATEGORIES.includes(category)) {
    return res.status(400).json({ error: "Invalid category" });
  }
  const amt = amount;

  const entryDate = date || bdDate();
  // Receipt prefix = the CURRENT (Bangladesh) year, even for a back-dated entry — same as before.
  const year = bdDate().slice(0, 4);

  let insertId;
  try {
    insertId = await db.withTransaction(async (tx) => {
      // Student row locked inside the transaction (FOR UPDATE) so a Student
      // Fee entry and a simultaneous payment for the same student can't both
      // act on the same stale `due`.
      let student = null;
      if (studentId) {
        student = await tx.get("SELECT * FROM students WHERE id = $1 FOR UPDATE", [studentId]);
        if (!student) throw httpError(404, "Student not found");
      }

      // A "Student Fee" entry made here (instead of via the Payments module)
      // mirrors into `payments` below — and from here on, both rows share
      // ONE receipt (the RCP- one), the same way payments.js's own mirror
      // does it (see the POST / there: it reuses its own receipt for the
      // income row it creates). That shared receipt is what lets PATCH/DELETE
      // below find and keep the paired row in sync instead of one going
      // stale.
      const isFeeForStudent = student && category === "Student Fee";

      // Same rule as routes/payments.js: a fee can't exceed the student's due
      // (the excess would vanish from the books and a later delete/edit would
      // inflate due), and a fee for a student whose due is already 0 is the
      // "double collection" case payments.js sends to the Flagged review
      // queue — this screen has no such queue, so refuse and point there.
      if (isFeeForStudent) {
        const currentDue = Number(student.due || 0);
        if (currentDue <= 0) {
          throw httpError(400, "এই শিক্ষার্থীর বকেয়া ইতিমধ্যে ০। বেতন আদায় ফিস/পেমেন্ট পাতা থেকে করুন, অথবা ক্যাটাগরি 'Student Fee' ছাড়া অন্য কিছু দিন।");
        }
        if (isOverpayment(currentDue, amt)) throw httpError(400, overpaymentMessage(currentDue));
      }

      const receipt = isFeeForStudent
        ? await nextReceipt(tx, { table: "payments", key: "payment_receipt", prefix: `RCP-${year}-`, pad: 3 })
        : await nextReceipt(tx, { table: "income", key: "income_receipt", prefix: `INC-${year}-`, pad: 4 });

      const result = await tx.run(
        `INSERT INTO income (category, amount, date, note, method, receipt, "studentId", status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [category, amt, entryDate, note || "", method || "Cash", receipt, studentId || null, "Completed"]
      );

      if (isFeeForStudent) {
        const newDue = Math.max(0, Number(student.due || 0) - amt);
        await tx.run("UPDATE students SET due = GREATEST(0, due - $1) WHERE id = $2", [amt, studentId]);

        await tx.run(
          `INSERT INTO payments ("studentId", student, roll, amount, date, receipt, method, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [studentId, student.name, student.roll, amt, entryDate, receipt, method || "Cash", newDue === 0 ? "Completed" : "Partial"]
        );
      }

      return result.insertId;
    });
  } catch (err) {
    if (err?.httpStatus) return res.status(err.httpStatus).json({ error: err.message });
    throw err;
  }

  const row = await db.get("SELECT * FROM income WHERE id = $1", [insertId]);
  await recordAudit({
    action: "income.created",
    actor: req.user,
    entityType: "income",
    entityId: row.id,
    label: `Recorded income: ${row.receipt} — ${row.category}, ৳${row.amount}`,
    details: { category: row.category, amount: row.amount, studentId: row.studentId },
  });
  res.status(201).json(row);
}));

const GONE = "এই এন্ট্রিটি আর নেই, কেউ আগেই মুছে ফেলেছেন।";

router.patch("/:id", validate(incomeUpdateSchema), idempotent(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.get("SELECT * FROM income WHERE id = $1", [id]);
  if (!existing) return res.status(404).json({ error: GONE });

  const { base, rest: changes } = splitBase(req.body);
  const conflicts = findEditConflicts(existing, changes, base);
  if (conflicts.length) {
    return res.status(409).json({ error: conflictMessage(conflicts), conflicts, by: await lastActorName("income", id) });
  }
  const { category, amount, note, method, date } = changes;
  const CATEGORIES = await getIncomeCategories();
  if (category && !CATEGORIES.includes(category)) {
    return res.status(400).json({ error: "Invalid category" });
  }

  const nextCategory = category ?? existing.category;
  const nextAmount = amount != null ? amount : existing.amount;
  const wasFee = existing.category === "Student Fee";
  const isFee = nextCategory === "Student Fee";

  // Moving an entry that belongs to a student into/out of "Student Fee" would
  // change that student's due without a matching payments row (or leave an
  // orphaned one behind). Refuse; delete and re-enter it instead.
  if (existing.studentId && wasFee !== isFee) {
    return res.status(400).json({
      error: "শিক্ষার্থীর সাথে যুক্ত এন্ট্রির ক্যাটাগরি 'Student Fee'-তে বা থেকে বদলানো যায় না। এন্ট্রিটি মুছে নতুন করে দিন।",
    });
  }

  try {
    await db.withTransaction(async (tx) => {
      // Lock the student first (same order as every other money path) so the
      // due we adjust below is the real current one.
      let currentDue = null;
      if (existing.studentId) {
        const stu = await tx.get("SELECT due FROM students WHERE id = $1 FOR UPDATE", [existing.studentId]);
        currentDue = Number(stu?.due || 0);
      }

      // Everything here was worked out from `existing`. If someone changed or
      // deleted the entry in between, start over (the outbox retries a 503).
      const now = await tx.get("SELECT category, amount FROM income WHERE id = $1 FOR UPDATE", [id]);
      if (!now || now.category !== existing.category || Number(now.amount) !== Number(existing.amount)) {
        throw httpError(503, "Service temporarily unavailable");
      }

      // Keep the linked student's due balance correct: undo the old effect on
      // due (if this entry used to count as a Student Fee payment) and apply
      // the new effect (if it still does), so editing an entry can't silently
      // leave the student's balance out of sync. Raising a fee beyond what the
      // student still owes is refused rather than clamped at 0 (a clamp can't
      // be undone later).
      let delta = 0;
      if (existing.studentId) {
        delta = (wasFee ? existing.amount : 0) - (isFee ? nextAmount : 0);
        if (currentDue + delta < 0) throw httpError(400, overpaymentMessage(currentDue + (wasFee ? existing.amount : 0)));
      }

      await tx.run(
        `UPDATE income SET
          category = COALESCE($1, category),
          amount = COALESCE($2, amount),
          note = COALESCE($3, note),
          method = COALESCE($4, method),
          date = COALESCE($5, date)
         WHERE id = $6`,
        [category ?? null, amount != null ? amount : null, note ?? null, method ?? null, date ?? null, id]
      );

      if (existing.studentId && delta !== 0) {
        await tx.run("UPDATE students SET due = due + $1 WHERE id = $2", [delta, existing.studentId]);
      }

      // income.js's own POST mints one shared receipt for a Student-Fee entry
      // and its mirrored payments row (see POST / above), so editing
      // amount/method/date here must also update that payments row, or the
      // receipt would show one amount in Fees/Payments and another in
      // Income. Its Partial/Completed status is recomputed from the student's
      // due after this edit. Only applies when this entry was (and still is)
      // a Student Fee entry.
      if (wasFee && isFee && existing.receipt) {
        const dueAfter = currentDue == null ? null : currentDue + delta;
        const nextStatus = dueAfter == null ? null : dueAfter === 0 ? "Completed" : "Partial";
        await tx.run(
          `UPDATE payments SET amount = COALESCE($1, amount), method = COALESCE($2, method), date = COALESCE($3, date),
             status = COALESCE($5, status)
           WHERE receipt = $4`,
          [amount != null ? amount : null, method ?? null, date ?? null, existing.receipt, nextStatus]
        );
      }
    });
  } catch (err) {
    if (err?.httpStatus) return res.status(err.httpStatus).json({ error: err.message });
    throw err;
  }

  const updated = await db.get("SELECT * FROM income WHERE id = $1", [id]);
  await recordAudit({
    action: "income.updated",
    actor: req.user,
    entityType: "income",
    entityId: id,
    label: `Updated income: ${updated.receipt} — ${updated.category}, ৳${updated.amount}`,
    details: { before: { category: existing.category, amount: existing.amount }, after: { category: updated.category, amount: updated.amount } },
  });
  res.json(updated);
}));

router.delete("/:id", idempotent(async (req, res) => {
  const id = Number(req.params.id);
  const existing = await db.get("SELECT * FROM income WHERE id = $1", [id]);
  if (!existing) return res.status(404).json({ error: GONE });

  const conflicts = findDeleteConflicts(existing, splitBase(req.body).base, ["category", "amount", "date"]);
  if (conflicts.length) {
    return res.status(409).json({ error: conflictMessage(conflicts), conflicts, by: await lastActorName("income", id) });
  }

  if (!isApprovalRole(req.user?.role)) {
    const request = await createDeleteRequest({
      entityType: "income",
      entityId: id,
      label: `${existing.receipt} - ${existing.category}`,
      amount: existing.amount,
      user: req.user,
    });
    return res.status(202).json({ ok: true, pendingApproval: true, request });
  }

  // Same shared-receipt invariant as PATCH above: a Student-Fee income row
  // has a matching payments row under the same receipt (see POST /). Delete
  // it too, in the same transaction, so approval-role's immediate delete
  // can't leave a payment sitting in Fees/Payments for an income entry that
  // no longer exists.
  // The same transaction (income + mirrored payment + student due) now also
  // snapshots everything into the recycle bin — see lib/recycleBin.js.
  const result = await deleteToBin("income", id, req.user);
  if (!result.deleted) return res.status(404).json({ error: GONE });
  await recordAudit({
    action: "income.deleted",
    actor: req.user,
    entityType: "income",
    entityId: id,
    label: `Deleted income: ${existing.receipt} — ${existing.category}, ৳${existing.amount}`,
  });
  res.json({ ok: true });
}));

module.exports = router;
