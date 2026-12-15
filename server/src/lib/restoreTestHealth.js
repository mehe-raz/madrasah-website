// ============================================================================
// lib/restoreTestHealth.js — pure helpers for the monthly restore test
// ============================================================================
// docs/COMPANY_BACKUP_PLAN.md, ধাপ ৪-গ. No I/O here (so it is unit-tested in
// lib/__tests__/restoreTestHealth.test.js). lib/restoreTest.js does the I/O.
//
// A "restore test" takes the newest company copy of an institution, opens it
// and loads it into a throw-away scratch schema that is rolled back at the end
// — proving the copy can really be restored, without touching live data.
// ============================================================================

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const DEFAULT_INTERVAL_DAYS = 30; // "monthly"
const STALE_AFTER_DAYS = 45; // no passed test for this long -> yellow
const RETRY_AFTER_MS = 24 * HOUR_MS; // failed / no-copy results are retried daily
const ALERT_REPEAT_MS = 24 * HOUR_MS; // same rule as the nightly copy alert
const DUE_TOLERANCE_MS = 2 * HOUR_MS; // a cron firing a bit early still counts as due
const LIST_LIMIT = 20; // keep stored problem/warning lists small
const NEW_GRACE_DAYS = 45; // a young institution isn't "never tested" yet

const TABLE_NAME_RE = /^[a-z][a-z0-9_]*$/;

function capList(list, limit = LIST_LIMIT) {
  if (list.length <= limit) return list;
  return [...list.slice(0, limit), `…আরও ${list.length - limit}টি`];
}

// Checks the decoded copy document itself (no database). `spec` comes from
// routes/backup.js: { format, requiredTables, tables } — the same constants the
// real restore engine uses, so this cannot drift from it.
// Returns { ok, problems, warnings, tables: [{ table, rows }], totalRows }.
function inspectSnapshot(doc, spec = {}) {
  const problems = [];
  const warnings = [];
  const tables = [];

  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, problems: ["কপির ভেতরের ডাটা পড়া যায়নি (বৈধ JSON নয়)"], warnings, tables, totalRows: 0 };
  }
  if (doc.format && spec.format && doc.format !== spec.format) {
    problems.push(`কপির ফরম্যাট অজানা: ${String(doc.format).slice(0, 40)}`);
  }
  if (!doc.tables || typeof doc.tables !== "object" || Array.isArray(doc.tables)) {
    problems.push("কপিতে টেবিলের তথ্য নেই");
    return { ok: false, problems, warnings, tables, totalRows: 0 };
  }

  const known = new Set(spec.tables || []);
  for (const required of spec.requiredTables || []) {
    if (!Array.isArray(doc.tables[required])) problems.push(`অত্যাবশ্যক টেবিল নেই: ${required}`);
  }

  let totalRows = 0;
  for (const [table, rows] of Object.entries(doc.tables)) {
    if (!TABLE_NAME_RE.test(table)) {
      problems.push("কপিতে অবৈধ নামের একটি টেবিল আছে");
      continue;
    }
    if (known.size && !known.has(table)) {
      warnings.push(`অচেনা টেবিল উপেক্ষা করা হবে: ${table}`);
      continue;
    }
    if (!Array.isArray(rows)) {
      problems.push(`${table}: সারির তালিকা নয়`);
      continue;
    }
    if (rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) {
      problems.push(`${table}: অবৈধ সারি আছে`);
      continue;
    }
    const declared = doc.counts && doc.counts[table] !== undefined ? Number(doc.counts[table]) : null;
    if (declared !== null && Number.isFinite(declared) && declared !== rows.length) {
      problems.push(`${table}: কপি বলছে ${declared}টি সারি, আছে ${rows.length}টি`);
    }
    totalRows += rows.length;
    tables.push({ table, rows: rows.length });
  }

  for (const table of known) {
    if (!(table in doc.tables)) warnings.push(`পুরোনো কপি — ${table} টেবিল নেই (ফেরালে ফাঁকা থাকবে)`);
  }

  return { ok: problems.length === 0, problems: capList(problems), warnings: capList(warnings), tables, totalRows };
}

function pickColumns(row, allowed) {
  const out = {};
  for (const [key, value] of Object.entries(row || {})) if (allowed.has(key)) out[key] = value;
  return out;
}

// Same grouping the real restore engine uses (routes/backup.js insertRowsBatched):
// rows are cut down to columns that exist today and grouped by their exact
// column set, each group capped so one statement stays under Postgres's
// bound-parameter limit. Returns [{ cols, values: [[...], ...] }].
function planInserts(rows, allowedColumns, { maxParams = 60000, maxRows = 500 } = {}) {
  const allowed = new Set(allowedColumns);
  const batches = [];
  let i = 0;
  while (i < rows.length) {
    const first = pickColumns(rows[i], allowed);
    const cols = Object.keys(first);
    if (!cols.length) {
      i += 1;
      continue;
    }
    const key = cols.slice().sort().join(",");
    const size = Math.max(1, Math.min(maxRows, Math.floor(maxParams / cols.length)));
    const group = [cols.map((c) => first[c])];
    let j = i + 1;
    while (j < rows.length && group.length < size) {
      const next = pickColumns(rows[j], allowed);
      if (Object.keys(next).sort().join(",") !== key) break;
      group.push(cols.map((c) => next[c]));
      j += 1;
    }
    batches.push({ cols, values: group });
    i = j;
  }
  return batches;
}

