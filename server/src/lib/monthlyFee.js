// Adds each active student's monthly fee to their due, once per month.
// Off until an admin turns it on: institutions that already add dues by hand
// must not be charged twice. fee_charges (unique student + month) makes every
// run safe to repeat. Missed earlier months are not back-filled.
const db = require("../db");
const { bdDate } = require("./bdTime");

const KEY = "monthly_fee_config";

async function readConfig() {
  const row = await db.get("SELECT value FROM settings WHERE key = $1", [KEY]);
  try {
    const { enabled, startMonth } = JSON.parse(row?.value || "{}");
    return { enabled: enabled === true, startMonth: startMonth || "" };
  } catch {
    return { enabled: false, startMonth: "" };
  }
}

async function saveConfig(config) {
  await db.run(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [KEY, JSON.stringify(config)]
  );
}

function isDue(config, month) {
  return config.enabled && Boolean(config.startMonth) && month >= config.startMonth;
}

async function applyMonthlyFees() {
  const month = bdDate().slice(0, 7);
  if (!isDue(await readConfig(), month)) return 0;
  // One statement: the charge record and the due increase commit together.
  const rows = await db.all(
    `WITH charged AS (
       INSERT INTO fee_charges ("studentId", month, amount)
       SELECT id, $1, fee FROM students WHERE status = 'Active' AND fee > 0
       ON CONFLICT ("studentId", month) DO NOTHING
       RETURNING "studentId", amount
     )
     UPDATE students s SET due = COALESCE(s.due, 0) + charged.amount
       FROM charged WHERE s.id = charged."studentId"
     RETURNING s.id`,
    [month]
  );
  return rows.length;
}

// Used on page loads: a failure here must never break the page.
async function applyMonthlyFeesSafely() {
  try {
    await applyMonthlyFees();
  } catch (err) {
    console.error("[monthly-fee] failed:", err.message);
  }
}

module.exports = { readConfig, saveConfig, isDue, applyMonthlyFees, applyMonthlyFeesSafely };
