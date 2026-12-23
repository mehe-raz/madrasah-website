// docs/GATE_ACCESS_PLAN.md, ভাগ ২ — every 5 minutes, writes down "gate closed"
// when autoCloseAt has passed (or the "open" flag is from an earlier day), for
// every institution in multi-tenant mode. Same plain-setInterval pattern as
// autoAbsentScheduler.js. The gate screen also triggers it, which covers a
// Cloud Run instance that was asleep. The gate is already treated as closed
// by lib/gateRules.js isGateOpen() either way — this only fixes the record.
const { sparingly } = require("./lib/idle");
const { closeStaleGate } = require("./lib/gateState");
const { expireOldPasses } = require("./lib/gatePasses");
const { ensureGateState, dailyReset } = require("./lib/gateMachineSync");

// ভাগ ৩ — the same sweep also marks leave passes whose time is up as expired.
// ভাগ ৪ — and keeps the machine queue in step (see lib/gateMachineSync.js).
async function sweepOne() {
  await closeStaleGate();
  await expireOldPasses();
  // ভাগ ৪ — repair a missed machine command and run the once-a-day reset.
  await ensureGateState();
  await dailyReset();
}

const INTERVAL_MS = 5 * 60 * 1000;

async function runSweepOnce() {
  if (process.env.MULTI_TENANT_MODE !== "true") return sweepOne();
  const registryDb = require("./registryDb");
  const { withTenantByCode } = require("./middleware/tenantResolve");
  for (const inst of await registryDb.listInstitutions()) {
    if (!registryDb.isAccessAllowed(inst)) continue;
    try {
      await withTenantByCode(inst.code, () => sweepOne());
    } catch (err) {
      console.error(`[gate] ${inst.code} auto-close failed:`, err.message);
    }
  }
}

function startGateAutoCloseJob() {
  const run = () => runSweepOnce().catch((err) => console.error("[gate] auto-close sweep failed:", err.message));
  setInterval(sparingly(run), INTERVAL_MS).unref();
  setTimeout(run, 45 * 1000).unref();
}

module.exports = { startGateAutoCloseJob, runSweepOnce };
