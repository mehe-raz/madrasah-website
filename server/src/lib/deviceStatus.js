// server/src/lib/deviceStatus.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৫ — "last contact" of each attendance device.
// There is no column for it (schema changes are off-limits for this work), so
// the time is kept in the existing key/value `settings` table under
// "deviceSeen:<deviceId>". A device polls every few seconds, so writes are
// throttled to one per minute per device per server process.
// Must be called inside a tenant context (db.*() is tenant-routed).

const db = require("../db");
const tenantContext = require("../tenantContext");

const SEEN_PREFIX = "deviceSeen:";
const WRITE_EVERY_MS = 60 * 1000;
// A device normally polls every 10-30 s; three minutes of silence = not reachable.
const ONLINE_WITHIN_MS = 3 * 60 * 1000;

const lastWrite = new Map(); // "<institution>|<deviceId>" → ms of the last write

// Pure: "never" (no contact recorded), "online" (heard within 3 min), "stale".
function connectionState(lastSeenIso, now = Date.now()) {
  if (!lastSeenIso) return "never";
  const t = Date.parse(lastSeenIso);
  if (!Number.isFinite(t)) return "never";
  return now - t <= ONLINE_WITHIN_MS ? "online" : "stale";
}

// Record "this device just talked to us". Never throws: a bookkeeping failure
// must not turn into a device-protocol error.
async function touchDeviceSeen(deviceId, now = Date.now()) {
  try {
    const key = `${tenantContext.get()?.institution?.id ?? "single"}|${deviceId}`;
    if (now - (lastWrite.get(key) || 0) < WRITE_EVERY_MS) return;
    lastWrite.set(key, now);
    await db.run(
      "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [SEEN_PREFIX + deviceId, new Date(now).toISOString()]
    );
  } catch (err) {
    console.error("[device-status] touch failed:", err.message);
  }
}

// deviceId (the string "SN") → ISO time of the last contact.
async function readSeenMap() {
  const rows = await db.all("SELECT key, value FROM settings WHERE key LIKE $1", [`${SEEN_PREFIX}%`]);
  return new Map(rows.map((r) => [r.key.slice(SEEN_PREFIX.length), r.value]));
}

module.exports = { connectionState, touchDeviceSeen, readSeenMap, ONLINE_WITHIN_MS };
