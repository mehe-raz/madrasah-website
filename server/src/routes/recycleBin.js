// Recycle bin API (docs/COMPANY_BACKUP_PLAN.md, ধাপ ৪-ক).
// Admin + Super Admin may list and restore; only Super Admin may delete
// permanently. The snapshot itself (can contain password hashes) is never sent.
const express = require("express");
const recycleBin = require("../lib/recycleBin");
const { idParamSchema, listQuerySchema } = require("../lib/recycleBinSchemas");
const { isApprovalRole } = require("../lib/deleteRequests");
const { recordAudit } = require("../lib/auditLog");

const router = express.Router();

// Defense-in-depth, same pattern as routes/backup.js: not left to the global
// rbacMiddleware alone (there is deliberately no ROUTE_PERMISSION entry).
router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Login required" });
  if (!isApprovalRole(req.user.role)) return res.status(403).json({ error: "Admin or Super Admin access required" });
  next();
});

function parseParams(req, res) {
  const parsed = idParamSchema.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed" });
    return null;
  }
  return parsed.data;
}

router.get("/", async (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
  const items = await recycleBin.listBin(parsed.data);
  res.json({ retentionDays: recycleBin.RETENTION_DAYS, items });
});

router.post("/:id/restore", async (req, res) => {
  const params = parseParams(req, res);
  if (!params) return;
  try {
    const result = await recycleBin.restoreFromBin(params.id, req.user);
    await recordAudit({
      action: "recycle.restored",
      actor: req.user,
      entityType: result.entityType,
      entityId: result.entityId,
      label: `Restored from recycle bin: ${result.label}`,
      details: Object.keys(result.skipped).length ? { skipped: result.skipped } : "",
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

router.delete("/:id", async (req, res) => {
  if (req.user.role !== "Super Admin") return res.status(403).json({ error: "Only Super Admin can delete permanently" });
  const params = parseParams(req, res);
  if (!params) return;
  const removed = await recycleBin.deleteFromBin(params.id);
  if (!removed) return res.status(404).json({ error: "রিসাইকেল বিনে এই আইটেম নেই" });
  await recordAudit({
    action: "recycle.purged_manual",
    actor: req.user,
    entityType: "recycle_bin",
    entityId: params.id,
    label: `Permanently deleted recycle-bin item #${params.id}`,
  });
  res.json({ ok: true });
});

module.exports = router;
