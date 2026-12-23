// Runs lib/autoAbsent.js every 10 minutes, for every institution in
// multi-tenant mode. Same plain-setInterval pattern as
// guardianReminderScheduler.js. The attendance screens also trigger it, which
// covers a Cloud Run instance that was asleep.
const { sparingly } = require("./lib/idle");
const { markAbsentees } = require("./lib/autoAbsent");

const INTERVAL_MS = 10 * 60 * 1000;

async function runSweepOnce() {
  if (process.env.MULTI_TENANT_MODE !== "true") return markAbsentees();
  const registryDb = require("./registryDb");
  const { withTenantByCode } = require("./middleware/tenantResolve");
  for (const inst of await registryDb.listInstitutions()) {
    if (!registryDb.isAccessAllowed(inst)) continue;
    try {
      await withTenantByCode(inst.code, () => markAbsentees());
    } catch (err) {
      console.error(`[auto-absent] ${inst.code} failed:`, err.message);
    }
  }
}

function startAutoAbsentJob() {
  const run = () => runSweepOnce().catch((err) => console.error("[auto-absent] sweep failed:", err.message));
  setInterval(sparingly(run), INTERVAL_MS).unref();
  setTimeout(run, 30 * 1000).unref();
}

module.exports = { startAutoAbsentJob, runSweepOnce };
