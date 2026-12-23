// POST /api/cron/tick — one trigger for all periodic jobs.
//
// Cloud Run scales to zero, and a plain setInterval does not run while the
// instance is asleep. Cloud Scheduler calls this endpoint every few minutes
// instead: the instance wakes, finishes every due job inside this one request
// (CPU is only guaranteed while a request is open), and goes back to sleep.
//
// Mounted in index.js BEFORE requireAuth (no browser session) and listed in
// tenantResolve.js isSkippedPath (no tenant subdomain); it authenticates with
// the x-cron-secret header and walks the tenants itself, like /api/backup/cron-run.
// The daily backup keeps its own Cloud Scheduler job and is NOT run here.
const { verifySecret, shouldRun } = require("../lib/cronTick");

async function forEachActiveTenant(fn) {
  if (process.env.MULTI_TENANT_MODE !== "true") return fn();
  const registryDb = require("../registryDb");
  const { withTenantByCode } = require("../middleware/tenantResolve");
  for (const inst of await registryDb.listInstitutions()) {
    if (!registryDb.isAccessAllowed(inst)) continue;
    try {
      await withTenantByCode(inst.code, () => fn());
    } catch (err) {
      console.error(`[cron-tick] ${inst.code} failed:`, err.message);
    }
  }
}

function buildJobs() {
  return {
    autoAbsent: () => require("../autoAbsentScheduler").runSweepOnce(),
    guardianReminders: async () => {
      if (process.env.DISABLE_GUARDIAN_REMINDERS === "true") return "disabled";
      const { dispatchDueReminders } = require("../lib/guardianReminders");
      // Same-day dedup inside dispatchDueReminders makes this safe next to the
      // in-process timer.
      await forEachActiveTenant(() => dispatchDueReminders());
    },
    gate: () => require("../gateScheduler").runSweepOnce(),
    monthlyFee: () => require("../monthlyFeeScheduler").runSweepOnce(),
    billingExpiry: async () => {
      if (process.env.DISABLE_BILLING_AUTOSUSPEND === "true") return "disabled";
      await require("../billing").runScanOnce();
    },
    recycleBin: () => require("../recycleBinScheduler").runSweepOnce(),
  };
}

async function tickHandler(req, res) {
  if (!verifySecret(req.get("x-cron-secret"))) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const force = req.query.all === "1";
  const startedAt = Date.now();
  const results = {};
  for (const [name, run] of Object.entries(buildJobs())) {
    if (!shouldRun(name, new Date(), force)) {
      results[name] = { ran: false };
      continue;
    }
    const t0 = Date.now();
    try {
      const out = await run();
      results[name] = { ran: out !== "disabled", ms: Date.now() - t0 };
    } catch (err) {
      // One failing job must never stop the others.
      console.error(`[cron-tick] ${name} failed:`, err.message);
      results[name] = { ran: true, ok: false, error: err.message, ms: Date.now() - t0 };
    }
  }
  res.json({ ok: true, totalMs: Date.now() - startedAt, results });
}

module.exports = { tickHandler };
