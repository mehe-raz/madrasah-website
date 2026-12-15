// প্রতিষ্ঠান → প্ল্যাটফর্ম সুপার অ্যাডমিনকে বার্তা (institution side).
// Admin + Super Admin of the institution only. The platform side lives in
// routes/platform.js (/api/platform/support/*). Data: lib/support.js.
const express = require("express");
const rateLimit = require("express-rate-limit");
const tenantContext = require("../tenantContext");
const support = require("../lib/support");
const { threadCreateSchema, messageSchema, idParamSchema } = require("../lib/supportSchemas");
const { validate } = require("../middleware/validate");
const { isApprovalRole } = require("../lib/deleteRequests");
const { recordAudit } = require("../lib/auditLog");

const router = express.Router();

// Defense-in-depth, same pattern as routes/recycleBin.js: no ROUTE_PERMISSION
// entry, the check lives here.
router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Login required" });
  if (!isApprovalRole(req.user.role)) return res.status(403).json({ error: "Admin or Super Admin access required" });
  next();
});

// Messages cost the operator attention (and an e-mail each), so cap sending.
const sendLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `support:${tenantContext.get()?.institution?.id || "x"}:${req.user?.id || "x"}`,
  message: { error: "অল্প সময়ে অনেক বার্তা পাঠানো হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।" },
});

// Only a multi-tenant deployment has a platform operator to write to.
function institutionOf(req, res) {
  const inst = tenantContext.get()?.institution;
  if (!inst?.id) {
    res.status(404).json({ error: "এই ডিপ্লয়মেন্টে প্ল্যাটফর্মকে বার্তা পাঠানোর সুবিধা চালু নেই।" });
    return null;
  }
  return inst;
}

function parseId(req, res) {
  const parsed = idParamSchema.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed" });
    return null;
  }
  return parsed.data.id;
}

router.get("/status", (req, res) => {
  res.json({ enabled: Boolean(tenantContext.get()?.institution?.id) });
});

router.get("/threads", async (req, res) => {
  const inst = institutionOf(req, res);
  if (!inst) return;
  const items = await support.listForInstitution(inst.id);
  res.json({ items, unread: items.reduce((n, t) => n + (t.institutionUnread > 0 ? 1 : 0), 0) });
});

router.post("/threads", sendLimiter, validate(threadCreateSchema), async (req, res) => {
  const inst = institutionOf(req, res);
  if (!inst) return;
  const { subject, category, body } = req.body;
  const id = await support.createThread({ institutionId: inst.id, subject, category, body, user: req.user });
  await recordAudit({
    action: "support.thread_created",
    actor: req.user,
    entityType: "support_thread",
    entityId: id,
    label: `Message to platform: ${subject}`,
  });
  // Fire and forget: a mail problem must never fail the send.
  support.notifyPlatformOwner({ institution: inst, subject, category, body }).catch(() => {});
  res.status(201).json(await support.getForInstitution(inst.id, id));
});

router.get("/threads/:id", async (req, res) => {
  const inst = institutionOf(req, res);
  const id = inst && parseId(req, res);
  if (!id) return;
  res.json(await support.getForInstitution(inst.id, id));
});

router.post("/threads/:id/messages", sendLimiter, validate(messageSchema), async (req, res) => {
  const inst = institutionOf(req, res);
  const id = inst && parseId(req, res);
  if (!id) return;
  await support.addMessage({ threadId: id, institutionId: inst.id, sender: "institution", senderName: req.user.name, body: req.body.body });
  const detail = await support.getForInstitution(inst.id, id);
  support
    .notifyPlatformOwner({ institution: inst, subject: detail.thread.subject, category: detail.thread.category, body: req.body.body })
    .catch(() => {});
  res.json(detail);
});

// The institution can mark its own problem as solved; a later message reopens it.
router.post("/threads/:id/close", async (req, res) => {
  const inst = institutionOf(req, res);
  const id = inst && parseId(req, res);
  if (!id) return;
  await support.setStatus({ threadId: id, institutionId: inst.id, status: "closed" });
  res.json(await support.getForInstitution(inst.id, id));
});

module.exports = router;
