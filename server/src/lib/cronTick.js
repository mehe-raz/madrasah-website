// Pure helpers for POST /api/cron/tick (routes/cron.js). Kept free of DB and
// network access so they can be unit-tested directly.
const crypto = require("crypto");

// Constant-time secret check. CRON_TICK_SECRET wins when set; otherwise the
// existing BACKUP_CRON_SECRET is reused so Cloud Scheduler needs no new
// secret. An unset secret refuses every request.
function expectedSecret(env = process.env) {
  return env.CRON_TICK_SECRET || env.BACKUP_CRON_SECRET || "";
}

function verifySecret(provided, env = process.env) {
  const expected = expectedSecret(env);
  if (!expected) return false;
  const a = Buffer.from(String(provided || ""));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Every job is idempotent, so running one extra time is harmless. The gates
// below only stop the cheap-but-pointless runs: the hourly jobs run in the
// first 15 minutes of each UTC hour (so a 5- or 10-minute schedule always
// hits at least one tick), and the recycle-bin purge only every 6th hour.
function shouldRun(job, now = new Date(), force = false) {
  if (force) return true;
  const minute = now.getUTCMinutes();
  const hour = now.getUTCHours();
  switch (job) {
    case "monthlyFee":
    case "billingExpiry":
      return minute < 15;
    case "recycleBin":
      return hour % 6 === 0 && minute < 15;
    default:
      return true; // autoAbsent, guardianReminders, gate: every tick
  }
}

module.exports = { expectedSecret, verifySecret, shouldRun };
