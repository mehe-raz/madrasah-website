/**
 * Rule for two people editing the same record (offline edit sync).
 *
 * An offline edit carries `_base`: the value each changed field had on the
 * phone when the person opened the record. When the edit reaches the server:
 *   - the field still equals its base      -> nobody else touched it, apply.
 *   - the field already equals the new one -> same result (e.g. a resend), apply.
 *   - anything else                         -> someone changed it meanwhile:
 *                                              refuse the WHOLE edit (409).
 * Fields the other person changed and this edit did not touch are never
 * affected, because an offline edit only carries the fields it changed.
 *
 * Edits without `_base` (online saves) keep the old "last save wins" rule.
 */

// Big or unordered values (photos, JSON documents) would give false conflicts.
const UNCHECKED_FIELDS = ["documents", "studentPhoto", "photo"];

function norm(value) {
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "").trim();
}

function findEditConflicts(current, changes, base) {
  if (!base || typeof base !== "object") return [];
  const conflicts = [];
  for (const field of Object.keys(changes || {})) {
    if (UNCHECKED_FIELDS.includes(field)) continue;
    if (!Object.prototype.hasOwnProperty.call(base, field)) continue;
    const now = norm(current[field]);
    if (now === norm(base[field]) || now === norm(changes[field])) continue;
    conflicts.push({ field, current: current[field] ?? "", yours: changes[field], base: base[field] ?? "" });
  }
  return conflicts;
}

function conflictMessage(conflicts) {
  return `অন্য কেউ আগেই এই তথ্য বদলেছেন: ${conflicts.map((c) => c.field).join(", ")}। আপনার বদল প্রয়োগ হয়নি।`;
}

/** Splits `_base` off a request body so the rest can be used as before. */
function splitBase(body) {
  const { _base, ...rest } = body || {};
  return { base: _base && typeof _base === "object" ? _base : null, rest };
}

module.exports = { findEditConflicts, conflictMessage, splitBase, UNCHECKED_FIELDS };
