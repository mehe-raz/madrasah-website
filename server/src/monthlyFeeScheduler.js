// Hourly run of lib/monthlyFee.js for every institution. The payments screen
// also triggers it, which covers a Cloud Run instance that was asleep.
const { sparingly } = require("./lib/idle");
const { applyMonthlyFees } = require("./lib/monthlyFee");

const INTERVAL_MS = 60 * 60 * 1000;

async function runSweepOnce() {
  if (process.env.MULTI_TENANT_MODE !== "true") return applyMonthlyFees();
  const registryDb = require("./registryDb");
  const { withTenantByCode } = require("./middleware/tenantResolve");
  for (const inst of await registryDb.listInstitutions()) {
    if (!registryDb.isAccessAllowed(inst)) continue;
    try {
      await withTenantByCode(inst.code, () => applyMonthlyFees());
    } catch (err) {
      console.error(`[monthly-fee] ${inst.code} failed:`, err.message);
    }
  }
}

function startMonthlyFeeJob() {
  const run = () => runSweepOnce().catch((err) => console.error("[monthly-fee] sweep failed:", err.message));
  setInterval(sparingly(run), INTERVAL_MS).unref();
  setTimeout(run, 30 * 1000).unref();
}

module.exports = { startMonthlyFeeJob, runSweepOnce };
