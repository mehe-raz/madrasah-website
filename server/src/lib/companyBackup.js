// ============================================================================
// lib/companyBackup.js — the COMPANY's own backup copy of every institution
// ============================================================================
// Why this exists: an institution's own Google Drive backup depends on the
// institution (auto-backup is off by default, they can disconnect Drive, their
// Google account can break). If a madrasah then loses data and cannot help
// itself, the company must still hold a recent copy. So, independent of every
// institution-side setting, each night this keeps one encrypted copy per
// institution in company-owned S3-compatible storage (Cloudflare R2 /
// Backblaze B2 / any S3 API) under  tenants/<code>/...
//
// File format: JSON snapshot -> gzip -> AES-256-GCM (backupEncryption.js, same
// BACKUP_ENCRYPTION_KEY as Drive copies). Plain data is NEVER uploaded: without
// the encryption key this feature refuses to run.
//
// State (last run / result / sizes / the institution's own backup facts) is a
// small JSON value per institution in registry.platform_settings under
// `company_backup:<code>` — no schema change needed.
//
// This module does no tenant switching itself: routes/backup.js calls
// runForCurrentTenant() from inside withTenantByCode(), passing the two
// tenant-scoped callbacks (exportSnapshot, collectFacts).
// ============================================================================

const crypto = require("crypto");
const zlib = require("zlib");
const registryDb = require("../registryDb");
const backupEncryption = require("./backupEncryption");
const { createClient } = require("./s3Lite");
const { selectBackupsToKeep } = require("./backupRetention");
const { evaluateCompanyCopyHealth, summarizeHealth } = require("./companyBackupHealth");

const HOUR_MS = 60 * 60 * 1000;
const ALERT_REPEAT_MS = 24 * HOUR_MS;
const CODE_RE = /^[a-z0-9][a-z0-9-]{0,40}$/i;

function getConfig() {
  const env = process.env;
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 && String(v).trim() !== "" ? Math.floor(Number(v)) : d);
  return {
    endpoint: (env.COMPANY_BACKUP_S3_ENDPOINT || "").trim(),
    region: (env.COMPANY_BACKUP_S3_REGION || "auto").trim(),
    bucket: (env.COMPANY_BACKUP_S3_BUCKET || "").trim(),
    accessKeyId: (env.COMPANY_BACKUP_S3_ACCESS_KEY_ID || "").trim(),
    secretAccessKey: (env.COMPANY_BACKUP_S3_SECRET_ACCESS_KEY || "").trim(),
    keepRecent: Math.max(1, num(env.COMPANY_BACKUP_KEEP_RECENT, 14)),
    keepMonthly: num(env.COMPANY_BACKUP_KEEP_MONTHLY, 12),
    intervalHours: Math.max(1, num(env.COMPANY_BACKUP_INTERVAL_HOURS, 24)),
  };
}

// Storage settings present AND encryption available. (Refusing to run without
// the encryption key is deliberate: this storage must never hold plain data.)
function describeSetup() {
  const c = getConfig();
  const missing = [];
  if (!c.endpoint) missing.push("COMPANY_BACKUP_S3_ENDPOINT");
  if (!c.bucket) missing.push("COMPANY_BACKUP_S3_BUCKET");
  if (!c.accessKeyId) missing.push("COMPANY_BACKUP_S3_ACCESS_KEY_ID");
  if (!c.secretAccessKey) missing.push("COMPANY_BACKUP_S3_SECRET_ACCESS_KEY");
  if (!backupEncryption.isConfigured()) missing.push("BACKUP_ENCRYPTION_KEY");
  return { configured: missing.length === 0, missing };
}

function isConfigured() {
  return describeSetup().configured;
}

let cachedClient = null;
let cachedClientSig = "";
function getClient() {
  const c = getConfig();
  const sig = [c.endpoint, c.region, c.bucket, c.accessKeyId, c.secretAccessKey].join("|");
  if (!cachedClient || sig !== cachedClientSig) {
    cachedClient = createClient(c);
    cachedClientSig = sig;
  }
  return cachedClient;
}

function assertCode(code) {
  if (!CODE_RE.test(String(code || ""))) throw new Error(`Invalid institution code: "${code}"`);
  return String(code).toLowerCase();
}

const prefixFor = (code) => `tenants/${assertCode(code)}/`;

