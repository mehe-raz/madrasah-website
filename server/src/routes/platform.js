// ============================================================================
// routes/platform.js  (Part 5 / 6 — Super-Admin panel)
// ============================================================================
// API for the platform/Super-Admin panel: platform-operator login, and
// CRUD-ish control over registry.institutions (list/create/suspend/etc).
// Talks ONLY to the registry schema via registryDb.js / tenantProvision.js —
// never touches any tenant_xxx schema directly, same separation of "control
// plane" vs "data plane" that Part 1 established. One narrow, deliberate
// exception: the "/sms-topups/*" routes (Phase 8D, near the bottom of this
// file) — see the comment block right above them for why manual SMS-wallet
// top-up approval has to cross that boundary and how it stays scoped to
// exactly one tenant at a time.
//
// Mounted in index.js BEFORE the tenant requireAuth/rbac chain, and is one
// of tenantResolve's isSkippedPath()s (middleware/tenantResolve.js already
// excludes /api/platform/*), so none of this depends on or interferes with
// MULTI_TENANT_MODE or any tenant's schema.
// ============================================================================

const express = require("express");
const bcrypt = require("bcryptjs");
const { clientLimiter, edgeLimiter } = require("../lib/clientIp");
const registryDb = require("../registryDb");
const tenantProvision = require("../tenantProvision");
const migrateTenants = require("../migrateTenants");
const billing = require("../billing");
const bkashGateway = require("../lib/bkashGateway");
const gatewayCrypto = require("../lib/gatewayCredentialCrypto");
const platformGatewayCredentials = require("../lib/platformGatewayCredentials");
const companyBackup = require("../lib/companyBackup");
const restoreTest = require("../lib/restoreTest");
const support = require("../lib/support");
const supportSchemas = require("../lib/supportSchemas");
const { validate } = require("../middleware/validate");
const { signPlatformToken, requirePlatformAuth, requirePlatformRole, cookieOptions } = require("../middleware/platformAuth");

const router = express.Router();

// Mirrors the reasoning behind routes/auth.js's loginLimiter: IP-based,
// only failed attempts count, so normal repeated use by the (few) platform
// admins is never penalized.
const platformLoginLimiter = clientLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: "Too many failed login attempts. Please try again later." },
});

const platformLoginEdgeLimiter = edgeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  skipSuccessfulRequests: true,
  message: { error: "Too many failed login attempts. Please try again later." },
});

function publicAdmin(row) {
  return { id: row.id, name: row.name, email: row.email, role: row.role || "super_admin" };
}

router.post("/auth/login", platformLoginEdgeLimiter, platformLoginLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required" });
  }
  const row = await registryDb.getPlatformAdminByEmail(email.trim().toLowerCase());
  if (!row) return res.status(401).json({ error: "Invalid email or password" });

  const ok = await bcrypt.compare(password, row.passwordHash);
  if (!ok) return res.status(401).json({ error: "Invalid email or password" });

  const token = signPlatformToken(row);
  res.cookie("platform_token", token, cookieOptions);
  res.json({ admin: publicAdmin(row) });
});

router.post("/auth/logout", (_req, res) => {
  res.clearCookie("platform_token", cookieOptions);
  res.json({ ok: true });
});

router.get("/auth/me", requirePlatformAuth, (req, res) => {
  res.json({
    admin: {
      id: req.platformAdmin.id,
      name: req.platformAdmin.name,
      email: req.platformAdmin.email,
      role: req.platformAdmin.role || "super_admin",
    },
  });
});

// Everything below requires a logged-in platform admin.
router.use(requirePlatformAuth);

// Global config, not tied to any single institution — currently just "how
// many days of trial does a brand-new self-signup account get" (read by
// the future public signup route). Any logged-in platform admin (including
// read-only "manager") can view it; only super_admin/admin can change it.
router.get("/settings", async (_req, res, next) => {
  try {
    const defaultTrialDays = await registryDb.getDefaultTrialDays();
    res.json({ defaultTrialDays });
  } catch (err) {
    next(err);
  }
});

