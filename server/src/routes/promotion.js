// Year-end class promotion API — mounted at /api/students/promotion in
// index.js BEFORE /api/students (so "promotion" is never read as a student id).
// Admin + Super Admin only. See lib/promotion.js for what a promotion changes.
const express = require("express");
const { z } = require("zod");
const db = require("../db");
const { isApprovalRole } = require("../lib/deleteRequests");
const { recordAudit } = require("../lib/auditLog");
const { idempotent } = require("../middleware/idempotency");
const { bdDate } = require("../lib/bdTime");
const { getClassTree, flattenClassTree } = require("../lib/classTree");
const promotion = require("../lib/promotion");

const router = express.Router();

// Defense-in-depth (same pattern as routes/recycleBin.js): there is no
// ROUTE_PERMISSION entry of its own — /api/students already requires "students".
router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Login required" });
  if (!isApprovalRole(req.user.role)) return res.status(403).json({ error: "Admin or Super Admin access required" });
  next();
});

function fail(res, err) {
  if (err instanceof promotion.PromotionError) return res.status(err.status).json({ error: err.message });
  console.error("[promotion]", err.message);
  return res.status(500).json({ error: "প্রমোশন সম্পন্ন করা যায়নি" });
}

router.get("/preview", async (_req, res) => {
  try {
    const tree = await getClassTree();
    const leaves = flattenClassTree(tree);
    const next = promotion.suggestNextMap(leaves);
    const rows = await db.all(
      `SELECT class, COUNT(*)::int AS count FROM students WHERE status = 'Active' GROUP BY class ORDER BY class`
    );
    const known = new Set(leaves.map((l) => l.en));
    const classes = leaves
      .map((l) => ({
        en: l.en,
        bn: l.bn,
        bnPath: l.bnPath,
        count: rows.find((r) => r.class === l.en)?.count || 0,
        suggestedNext: next[l.en]?.next || null,
      }))
      .filter((c) => c.count > 0);
    const unknownClasses = rows.filter((r) => r.class && !known.has(r.class));
    res.json({
      academicYear: await promotion.suggestAcademicYear(Number(bdDate().slice(0, 4))),
      classes,
      targets: leaves.map((l) => ({ en: l.en, bn: l.bn, bnPath: l.bnPath })),
      unknownClasses,
      lastRun: promotion.summarizeRun(await promotion.readLastRun()),
    });
  } catch (err) {
    fail(res, err);
  }
});

router.get("/class-students", async (req, res) => {
  try {
    const cls = String(req.query.class || "").trim();
    if (!cls) return res.status(400).json({ error: "ক্লাস আবশ্যক" });
    const rows = await db.all(
      `SELECT id, name, roll FROM students WHERE status = 'Active' AND class = $1 ORDER BY roll, id`,
      [cls]
    );
    res.json(rows);
  } catch (err) {
    fail(res, err);
  }
});

const applySchema = z.object({
  academicYear: z.string().trim().min(1).max(20),
  mappings: z.record(z.string().max(80), z.string().max(80)),
  holdBackIds: z.array(z.number().int().positive()).max(20000).default([]),
});

router.post(
  "/apply",
  idempotent(async (req, res) => {
    const parsed = applySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "তথ্য সঠিক নয়" });
    try {
      const result = await promotion.applyPromotion({
        tree: await getClassTree(),
        ...parsed.data,
        actor: req.user,
      });
      await recordAudit({
        action: "students.promoted",
        actor: req.user,
        entityType: "student",
        label: `Class promotion ${result.academicYear}: ${result.counts.promoted} promoted, ${result.counts.graduated} graduated, ${result.counts.stayed} unchanged`,
        details: JSON.stringify(result.counts),
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      fail(res, err);
    }
  })
);

router.post(
  "/undo",
  idempotent(async (req, res) => {
    try {
      const result = await promotion.undoLastPromotion();
      await recordAudit({
        action: "students.promotion_undone",
        actor: req.user,
        entityType: "student",
        label: `Undid class promotion ${result.academicYear}: ${result.reverted} reverted, ${result.skipped} left as edited`,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      fail(res, err);
    }
  })
);

module.exports = router;