function stampFor(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-"); // 2026-12-12T02-00-05-123Z
}

function buildObjectKey(code, date = new Date()) {
  return `${prefixFor(code)}madrasah-backup-${stampFor(date)}.json.gz.enc`;
}

// Copy file names we ever create; anything else is refused before it can be
// turned into a storage key (no path tricks via the API).
const COPY_NAME_RE = /^madrasah-backup-[A-Za-z0-9._-]+\.json\.gz\.enc$/;
function isValidCopyName(name) {
  return COPY_NAME_RE.test(String(name || ""));
}

function keyForCopy(code, name) {
  if (!isValidCopyName(name)) throw new Error("অবৈধ কপির নাম");
  return `${prefixFor(code)}${name}`;
}

// Raw (still encrypted) bytes of one copy.
async function getCopy(code, name) {
  return getClient().getObject(keyForCopy(code, name));
}

// ---- per-institution state -------------------------------------------------

const stateKey = (code) => `company_backup:${assertCode(code)}`;

async function getState(code) {
  const raw = await registryDb.getPlatformSetting(stateKey(code), null);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function saveState(code, patch) {
  const next = { ...((await getState(code)) || {}), ...patch };
  await registryDb.setPlatformSetting(stateKey(code), JSON.stringify(next));
  return next;
}

// ---- copies in storage -----------------------------------------------------

// Newest first: [{ key, name, size, createdTime }]
async function listCopies(code) {
  const objects = await getClient().listObjects(prefixFor(code));
  return objects
    .filter((o) => o.key.endsWith(".enc"))
    .map((o) => ({ key: o.key, name: o.key.split("/").pop(), size: o.size, createdTime: o.lastModified }))
    .sort((a, b) => Date.parse(b.createdTime) - Date.parse(a.createdTime));
}

async function pruneCopies(code, copies) {
  const { keepRecent, keepMonthly } = getConfig();
  const { remove } = selectBackupsToKeep(
    copies.map((c) => ({ id: c.key, createdTime: c.createdTime })),
    keepRecent,
    keepMonthly
  );
  for (const r of remove) {
    try {
      await getClient().deleteObject(r.id);
    } catch (err) {
      console.warn(`companyBackup: could not delete old copy ${r.id}:`, err.message);
    }
  }
}

// ---- the run ---------------------------------------------------------------

// Must be called inside withTenantByCode(). `exportSnapshot()` returns the
// tenant's JSON snapshot ({ tables, counts, ... }); `collectFacts()` returns
// the institution's OWN backup facts (auto on/off, Drive connected, last
// backup) so the platform list can show them without opening every tenant.
// Never throws: the result is { status: uploaded|unchanged|not_due|failed|
// not_configured, error? }.
async function runForCurrentTenant({ institution, exportSnapshot, collectFacts, force = false }) {
  const code = assertCode(institution.code);
  if (!isConfigured()) return { status: "not_configured" };

  const cfg = getConfig();
  const now = Date.now();
  const state = (await getState(code)) || {};

  // 2h tolerance so a daily cron that fires a few minutes earlier than
  // yesterday's run still counts as due (otherwise it would skip every other day).
  const dueMs = Math.max(HOUR_MS, cfg.intervalHours * HOUR_MS - 2 * HOUR_MS);
  const lastSuccessMs = state.lastSuccessAt ? Date.parse(state.lastSuccessAt) : NaN;
  if (!force && state.lastStatus !== "failed" && Number.isFinite(lastSuccessMs) && now - lastSuccessMs < dueMs) {
    return { status: "not_due" };
  }

  let facts = null;
  try {
    facts = await collectFacts();
  } catch (err) {
    console.warn(`companyBackup(${code}): could not collect tenant facts:`, err.message);
  }
  const base = { name: institution.name || "", lastAttemptAt: new Date(now).toISOString(), ...(facts ? { tenant: facts } : {}) };

  try {
    const snapshot = await exportSnapshot();
    const json = JSON.stringify(snapshot);
    const hash = crypto.createHash("sha256").update(JSON.stringify(snapshot.tables)).digest("hex");
    const rowCount = Object.values(snapshot.counts || {}).reduce((s, n) => s + (Number(n) || 0), 0);

    // Nothing changed since the copy we already hold → just record "verified
    // current" (a forced run always writes a fresh file).
    if (!force && state.lastHash && hash === state.lastHash && state.lastCopyAt) {
      await saveState(code, { ...base, lastSuccessAt: new Date().toISOString(), lastStatus: "unchanged", lastError: "" });
      return { status: "unchanged" };
    }

    const packed = backupEncryption.encryptBuffer(zlib.gzipSync(Buffer.from(json)));
    const key = buildObjectKey(code, new Date());
    await getClient().putObject(key, packed, "application/octet-stream");

    try {
      await pruneCopies(code, await listCopies(code));
    } catch (err) {
      console.warn(`companyBackup(${code}): pruning failed:`, err.message);
    }

    const stamp = new Date().toISOString();
    await saveState(code, {
      ...base,
      lastSuccessAt: stamp,
      lastCopyAt: stamp,
      lastStatus: "uploaded",
      lastError: "",
      lastHash: hash,
      lastSizeBytes: packed.length,
      lastRowCount: rowCount,
      lastKey: key,
    });
    return { status: "uploaded", key, sizeBytes: packed.length };
  } catch (err) {
    console.warn(`companyBackup(${code}) failed:`, err.message);
    await saveState(code, { ...base, lastStatus: "failed", lastError: err.message || String(err) }).catch(() => {});
    return { status: "failed", error: err.message || String(err) };
  }
}

// For failures that happen before runForCurrentTenant() could even start
// (e.g. the tenant schema could not be opened): record them so the list shows
// red with the reason instead of the problem staying invisible.
async function recordFailure(institution, message) {
  try {
    await saveState(institution.code, {
      name: institution.name || "",
      lastAttemptAt: new Date().toISOString(),
      lastStatus: "failed",
      lastError: message || "অজানা ত্রুটি",
    });
  } catch (err) {
    console.warn("companyBackup: could not record failure:", err.message);
  }
}

// After a restore the stored "unchanged" fingerprint no longer describes the
// live data, so clear it: the next nightly run then writes a fresh copy of the
// restored state instead of treating it as "nothing changed".
async function markRestored(institution, { file, tables, safetyKey, byEmail }) {
  try {
    await saveState(institution.code, {
      lastHash: "",
      lastRestoreAt: new Date().toISOString(),
      lastRestoreFile: file,
      lastRestoreTables: tables,
      lastRestoreSafetyKey: safetyKey || "",
      lastRestoreBy: byEmail || "",
    });
  } catch (err) {
    console.warn("companyBackup: could not record restore:", err.message);
  }
}

// ---- health list + problem digest -----------------------------------------

async function listHealth(now = Date.now()) {
  const institutions = await registryDb.listInstitutions();
  const rows = [];
  for (const inst of institutions) {
    let state = null;
    try {
      state = await getState(inst.code);
    } catch {
      state = null;
    }
    rows.push({
      id: inst.id,
      code: inst.code,
      name: inst.name,
      status: inst.status,
      health: evaluateCompanyCopyHealth({ institution: inst, state, now }),
      state,
    });
  }
  return rows;
}

// Institutions in red whose problem we have not e-mailed about in 24h.
// Returns the rows to alert on (caller sends ONE digest e-mail, then calls
// markAlerted with them so the same problem is not repeated every night).
async function collectAlertable(now = Date.now()) {
  const rows = await listHealth(now);
  return rows.filter((r) => {
    if (r.health.level !== "red") return false;
    const last = r.state?.lastAlertAt ? Date.parse(r.state.lastAlertAt) : NaN;
    return !Number.isFinite(last) || now - last >= ALERT_REPEAT_MS;
  });
}

async function markAlerted(rows) {
  const stamp = new Date().toISOString();
  for (const r of rows) {
    try {
      await saveState(r.code, { lastAlertAt: stamp });
    } catch (err) {
      console.warn("companyBackup: could not record alert time:", err.message);
    }
  }
}

module.exports = {
  getConfig,
  describeSetup,
  isConfigured,
  buildObjectKey,
  prefixFor,
  getState,
  listCopies,
  isValidCopyName,
  keyForCopy,
  getCopy,
  markRestored,
  runForCurrentTenant,
  recordFailure,
  listHealth,
  collectAlertable,
  markAlerted,
  summarizeHealth,
};