router.patch("/settings/default-trial-days", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    const { days } = req.body || {};
    const defaultTrialDays = await registryDb.setDefaultTrialDays(days);
    await registryDb.logAction(null, req.platformAdmin.email, "default_trial_days_changed", { days: defaultTrialDays });
    res.json({ defaultTrialDays });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.get("/institutions", async (req, res, next) => {
  try {
    const { status } = req.query;
    if (status && !registryDb.STATUSES.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${registryDb.STATUSES.join(", ")}` });
    }
    const rows = await registryDb.listInstitutions({ status });
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

router.post("/institutions", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    const {
      name,
      code,
      contactName,
      contactPhone,
      plan,
      trialDays,
      adminName,
      adminEmail,
      adminPassword,
      institutionType,
    } = req.body || {};
    if (!name || !code || !adminEmail || !adminPassword) {
      return res.status(400).json({ error: "name, code, adminEmail and adminPassword are required" });
    }
    // docs/GENERAL_MODE_PLAN.md, Phase 2 — optional; provisionInstitution()
    // defaults to 'madrasah' (and registryDb.createInstitution() validates
    // the value) when this isn't sent, same as publicSignup.js.
    const institution = await tenantProvision.provisionInstitution({
      name,
      code,
      contactName,
      contactPhone,
      plan,
      trialDays,
      adminName,
      adminEmail,
      adminPassword,
      ...(institutionType ? { institutionType } : {}),
    });
    await registryDb.logAction(institution.id, req.platformAdmin.email, "institution_created_via_panel", {
      schema: institution.schema_name,
      institutionType: institution.institution_type,
    });
    res.status(201).json(institution);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.patch("/institutions/:id/status", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { status } = req.body || {};
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid institution id" });
    const updated = await registryDb.updateStatus(id, status);
    if (!updated) return res.status(404).json({ error: "Institution not found" });
    await registryDb.logAction(id, req.platformAdmin.email, "status_changed", { status });
    res.json(updated);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.patch("/institutions/:id/subscription", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid institution id" });
    const { plan, subscriptionEndsAt, billingModel, priceAmount } = req.body || {};
    if (billingModel && !["student", "flat"].includes(billingModel)) {
      return res.status(400).json({ error: "billingModel must be 'student' or 'flat'" });
    }
    let parsedPrice = null;
    if (priceAmount !== undefined && priceAmount !== null && priceAmount !== "") {
      parsedPrice = Number(priceAmount);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
        return res.status(400).json({ error: "priceAmount must be a non-negative number" });
      }
    }
    const updated = await registryDb.updateSubscription(id, {
      plan,
      subscriptionEndsAt,
      billingModel,
      priceAmount: parsedPrice,
    });
    if (!updated) return res.status(404).json({ error: "Institution not found" });
    await registryDb.logAction(id, req.platformAdmin.email, "subscription_changed", {
      plan,
      subscriptionEndsAt,
      billingModel,
      priceAmount: parsedPrice,
    });
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

// Sets or clears (send customDomain: "" or null) the domain an institution
// can be reached at instead of its <code>.rootDomain subdomain. This only
// updates the registry row that tenantResolve.js matches the request Host
// header against — it does NOT create the DNS record or the hosting
// platform's (Vercel/Render) domain entry, both of which still need to be
// done separately, once, outside this app.
router.patch("/institutions/:id/domain", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid institution id" });
    const { customDomain } = req.body || {};
    const updated = await registryDb.updateCustomDomain(id, customDomain);
    if (!updated) return res.status(404).json({ error: "Institution not found" });
    await registryDb.logAction(id, req.platformAdmin.email, "custom_domain_changed", { customDomain: updated.custom_domain });
    res.json(updated);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// Permanently deletes an institution: its tenant_xxx schema (all students,
// payments, users, etc.) is dropped and its registry row removed. This is
// irreversible, so the caller must re-send the institution's own `code` as
// `confirmCode` — a simple "are you sure" isn't enough for something this
// destructive, and this mirrors the "type to confirm" pattern used for
// dangerous actions elsewhere.
router.delete("/institutions/:id", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid institution id" });

    const institution = await registryDb.getInstitutionById(id);
    if (!institution) return res.status(404).json({ error: "Institution not found" });

    const { confirmCode } = req.body || {};
    if (!confirmCode || confirmCode !== institution.code) {
      return res.status(400).json({ error: "প্রতিষ্ঠান মুছে ফেলা নিশ্চিত করতে সঠিক কোড লিখুন" });
    }

    await registryDb.deleteInstitution(id);
    // institutionId is intentionally omitted (not passed as the FK column)
    // since the row it would reference no longer exists after the delete
    // above — it's kept in `detail` instead so the log entry still shows
    // which institution this was.
    await registryDb.logAction(null, req.platformAdmin.email, "institution_deleted", {
      institutionId: id,
      name: institution.name,
      code: institution.code,
      schema: institution.schema_name,
    });
    res.json({ ok: true });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.get("/audit-logs", async (req, res, next) => {
  try {
    const institutionId = req.query.institutionId ? Number(req.query.institutionId) : undefined;
    const { page, limit, from, to } = req.query;
    const result = await registryDb.listAuditLogs({ institutionId, page, limit, from, to });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Billing + Migration Tooling (Part 6 / 6)
// ============================================================================

router.get("/institutions/:id/payments", async (req, res, next) => {
  try {
    const institutionId = Number(req.params.id);
    if (!Number.isInteger(institutionId)) return res.status(400).json({ error: "Invalid institution id" });
    const { page, limit, from, to } = req.query;
    const result = await registryDb.listPayments({ institutionId, page, limit, from, to });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Records a manually-confirmed payment (see sql/registry_schema.sql comment
// on registry.payments for why this isn't a live gateway integration) and
// extends/reactivates the institution's subscription in one step.
router.post("/institutions/:id/payments", async (req, res, next) => {
  try {
    const institutionId = Number(req.params.id);
    if (!Number.isInteger(institutionId)) return res.status(400).json({ error: "Invalid institution id" });
    const { amount, currency, method, reference, periodDays, note } = req.body || {};
    if (!amount) return res.status(400).json({ error: "amount is required" });
    const payment = await registryDb.recordPayment(institutionId, {
      amount: Number(amount),
      currency,
      method,
      reference,
      periodDays: periodDays ? Number(periodDays) : undefined,
      recordedBy: req.platformAdmin.email,
      note,
    });
    await registryDb.logAction(institutionId, req.platformAdmin.email, "payment_recorded", {
      amount: payment.amount,
      method: payment.method,
      reference: payment.reference,
      coversUntil: payment.covers_until,
    });
    res.status(201).json(payment);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ============================================================================
// প্রতিষ্ঠানের বার্তা (support inbox) — institutions write to the platform
// operator from inside their app (routes/support.js); the operator reads and
// answers here. Any platform admin (incl. read-only "manager") can read;
// replying / closing needs super_admin/admin. Data: lib/support.js.
// ============================================================================

router.get("/support/threads", async (req, res, next) => {
  try {
    const parsed = supportSchemas.platformListQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
    const [items, summary] = await Promise.all([support.listForPlatform(parsed.data), support.summaryForPlatform()]);
    res.json({ summary, items });
  } catch (err) {
    next(err);
  }
});

router.get("/support/threads/:id", async (req, res, next) => {
  try {
    const parsed = supportSchemas.idParamSchema.safeParse(req.params);
    if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
    const detail = await support.getForPlatform(parsed.data.id);

    // For a "data problem" the first question is "do we have a good copy?" —
    // show the institution's backup + restore-test health beside the thread.
    // Best effort: never block reading the message.
    let backup = null;
    try {
      const code = detail.thread.institutionCode;
      const copy = (await companyBackup.listHealth()).find((r) => r.code === code);
      const test = (await restoreTest.listHealth()).find((r) => r.code === code);
      backup = {
        copy: copy ? { level: copy.health.level, message: copy.health.message, lastSuccessAt: copy.state?.lastSuccessAt || "" } : null,
        restoreTest: test ? { level: test.health.level, message: test.health.message, lastPassedAt: test.state?.lastPassedAt || "" } : null,
      };
    } catch (e) {
      console.warn("support thread backup health unavailable:", e.message);
    }
    res.json({ ...detail, backup });
  } catch (err) {
    next(err);
  }
});

router.post("/support/threads/:id/reply", requirePlatformRole("super_admin", "admin"), validate(supportSchemas.messageSchema), async (req, res, next) => {
  try {
    const parsed = supportSchemas.idParamSchema.safeParse(req.params);
    if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
    const threadId = parsed.data.id;
    const institutionId = await support.addMessage({
      threadId,
      sender: "platform",
      senderName: req.platformAdmin.name || req.platformAdmin.email,
      body: req.body.body,
    });
    const detail = await support.getForPlatform(threadId);
    await registryDb.logAction(institutionId, req.platformAdmin.email, "support_reply", { threadId });
    const inst = await registryDb.getInstitutionById(institutionId);
    if (inst) {
      support.notifyInstitutionOfReply({ institution: inst, threadId, subject: detail.thread.subject, body: req.body.body }).catch(() => {});
    }
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

router.post("/support/threads/:id/status", requirePlatformRole("super_admin", "admin"), validate(supportSchemas.platformStatusSchema), async (req, res, next) => {
  try {
    const parsed = supportSchemas.idParamSchema.safeParse(req.params);
    if (!parsed.success) return res.status(400).json({ error: "Validation failed" });
    await support.setStatus({ threadId: parsed.data.id, status: req.body.status });
    res.json(await support.getForPlatform(parsed.data.id));
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------------
// BUSINESS_READINESS_ROADMAP.md Phase 8D — SMS wallet manual top-up
// approval. sms_wallets/sms_transactions live in each tenant's own schema
// (Phase 8A), not the registry, so — unlike everything else in this file —
// these three routes DO reach into a specific tenant schema, via
// migrateTenants.withTenantSchema(schemaName, ...). That's a deliberate,
// narrow exception to this file's usual "registry only" rule (see the
// header comment), scoped to exactly one institution per call, never all
// of them — the opposite of migrations/run below, which intentionally
// touches every tenant at once.
// ----------------------------------------------------------------------------

// Lists every institution's *pending* sms_transactions rows (submitted by
// routes/sms.js's POST /topup-request) in one response, so the operator
// doesn't have to open each institution individually to find one Trx ID to
// verify. Loops tenant schemas one at a time — fine at this project's
// current scale (a handful to a few dozen tenants); would need a proper
// cross-schema query or a registry-side mirror table if that ever changes.
router.get("/sms-topups/pending", async (_req, res, next) => {
  try {
    const tenants = await migrateTenants.listTenantSchemas();
    const results = [];
    for (const tenant of tenants) {
      try {
        const rows = await migrateTenants.withTenantSchema(tenant.schemaName, (client) =>
          client
            .query(
              `SELECT id, "amountTaka", reference, "createdAt" FROM sms_transactions
               WHERE type = 'topup' AND status = 'pending' ORDER BY "createdAt" ASC`
            )
            .then((r) => r.rows)
        );
        for (const row of rows) {
          results.push({ institutionId: tenant.id, institutionCode: tenant.code, institutionName: tenant.name, ...row });
        }
      } catch (err) {
        console.error(`sms-topups/pending: failed reading ${tenant.schemaName}:`, err.message);
      }
    }
    res.json(results);
  } catch (err) {
    next(err);
  }
});

// Approves one pending top-up: credits sms_wallets.balance_taka by the
// requested amount and flips that one sms_transactions row to 'confirmed',
// in the same tenant-scoped transaction (withTenantSchema rolls back both
// writes together if either fails).
router.post("/sms-topups/:institutionId/:transactionId/approve", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    const institutionId = Number(req.params.institutionId);
    const transactionId = Number(req.params.transactionId);
    if (!Number.isInteger(institutionId) || !Number.isInteger(transactionId)) {
      return res.status(400).json({ error: "Invalid institution or transaction id" });
    }
    const institution = await registryDb.getInstitutionById(institutionId);
    if (!institution) return res.status(404).json({ error: "Institution not found" });

    const updated = await migrateTenants.withTenantSchema(institution.schema_name, async (client) => {
      const txRes = await client.query(
        `SELECT id, "amountTaka", status FROM sms_transactions WHERE id = $1 AND type = 'topup'`,
        [transactionId]
      );
      const tx = txRes.rows[0];
      if (!tx) {
        const err = new Error("Top-up request not found");
        err.status = 404;
        throw err;
      }
      if (tx.status !== "pending") {
        const err = new Error(`Already ${tx.status}`);
        err.status = 409;
        throw err;
      }
      await client.query(`UPDATE sms_transactions SET status = 'confirmed' WHERE id = $1`, [transactionId]);
      await client.query(`UPDATE sms_wallets SET balance_taka = balance_taka + $1, "updatedAt" = now()`, [tx.amountTaka]);
      const walletRes = await client.query(`SELECT balance_taka FROM sms_wallets LIMIT 1`);
      return { transactionId, amountTaka: tx.amountTaka, newBalance: walletRes.rows[0]?.balance_taka };
    });

    await registryDb.logAction(institutionId, req.platformAdmin.email, "sms_topup_approved", updated);
    res.json(updated);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// Rejects one pending top-up (e.g. the Trx ID didn't match any real bKash
// payment) — flips status to 'rejected', balance untouched.
router.post("/sms-topups/:institutionId/:transactionId/reject", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    const institutionId = Number(req.params.institutionId);
    const transactionId = Number(req.params.transactionId);
    if (!Number.isInteger(institutionId) || !Number.isInteger(transactionId)) {
      return res.status(400).json({ error: "Invalid institution or transaction id" });
    }
    const institution = await registryDb.getInstitutionById(institutionId);
    if (!institution) return res.status(404).json({ error: "Institution not found" });

    await migrateTenants.withTenantSchema(institution.schema_name, async (client) => {
      const txRes = await client.query(`SELECT id, status FROM sms_transactions WHERE id = $1 AND type = 'topup'`, [transactionId]);
      const tx = txRes.rows[0];
      if (!tx) {
        const err = new Error("Top-up request not found");
        err.status = 404;
        throw err;
      }
      if (tx.status !== "pending") {
        const err = new Error(`Already ${tx.status}`);
        err.status = 409;
        throw err;
      }
      await client.query(`UPDATE sms_transactions SET status = 'rejected' WHERE id = $1`, [transactionId]);
    });

    await registryDb.logAction(institutionId, req.platformAdmin.email, "sms_topup_rejected", { transactionId });
    res.json({ transactionId, status: "rejected" });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// Manually trigger the same sweep the background job (src/billing.js) runs
// on a schedule — useful right after changing BILLING_AUTOSUSPEND_INTERVAL_MINUTES,
// or just to see the effect immediately instead of waiting for the next tick.
router.post("/billing/expiry-scan", async (req, res, next) => {
  try {
    const suspended = await billing.runScanOnce();
    await registryDb.logAction(null, req.platformAdmin.email, "expiry_scan_triggered", {
      suspendedCount: suspended.length,
      suspended: suspended.map((i) => i.code),
    });
    res.json({ suspended });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// প্ল্যাটফর্মের নিজস্ব bKash গেটওয়ে (ad-hoc, docs/CURRENT_TASK.md — Phase
// 8E-এর ঠিক same connect/validate/encrypt প্যাটার্ন, কিন্তু institution_
// payment_gateways-এর বদলে registry.platform_gateway-তে, কারণ এটা কোনো
// নির্দিষ্ট প্রতিষ্ঠানের অ্যাকাউন্ট না — এটাই সেই গেটওয়ে যেটা দিয়ে প্রতিটা
// প্রতিষ্ঠান তাদের নিজের মাসিক সাবস্ক্রিপশন বিল পরিশোধ করে
// (routes/institutionBilling.js)। কানেক্ট/ডিসকানেক্ট শুধু super_admin —
// এটা টাকা কোথায় জমা হবে সেটার নিয়ন্ত্রণ, যেকোনো platform admin-এর হাতে
// থাকা উচিত না। status GET-এ requirePlatformRole নেই — read-only "manager"
// রোলও দেখতে পারবে, ঠিক /settings-এর মতো।
// ---------------------------------------------------------------------------
router.get("/billing/gateway/status", async (_req, res, next) => {
  try {
    const status = await platformGatewayCredentials.getPlatformGatewayStatus();
    res.json(status);
  } catch (err) {
    next(err);
  }
});

router.post("/billing/gateway/connect", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    if (!gatewayCrypto.isConfigured()) {
      return res.status(503).json({ error: "GATEWAY_CREDENTIAL_KEY সার্ভারে সেট করা নেই" });
    }

    const appKey = String(req.body?.appKey || "").trim();
    const appSecret = String(req.body?.appSecret || "").trim();
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "").trim();

    let result;
    try {
      result = await bkashGateway.grantToken({ appKey, appSecret, username, password });
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : "যাচাই করতে ব্যর্থ হয়েছে" };
    }

    if (!result.ok) {
      await platformGatewayCredentials.markPlatformGatewayFailed(result.error);
      await registryDb.logAction(null, req.platformAdmin.email, "platform_gateway.connect_failed", { error: result.error });
      return res.status(400).json({ connected: false, error: result.error });
    }

    await platformGatewayCredentials.saveConnectedPlatformGateway({ appKey, appSecret, username, password });
    await registryDb.logAction(null, req.platformAdmin.email, "platform_gateway.connected", {});
    res.json({ connected: true, provider: "bkash" });
  } catch (err) {
    next(err);
  }
});

router.post("/billing/gateway/disconnect", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    await platformGatewayCredentials.disconnectPlatformGateway();
    await registryDb.logAction(null, req.platformAdmin.email, "platform_gateway.disconnected", {});
    res.json({ connected: false });
  } catch (err) {
    next(err);
  }
});

// Lists every tenant schema currently in the registry, for the migration
// tool's "which institutions will this affect" preview before running SQL
// against all of them.
router.get("/migrations/tenants", requirePlatformRole("super_admin"), async (_req, res, next) => {
  try {
    const tenants = await migrateTenants.listTenantSchemas();
    res.json(tenants);
  } catch (err) {
    next(err);
  }
});

// Runs an arbitrary SQL statement across every tenant schema. Intentionally
// requires the operator to paste the exact SQL (no "run the latest schema
// file" shortcut) so nothing runs without the operator having read it first.
// Every attempt is written to the audit log; the full per-tenant SQL text is
// intentionally NOT stored in the log (only its length), since migration SQL
// can be long and isn't itself sensitive-but-worth-repeating information.
router.post("/migrations/run", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    const { sql } = req.body || {};
    if (!sql || !sql.trim()) return res.status(400).json({ error: "sql is required" });
    const result = await migrateTenants.migrateAllTenants(sql);
    await registryDb.logAction(null, req.platformAdmin.email, "tenant_migration_run", {
      total: result.total,
      succeeded: result.succeeded.length,
      failed: result.failed.map((f) => ({ code: f.code, error: f.error })),
      sqlLength: sql.length,
    });
    res.json(result);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ============================================================================
// Company-side backup health (ধাপ ৩-১, docs/COMPANY_BACKUP_PLAN.md)
// ============================================================================
// The company keeps its own encrypted copy of every institution's data
// (lib/companyBackup.js). These routes only REPORT on those copies and let an
// operator trigger a fresh one — they never download or restore data (restore
// from the company side is the next step, 3-2). Any logged-in platform admin
// (incl. read-only "manager") can view; creating a copy needs super_admin/admin.

router.get("/backups/status", async (_req, res, next) => {
  try {
    const setup = companyBackup.describeSetup();
    const cfg = companyBackup.getConfig();
    const rows = await companyBackup.listHealth();
    // ধাপ ৪-গ: last monthly restore test per institution (a failure to read it
    // must never hide the copy list itself).
    const testByCode = new Map();
    try {
      for (const t of await restoreTest.listHealth()) testByCode.set(t.code, t);
    } catch (e) {
      console.warn("restore test status unavailable:", e.message);
    }
    res.json({
      configured: setup.configured,
      missing: setup.missing,
      multiTenant: process.env.MULTI_TENANT_MODE === "true",
      retention: { keepRecent: cfg.keepRecent, keepMonthly: cfg.keepMonthly, intervalHours: cfg.intervalHours },
      summary: companyBackup.summarizeHealth(rows),
      items: rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        status: r.status,
        level: r.health.level,
        message: r.health.message,
        lastSuccessAt: r.state?.lastSuccessAt || "",
        lastCopyAt: r.state?.lastCopyAt || "",
        lastStatus: r.state?.lastStatus || "",
        lastSizeBytes: r.state?.lastSizeBytes || 0,
        lastRowCount: r.state?.lastRowCount || 0,
        tenant: r.state?.tenant || null,
        restoreTest: testByCode.has(r.code)
          ? {
              level: testByCode.get(r.code).health.level,
              message: testByCode.get(r.code).health.message,
              lastTestAt: testByCode.get(r.code).state?.lastTestAt || "",
              lastPassedAt: testByCode.get(r.code).state?.lastPassedAt || "",
              lastStatus: testByCode.get(r.code).state?.lastStatus || "",
              lastCopy: testByCode.get(r.code).state?.lastCopy || "",
              lastRows: testByCode.get(r.code).state?.lastRows || 0,
              lastTables: testByCode.get(r.code).state?.lastTables || 0,
              problems: testByCode.get(r.code).state?.lastProblems || [],
              warnings: testByCode.get(r.code).state?.lastWarnings || [],
            }
          : null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ধাপ ৪-গ — run the restore test for one institution now. Safe: it loads the
// newest company copy into a scratch schema that is rolled back (see
// lib/restoreTest.js); it never changes live data.
router.post("/backups/:id/restore-test", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    if (!companyBackup.isConfigured()) {
      return res.status(400).json({ error: "কোম্পানির ব্যাকআপ স্টোরেজ সেটআপ করা নেই।" });
    }
    const inst = await registryDb.getInstitutionById(Number(req.params.id));
    if (!inst) return res.status(404).json({ error: "প্রতিষ্ঠান খুঁজে পাওয়া যায়নি" });
    if (inst.status === "cancelled") {
      return res.status(400).json({ error: "বাতিল প্রতিষ্ঠানের রিস্টোর পরীক্ষা হয় না।" });
    }
    // Required lazily: routes/backup.js starts its own timers when loaded.
    const result = await require("./backup").company.testRestore(inst);
    await registryDb.logAction(inst.id, req.platformAdmin.email, "company_restore_test", {
      status: result.status,
      problems: result.problems.length,
    });
    res.json({
      ok: true,
      result: {
        status: result.status,
        copy: result.copyName || "",
        rows: result.rows || 0,
        tables: result.tables || 0,
        problems: result.problems,
        warnings: result.warnings,
        durationMs: result.durationMs,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get("/backups/:id/files", async (req, res, next) => {
  try {
    if (!companyBackup.isConfigured()) {
      return res.status(400).json({ error: "কোম্পানির ব্যাকআপ স্টোরেজ সেটআপ করা নেই।" });
    }
    const inst = await registryDb.getInstitutionById(Number(req.params.id));
    if (!inst) return res.status(404).json({ error: "প্রতিষ্ঠান খুঁজে পাওয়া যায়নি" });
    res.json({ institution: { id: inst.id, name: inst.name, code: inst.code }, files: await companyBackup.listCopies(inst.code) });
  } catch (err) {
    next(err);
  }
});

router.post("/backups/:id/run", requirePlatformRole("super_admin", "admin"), async (req, res, next) => {
  try {
    if (!companyBackup.isConfigured()) {
      return res.status(400).json({ error: "কোম্পানির ব্যাকআপ স্টোরেজ সেটআপ করা নেই।" });
    }
    const inst = await registryDb.getInstitutionById(Number(req.params.id));
    if (!inst) return res.status(404).json({ error: "প্রতিষ্ঠান খুঁজে পাওয়া যায়নি" });
    if (inst.status === "cancelled") {
      return res.status(400).json({ error: "বাতিল প্রতিষ্ঠানের নতুন কপি নেওয়া হয় না।" });
    }
    // Required lazily: routes/backup.js starts its own timers when loaded.
    const result = await require("./backup").company.runForInstitution(inst, { force: true });
    await registryDb.logAction(inst.id, req.platformAdmin.email, "company_backup_run", {
      status: result.status,
      error: result.error || undefined,
    });
    if (result.status === "failed") return res.status(502).json({ error: result.error || "কপি নেওয়া যায়নি", result });
    res.json({ ok: true, result });
  } catch (err) {
    next(err);
  }
});

// ---- Restore from a company copy (ধাপ ৩-২) --------------------------------
// super_admin ONLY — this replaces live institution data. Two steps so nothing
// is changed by accident: (1) preview = compare row counts, changes nothing;
// (2) restore = needs the exact institution name typed back, takes a fresh
// company safety copy first (restore is refused if that fails), restores only
// the ticked sections and keeps the institution's Google Drive connections.

router.post("/backups/:id/restore-preview", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    if (!companyBackup.isConfigured()) return res.status(400).json({ error: "কোম্পানির ব্যাকআপ স্টোরেজ সেটআপ করা নেই।" });
    const inst = await registryDb.getInstitutionById(Number(req.params.id));
    if (!inst) return res.status(404).json({ error: "প্রতিষ্ঠান খুঁজে পাওয়া যায়নি" });
    const { file } = req.body || {};
    const report = await require("./backup").company.previewCopy(inst, file);
    res.json({ institution: { id: inst.id, name: inst.name, code: inst.code }, file, ...report });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post("/backups/:id/restore", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    if (!companyBackup.isConfigured()) return res.status(400).json({ error: "কোম্পানির ব্যাকআপ স্টোরেজ সেটআপ করা নেই।" });
    const inst = await registryDb.getInstitutionById(Number(req.params.id));
    if (!inst) return res.status(404).json({ error: "প্রতিষ্ঠান খুঁজে পাওয়া যায়নি" });
    const { file, tables, confirmName } = req.body || {};
    if (String(confirmName || "").trim() !== String(inst.name || "").trim()) {
      return res.status(400).json({ error: "নিশ্চিত করতে প্রতিষ্ঠানের নাম হুবহু লিখুন।" });
    }
    const backupRouter = require("./backup");
    await registryDb.logAction(inst.id, req.platformAdmin.email, "company_backup_restore_started", { file, tables });
    try {
      const out = await backupRouter.company.restoreFromCopy(inst, { fileName: file, tables, admin: req.platformAdmin });
      await registryDb.logAction(inst.id, req.platformAdmin.email, "company_backup_restore_done", {
        file,
        tables: out.report.tables,
        restoredRows: out.report.restoredRows,
        safetyCopy: out.safetyCopy,
      });
      res.json({
        ok: true,
        message: "ডাটা সফলভাবে ফেরানো হয়েছে।",
        safetyCopy: out.safetyCopy,
        localSafetyBackup: out.localSafetyBackup,
        report: out.report,
      });
    } catch (e) {
      await registryDb
        .logAction(inst.id, req.platformAdmin.email, "company_backup_restore_failed", { file, tables, error: e.message })
        .catch(() => {});
      if (e instanceof backupRouter.company.RestoreLockError) return res.status(409).json({ error: e.message });
      if (e.status) return res.status(e.status).json({ error: e.message });
      return res.status(500).json({ error: e.message || "রিস্টোর ব্যর্থ হয়েছে" });
    }
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Platform admin management (Part 5.1 — multiple admin/manager logins)
// ============================================================================
// Lets an existing super_admin add/edit/remove other operator logins
// (super_admin / admin / manager — see sql/registry_schema.sql comment on
// registry.platform_admins for what each role can do). Restricted to
// super_admin only, since granting/revoking access to the panel itself is
// the most sensitive action here.

router.get("/admins", requirePlatformRole("super_admin"), async (_req, res, next) => {
  try {
    const rows = await registryDb.listPlatformAdmins();
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

router.post("/admins", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    const { name, email, password, role } = req.body || {};
    if (!name || !email || !password) {
      return res.status(400).json({ error: "name, email and password are required" });
    }
    const admin = await registryDb.createPlatformAdmin({ name, email, password, role });
    await registryDb.logAction(null, req.platformAdmin.email, "platform_admin_created", {
      newAdminEmail: admin.email,
      role: admin.role,
    });
    res.status(201).json(admin);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.patch("/admins/:id", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid admin id" });
    const { name, role } = req.body || {};
    const updated = await registryDb.updatePlatformAdmin(id, { name, role });
    if (!updated) return res.status(404).json({ error: "Admin not found" });
    await registryDb.logAction(null, req.platformAdmin.email, "platform_admin_updated", {
      targetAdminId: id,
      name,
      role,
    });
    res.json(updated);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.delete("/admins/:id", requirePlatformRole("super_admin"), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid admin id" });
    if (id === req.platformAdmin.id) {
      return res.status(400).json({ error: "নিজেকে মুছে ফেলা যাবে না" });
    }
    const deleted = await registryDb.deletePlatformAdmin(id);
    if (!deleted) return res.status(404).json({ error: "Admin not found" });
    await registryDb.logAction(null, req.platformAdmin.email, "platform_admin_deleted", {
      targetAdminId: id,
    });
    res.json({ ok: true });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

module.exports = router;
