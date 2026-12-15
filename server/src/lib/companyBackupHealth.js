// ============================================================================
// lib/companyBackupHealth.js — green/yellow/red for the COMPANY's own copy
// ============================================================================
// Pure (no I/O). Judges one institution's company-side backup copy (the
// encrypted copy kept in company storage, independent of whatever the
// institution did with its own Google Drive). Used by the platform admin's
// "ব্যাকআপ স্বাস্থ্য" list and by the daily problem e-mail.
// ============================================================================

const HOUR_MS = 60 * 60 * 1000;

const OVERDUE_AFTER_MS = 30 * HOUR_MS; // daily job normally refreshes well inside this
const STALE_AFTER_MS = 48 * HOUR_MS; // same "2 days" rule as the institution-side card
const NEW_GRACE_MS = 48 * HOUR_MS; // a brand-new institution isn't "never backed up" yet

// institution: registry row ({ status, created_at }). state: the stored
// per-institution record ({ lastSuccessAt, lastStatus, lastError, ... }) or
// null. Returns { level: "green"|"yellow"|"red"|"none", code, message }.
function evaluateCompanyCopyHealth({ institution, state, now = Date.now() }) {
  if (institution?.status === "cancelled") {
    return { level: "none", code: "cancelled", message: "বাতিল প্রতিষ্ঠান — নতুন কপি নেওয়া হয় না।" };
  }

  const lastSuccessMs = state?.lastSuccessAt ? Date.parse(state.lastSuccessAt) : NaN;
  const hasSuccess = Number.isFinite(lastSuccessMs);

  if (state?.lastStatus === "failed") {
    return {
      level: "red",
      code: "failed",
      message: `শেষ কপি নেওয়া ব্যর্থ হয়েছে${state.lastError ? `: ${state.lastError}` : "।"}`,
    };
  }

  if (!hasSuccess) {
    const createdMs = institution?.created_at ? Date.parse(institution.created_at) : NaN;
    if (Number.isFinite(createdMs) && now - createdMs < NEW_GRACE_MS) {
      return { level: "yellow", code: "new", message: "নতুন প্রতিষ্ঠান — প্রথম কপি এখনো নেওয়া হয়নি।" };
    }
    return { level: "red", code: "never", message: "এখনো কোনো কপি নেওয়া হয়নি।" };
  }

  const age = now - lastSuccessMs;
  if (age > STALE_AFTER_MS) {
    return { level: "red", code: "stale", message: `শেষ কপি ${Math.floor(age / (24 * HOUR_MS))} দিনের বেশি আগে।` };
  }
  if (age > OVERDUE_AFTER_MS) {
    return { level: "yellow", code: "overdue", message: "কপি নেওয়া নির্ধারিত সময়ের চেয়ে দেরি হচ্ছে।" };
  }
  return { level: "green", code: "ok", message: "ঠিক আছে" };
}

// Rolls a list of { health } rows up into counts for the summary pills.
function summarizeHealth(rows) {
  const out = { green: 0, yellow: 0, red: 0, none: 0 };
  for (const r of rows) out[r.health?.level] = (out[r.health?.level] || 0) + 1;
  return out;
}

module.exports = { evaluateCompanyCopyHealth, summarizeHealth, OVERDUE_AFTER_MS, STALE_AFTER_MS };