// Columns present in the copy's rows that no longer exist in the live table —
// the real restore silently drops them, so the test reports it as a warning.
function droppedColumns(rows, allowedColumns, sample = 200) {
  const allowed = new Set(allowedColumns);
  const extra = new Set();
  for (const row of rows.slice(0, sample)) {
    for (const key of Object.keys(row || {})) if (!allowed.has(key)) extra.add(key);
  }
  return [...extra].sort();
}

// ---- health ----------------------------------------------------------------

// institution: registry row ({ status, created_at }); state: stored result or null.
// Returns { level: "green"|"yellow"|"red"|"none", code, message }.
function evaluateRestoreTestHealth({ institution, state, now = Date.now() }) {
  if (institution?.status === "cancelled") {
    return { level: "none", code: "cancelled", message: "বাতিল প্রতিষ্ঠান — পরীক্ষা হয় না।" };
  }
  if (state?.lastStatus === "failed") {
    const first = Array.isArray(state.lastProblems) && state.lastProblems.length ? `: ${state.lastProblems[0]}` : "।";
    return { level: "red", code: "failed", message: `রিস্টোর পরীক্ষায় সমস্যা${first}` };
  }

  const passedMs = state?.lastPassedAt ? Date.parse(state.lastPassedAt) : NaN;
  if (!Number.isFinite(passedMs)) {
    if (state?.lastStatus === "no_copy") {
      return { level: "yellow", code: "no_copy", message: "পরীক্ষার মতো কোনো কপি এখনো নেই।" };
    }
    const createdMs = institution?.created_at ? Date.parse(institution.created_at) : NaN;
    if (Number.isFinite(createdMs) && now - createdMs < NEW_GRACE_DAYS * DAY_MS) {
      return { level: "yellow", code: "new", message: "নতুন প্রতিষ্ঠান — প্রথম রিস্টোর পরীক্ষা এখনো হয়নি।" };
    }
    return { level: "yellow", code: "never", message: "এখনো কোনো রিস্টোর পরীক্ষা হয়নি।" };
  }

  const ageDays = Math.floor((now - passedMs) / DAY_MS);
  if (ageDays > STALE_AFTER_DAYS) {
    return { level: "yellow", code: "stale", message: `শেষ সফল রিস্টোর পরীক্ষা ${ageDays} দিন আগে।` };
  }
  return { level: "green", code: "ok", message: "রিস্টোর পরীক্ষা পাস" };
}

// ---- scheduling ------------------------------------------------------------

function isTestDue(state, now = Date.now(), intervalDays = DEFAULT_INTERVAL_DAYS) {
  const lastMs = state?.lastTestAt ? Date.parse(state.lastTestAt) : NaN;
  if (!Number.isFinite(lastMs)) return true;
  const retry = state.lastStatus === "failed" || state.lastStatus === "no_copy";
  const wait = retry ? RETRY_AFTER_MS : Math.max(HOUR_MS, intervalDays * DAY_MS - DUE_TOLERANCE_MS);
  return now - lastMs >= wait;
}

// rows: [{ institution, state }]. Never-tested first, then oldest test first;
// only those due, at most `limit` per run so the load is spread over the month.
function pickDue(rows, { now = Date.now(), limit = 3, intervalDays = DEFAULT_INTERVAL_DAYS } = {}) {
  const lastOf = (r) => (r.state?.lastTestAt ? Date.parse(r.state.lastTestAt) : -Infinity);
  return rows
    .filter((r) => r.institution?.status !== "cancelled" && isTestDue(r.state, now, intervalDays))
    .sort((a, b) => lastOf(a) - lastOf(b))
    .slice(0, Math.max(0, limit));
}

function shouldAlert(state, now = Date.now()) {
  if (state?.lastStatus !== "failed") return false;
  const last = state.lastAlertAt ? Date.parse(state.lastAlertAt) : NaN;
  return !Number.isFinite(last) || now - last >= ALERT_REPEAT_MS;
}

// result: { status: "passed"|"failed"|"no_copy", copyName, copyCreatedAt, rows,
// tables, durationMs, problems, warnings }. Returns the next stored state;
// keeps lastPassedAt and lastAlertAt from earlier runs.
function mergeResult(prev, result, now = Date.now()) {
  const at = new Date(now).toISOString();
  const keep = prev || {};
  return {
    ...keep,
    lastTestAt: at,
    lastStatus: result.status,
    lastCopy: result.copyName || "",
    lastCopyCreatedAt: result.copyCreatedAt || "",
    lastRows: result.rows || 0,
    lastTables: result.tables || 0,
    lastDurationMs: result.durationMs || 0,
    lastProblems: capList(result.problems || []),
    lastWarnings: capList(result.warnings || []),
    lastPassedAt: result.status === "passed" ? at : keep.lastPassedAt || "",
    // A new pass clears the alert marker so a later failure alerts immediately.
    lastAlertAt: result.status === "passed" ? "" : keep.lastAlertAt || "",
  };
}

module.exports = {
  DEFAULT_INTERVAL_DAYS,
  STALE_AFTER_DAYS,
  TABLE_NAME_RE,
  inspectSnapshot,
  planInserts,
  droppedColumns,
  evaluateRestoreTestHealth,
  isTestDue,
  pickDue,
  shouldAlert,
  mergeResult,
};
