// server/src/lib/gateState.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ২ — reads/writes the stored gate state
// (settings key "gateState") and tidies up a stale "open" flag. The rules
// themselves stay in lib/gateRules.js (pure); this file is the only part of
// ভাগ ২ that touches the database besides routes/gate.js.
//
// Until ভাগ ৪ nothing here reaches the machine — it is the software's state.

const db = require("../db");
const { normalizeState, needsAutoClose, buildClosedState } = require("./gateRules");
const { recordAudit } = require("./auditLog");

const SYSTEM_ACTOR = Object.freeze({ id: null, name: "সিস্টেম", role: "system" });

async function readGateStateRaw() {
  const row = await db.get("SELECT value FROM settings WHERE key = $1", ["gateState"]);
  return row ? row.value : null;
}

async function readGateState() {
  return normalizeState(await readGateStateRaw());
}

async function writeGateState(state) {
  await db.run(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    ["gateState", JSON.stringify(state)]
  );
}

// If the stored flag says "open" but the gate is no longer effectively open
// (autoCloseAt passed, or left over from an earlier Bangladesh day), write the
// closed state and log it. The compare-and-set on the old value means a
// manual open/close that lands at the same moment is never overwritten.
// Returns true when it closed the gate.
async function closeStaleGate(now = Date.now()) {
  const raw = await readGateStateRaw();
  const before = normalizeState(raw);
  if (!needsAutoClose(before, now)) return false;

  const closed = buildClosedState({ now });
  const changed = await db.all(
    "UPDATE settings SET value = $1 WHERE key = $2 AND value = $3 RETURNING key",
    [JSON.stringify(closed), "gateState", raw]
  );
  if (!changed.length) return false;

  await recordAudit({
    action: "gate.auto_closed",
    actor: SYSTEM_ACTOR,
    entityType: "settings",
    entityId: 0,
    label: before.autoCloseAt
      ? `গেট স্বয়ংক্রিয়ভাবে বন্ধ (নির্ধারিত সময় ${before.autoCloseAt})`
      : "গেট স্বয়ংক্রিয়ভাবে বন্ধ (দিন শেষ)",
    details: { previous: before },
  });
  // ভাগ ৪ — tell the machine too. Required lazily: gateMachineSync reads the
  // gate state from this file.
  await require("./gateMachineSync").syncGateState({ isOpen: false });
  return true;
}

// Used by the gate screen: a failure here must never break the page.
async function closeStaleGateSafely() {
  try {
    await closeStaleGate();
  } catch (err) {
    console.error("[gate] auto-close failed:", err.message);
  }
}

module.exports = { readGateState, writeGateState, closeStaleGate, closeStaleGateSafely, SYSTEM_ACTOR };
