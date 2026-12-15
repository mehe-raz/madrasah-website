// ============================================================================
// lib/backupRetention.js — which Drive backups to keep (pure, no I/O)
// ============================================================================
// Retention rule (pure, so it can be unit-tested without Drive):
//   - keep the newest `keepRecent` files ("দৈনিক" copies), AND
//   - additionally keep the newest file of each calendar month for the most
//     recent `keepMonthly` months ("মাসিক" copies), so a mistake noticed
//     3+ weeks later can still be rolled back to a month-start-ish copy.
// `keepMonthly = 0` turns the monthly rule off (old "keep last N" behavior).
// Files need { id, createdTime }. Returns { keep: [...], remove: [...] },
// both newest-first. Months are counted in Bangladesh time (UTC+6).
const BD_OFFSET_MS = 6 * 60 * 60 * 1000;
function monthKey(createdTime) {
  const d = new Date(Date.parse(createdTime) + BD_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function selectBackupsToKeep(files, keepRecent, keepMonthly) {
  const sorted = [...(files || [])].sort(
    (a, b) => Date.parse(b.createdTime || 0) - Date.parse(a.createdTime || 0)
  );
  const recent = Math.max(1, Number(keepRecent) || 14);
  const monthly = Number.isFinite(Number(keepMonthly)) ? Math.max(0, Math.floor(Number(keepMonthly))) : 12;

  const keepIds = new Set(sorted.slice(0, recent).map((f) => f.id));
  if (monthly > 0) {
    const seenMonths = [];
    for (const f of sorted) {
      const key = monthKey(f.createdTime);
      if (!key || seenMonths.includes(key)) continue;
      if (seenMonths.length >= monthly) break;
      seenMonths.push(key);
      keepIds.add(f.id); // newest file of that month (sorted is newest-first)
    }
  }
  return {
    keep: sorted.filter((f) => keepIds.has(f.id)),
    remove: sorted.filter((f) => !keepIds.has(f.id)),
  };
}

module.exports = { monthKey, selectBackupsToKeep };
