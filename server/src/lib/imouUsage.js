// How much of Imou's free video and requests this institution has used this month. Every Imou
// video passes through this server (routes/cameraStream.js), so it is counted
// here; Imou documents no way to ask. Imou's own count is on its My Resources page.
const db = require("../db");
const { bdDate } = require("./bdTime");
const { takeCalls } = require("./imouCloud");

// https://open.imoulife.com/price: 2 GB and 30 000 requests a month, renewed on the 1st.
const FREE_BYTES = 2e9;
const FREE_REQUESTS = 30_000;

const monthOf = (now) => bdDate(now).slice(0, 7);

/** "2026-12" -> "2027-01-01" */
function nextReset(month) {
  const [year, number] = month.split("-").map(Number);
  return number === 12 ? `${year + 1}-01-01` : `${year}-${String(number + 1).padStart(2, "0")}-01`;
}

/** Writes down this much video and the requests made since the last time. Never
 *  throws: a failed count must not stop the picture. */
async function addUsage(bytes = 0, now = new Date()) {
  try {
    const account = await db.get('SELECT "appId" FROM imou_account WHERE id = 1');
    const requests = account ? takeCalls(account.appId) : 0;
    if (!bytes && !requests) return;
    await db.run(
      `INSERT INTO imou_usage (month, "appId", bytes, requests)
       SELECT $1, "appId", $2, $3 FROM imou_account WHERE id = 1
       ON CONFLICT (month, "appId") DO UPDATE
       SET bytes = imou_usage.bytes + EXCLUDED.bytes, requests = imou_usage.requests + EXCLUDED.requests`,
      [monthOf(now), bytes, requests]
    );
  } catch (e) {
    console.error("imouUsage:", e.message);
  }
}

async function readUsage(now = new Date()) {
  await addUsage(0, now);
  const month = monthOf(now);
  const row = await db.get(
    'SELECT u.bytes, u.requests FROM imou_usage u JOIN imou_account a ON a."appId" = u."appId" WHERE a.id = 1 AND u.month = $1',
    [month]
  );
  return {
    usedBytes: Number(row?.bytes || 0),
    freeBytes: FREE_BYTES,
    usedRequests: row?.requests || 0,
    freeRequests: FREE_REQUESTS,
    resetsOn: nextReset(month),
  };
}

module.exports = { addUsage, readUsage, monthOf, nextReset };
