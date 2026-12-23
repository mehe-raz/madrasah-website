const express = require("express");
const db = require("../db");
const { createDeleteRequest, isApprovalRole } = require("../lib/deleteRequests");
const { requirePermission } = require("../middleware/rbac");
const { requirePlanFeature } = require("../middleware/planGate");
const { recordAudit, lastActorName } = require("../lib/auditLog");
const { findEditConflicts, findDeleteConflicts, conflictMessage, splitBase } = require("../lib/editConflict");
const { deleteToBin } = require("../lib/recycleBin");
const { validate } = require("../middleware/validate");
const { expenseCreateSchema, expenseUpdateSchema } = require("../lib/opsSchemas");
const { bdDate } = require("../lib/bdTime");
const { idempotent } = require("../middleware/idempotency");

const router = express.Router();
// Defense-in-depth: don't rely solely on the global rbacMiddleware in index.js.
router.use(requirePermission("expenses"));
// Phase 6: expense tracking is a Standard+ plan feature.
router.use(requirePlanFeature("expenses"));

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

// Totals + by-category breakdown for the Expenses screen's summary cards,
// computed in SQL instead of requiring the full row set on the client.
router.get("/summary", async (req, res) => {
  const { from, to } = req.query;
  const params = [];
  let where = "";
  if (from && to) {
    params.push(from, to);
    where = `WHERE date >= $1 AND date <= $2`;
  }
  const [totalRow, catRows] = await Promise.all([
    db.get(`SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::int AS total FROM expenses ${where}`, params),
    db.all(`SELECT cat, COALESCE(SUM(amount), 0)::int AS total FROM expenses ${where} GROUP BY cat ORDER BY total DESC`, params),
  ]);
  res.json({
    total: totalRow?.total || 0,
    count: totalRow?.count || 0,
    byCategory: catRows.map((r) => ({ cat: r.cat, total: r.total })),
  });
});

router.get("/", async (req, res) => {
  const { from, to } = req.query;
  const { limit, page, paginate } = parseListOptions(req.query);
  const conditions = [];
  const params = [];
  if (from && to) {
    params.push(from, to);
    conditions.push(`date >= $${params.length - 1} AND date <= $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  if (paginate) {
    const totalRow = await db.get(`SELECT COUNT(*)::int AS total FROM expenses ${where}`, params);
    const total = totalRow?.total || 0;
    const offset = (page - 1) * limit;
    const rows = await db.all(
      `SELECT * FROM expenses ${where} ORDER BY id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    return res.json({
      items: rows,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  }

  const rows = await db.all(`SELECT * FROM expenses ${where} ORDER BY id DESC`, params);
  res.json(rows);
});

router.post("/", validate(expenseCreateSchema), idempotent(async (req, res) => {
  const { cat, amount: amt, note } = req.body;
  // Bangladesh date (see routes/payments.js) — UTC put early-morning entries on the previous day.
  const date = req.body.date || bdDate();
  const result = await db.run(
    "INSERT INTO expenses (cat, amount, date, note) VALUES ($1, $2, $3, $4) RETURNING id",
    [cat, amt, date, note || ""]
  );
  await recordAudit({
    action: "expense.created",
    actor: req.user,
    entityType: "expense",
    entityId: result.insertId,
    label: `Expense ৳${amt} - ${cat}`,
    details: { cat, amount: amt, note: note || "" },
  });
  res.status(201).json({ id: result.insertId, cat, amount: amt, date, note: note || "" });
}));

const GONE = "এই এন্ট্রিটি আর নেই, কেউ আগেই মুছে ফেলেছেন।";

router.patch("/:id", validate(expenseUpdateSchema), idempotent(async (req, res) => {
  const { base, rest: changes } = splitBase(req.body);
  // Locked, so two edits at the same moment are compared one after the other.
  const result = await db.withTransaction(async (tx) => {
    const existing = await tx.get("SELECT * FROM expenses WHERE id = $1 FOR UPDATE", [req.params.id]);
    if (!existing) return {};
    const conflicts = findEditConflicts(existing, changes, base);
    if (conflicts.length) return { existing, conflicts };
    await tx.run(
      `UPDATE expenses SET cat = COALESCE($1, cat), amount = COALESCE($2, amount),
         note = COALESCE($3, note), date = COALESCE($4, date) WHERE id = $5`,
      [changes.cat ?? null, changes.amount ?? null, changes.note ?? null, changes.date ?? null, existing.id]
    );
    return { existing, updated: await tx.get("SELECT * FROM expenses WHERE id = $1", [existing.id]) };
  });
  const { existing, updated, conflicts } = result;
  if (!existing) return res.status(404).json({ error: GONE });
  if (conflicts) {
    return res.status(409).json({ error: conflictMessage(conflicts), conflicts, by: await lastActorName("expense", existing.id) });
  }
  await recordAudit({
    action: "expense.updated",
    actor: req.user,
    entityType: "expense",
    entityId: existing.id,
    label: `Updated expense ৳${updated.amount} - ${updated.cat}`,
    details: {
      before: { cat: existing.cat, amount: existing.amount, date: existing.date },
      after: { cat: updated.cat, amount: updated.amount, date: updated.date },
    },
  });
  res.json(updated);
}));

router.delete("/:id", idempotent(async (req, res) => {
  const existing = await db.get("SELECT * FROM expenses WHERE id = $1", [req.params.id]);
  if (!existing) return res.status(404).json({ error: GONE });

  const conflicts = findDeleteConflicts(existing, splitBase(req.body).base, ["cat", "amount", "date"]);
  if (conflicts.length) {
    return res.status(409).json({ error: conflictMessage(conflicts), conflicts, by: await lastActorName("expense", existing.id) });
  }

  if (!isApprovalRole(req.user?.role)) {
    const request = await createDeleteRequest({
      entityType: "expense",
      entityId: Number(req.params.id),
      label: `${existing.cat} - ${existing.date}`,
      amount: existing.amount,
      user: req.user,
    });
    return res.status(202).json({ ok: true, pendingApproval: true, request });
  }

  const result = await deleteToBin("expense", existing.id, req.user);
  if (!result.deleted) return res.status(404).json({ error: GONE });
  await recordAudit({
    action: "expense.deleted",
    actor: req.user,
    entityType: "expense",
    entityId: Number(req.params.id),
    label: `Deleted expense ৳${existing.amount} - ${existing.cat}`,
  });
  res.json({ ok: true });
}));

module.exports = router;
