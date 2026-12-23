// Sweeps expired recycle-bin items (older than RETENTION_DAYS) every 6 hours,
// for every institution in multi-tenant mode. Same plain-setInterval pattern as
// autoAbsentScheduler.js. Housekeeping only, so inactive institutions are
// swept too (allowInactive) — their old deleted rows must not pile up.
const { purgeExpired } = require("./lib/recycleBin");
const { recordAudit } = require("./lib/auditLog");
const { sparingly } = require("./lib/idle");

const INTERVAL_MS = 6 * 60 * 60 * 1000;

async function purgeAndLog() {
  const removed = await purgeExpired();
  if (removed > 0) {
    await recordAudit({
      action: "recycle.purged_expired",
      actor: { name: "system:recycle-bin" },
      entityType: "recycle_bin",
      label: `Removed ${removed} expired recycle-bin item(s)`,
    });
  }
  return removed;
}

async function runSweepOnce() {
  if (process.env.MULTI_TENANT_MODE !== "true") return purgeAndLog();
  const registryDb = require("./registryDb");
  const { withTenantByCode } = require("./middleware/tenantResolve");
  for (const inst of await registryDb.listInstitutions()) {
    if (inst.status === "cancelled") continue;
    try {
      await withTenantByCode(inst.code, () => purgeAndLog(), { allowInactive: true });
    } catch (err) {
      console.error(`[recycle-bin] ${inst.code} failed:`, err.message);
    }
  }
}

function startRecycleBinJob() {
  const run = () => runSweepOnce().catch((err) => console.error("[recycle-bin] sweep failed:", err.message));
  setInterval(sparingly(run), INTERVAL_MS).unref();
  setTimeout(run, 60 * 1000).unref();
}

module.exports = { startRecycleBinJob, runSweepOnce };
