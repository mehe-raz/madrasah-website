const express = require("express");
const { isAllowedOrigin } = require("../lib/allowedOrigins");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const zlib = require("zlib");
const db = require("../db");
const { requirePermission } = require("../middleware/rbac");
const googleDrive = require("../lib/googleDrive");
const companyBackup = require("../lib/companyBackup");
const restoreTest = require("../lib/restoreTest");
const { notifyCompanyBackupProblems } = require("../lib/backupAlert");
const backupEncryption = require("../lib/backupEncryption");
const { readRowsToKeep, fitRows } = require("../lib/restoreKeep");
const { withRestoreLock, RestoreLockError } = require("../lib/restoreLock");
const { recordBackupEvent } = require("../lib/backupAudit");
const { recordAudit } = require("../lib/auditLog");
const tenantResolve = require("../middleware/tenantResolve");
const registryDb = require("../registryDb");
const { createNotification } = require("../lib/notifications");
const adminPush = require("../lib/adminPush");
const backupMirror = require("../lib/backupMirror");
const { sparingly } = require("../lib/idle");
const {
  STALE_AFTER_MS,
  STALE_ALERT_REPEAT_MS,
  SERVER_MANAGED_CONFIG_KEYS,
  describeDevice,
  evaluateBackupHealth,
} = require("../lib/backupStatus");

// Fires the moment an automatic backup genuinely fails — never for the
// normal "no data changed, skipped Drive upload" case (see
// driveUploadSkipped below), only for real failures the owner would
// otherwise have no way of finding out about short of opening Settings
// themselves. Writes an in-app notification-bell entry AND sends a real
// browser/phone push (best-effort, silently no-ops if push isn't
// configured — see lib/adminPush.js) to every Super Admin. Never throws —
// an alerting failure must not make the underlying backup failure worse.
async function alertBackupFailure(reason) {
  try {
    await createNotification({
      type: "backup_failed",
      title: "স্বয়ংক্রিয় ব্যাকআপ ব্যর্থ হয়েছে",
      body: reason,
      targetRoles: ["Super Admin"],
      link: "/settings",
    });
  } catch (e) {
    console.error("alertBackupFailure: in-app notification write failed:", e.message);
  }
  try {
    await adminPush.notifyByRole("Super Admin", {
      title: "⚠️ ব্যাকআপ ব্যর্থ হয়েছে",
      body: reason,
      url: "/settings",
    });
  } catch (e) {
    console.error("alertBackupFailure: push notification failed:", e.message);
  }
}

// Companion to alertBackupFailure above, fired after a scheduled backup
// actually completes — same in-app-notification + push shape, just the
// happy-path message. Only called from runDueBackupCheck (i.e. only for
// automatic/scheduled runs), never for a manual "Backup now" click or the
// safety backup taken right before a restore — those already show their
// result directly in the UI, so a push for them would just be noise.
async function alertBackupSuccess(reason) {
  try {
    await createNotification({
      type: "backup_success",
      title: "স্বয়ংক্রিয় ব্যাকআপ সম্পন্ন হয়েছে",
      body: reason,
      targetRoles: ["Super Admin"],
      link: "/settings",
    });
  } catch (e) {
    console.error("alertBackupSuccess: in-app notification write failed:", e.message);
  }
  try {
    await adminPush.notifyByRole("Super Admin", {
      title: "✅ ব্যাকআপ সম্পন্ন হয়েছে",
      body: reason,
      url: "/settings",
    });
  } catch (e) {
    console.error("alertBackupSuccess: push notification failed:", e.message);
  }
}

// Fires when NO backup (automatic or manual) has completed for 2+ days —
// the "backup isn't even running" case that alertBackupFailure can never
// catch, because nothing ran to fail. Same in-app bell + push shape as the
// two alerts above. Never throws.
async function alertBackupStale(reason) {
  try {
    await createNotification({
      type: "backup_stale",
      title: "ব্যাকআপ চলছে না",
      body: reason,
      targetRoles: ["Super Admin"],
      link: "/settings",
    });
  } catch (e) {
    console.error("alertBackupStale: in-app notification write failed:", e.message);
  }
  try {
    await adminPush.notifyByRole("Super Admin", {
      title: "⚠️ ব্যাকআপ চলছে না",
      body: reason,
      url: "/settings",
    });
  } catch (e) {
    console.error("alertBackupStale: push notification failed:", e.message);
  }
}

const router = express.Router();
// Defense-in-depth: don't rely solely on the global rbacMiddleware in index.js.
// (Every route below additionally requires Super Admin specifically — backup
// data includes password hashes and full financial records, so the broader
// "settings" permission that Admin also holds isn't enough on its own.)
router.use(requirePermission("settings"));
const backupDir = path.join(__dirname, "..", "..", "backups");
const CONFIG_KEY = "backupConfig";
// Must match CONFIG_KEY in lib/googleDrive.js — that's the settings row that
// holds the connected account's OAuth tokens. Referenced here (not imported)
// because it's not exported there; kept as a named constant so the intent at
// each call site below is obvious rather than a bare string literal.
const GOOGLE_DRIVE_AUTH_KEYS = Object.values(googleDrive.SLOT_KEYS); // primary + secondary account
const DRIVE_SLOT_LABEL_BN = { primary: "প্রধান", secondary: "দ্বিতীয়" };
// Which config fields belong to which Drive account (primary keeps the
// original names so existing installs/config rows keep working unchanged).
const DRIVE_SLOT_FIELDS = {
  primary: { hash: "lastBackupHash", status: "lastDriveStatus", error: "lastDriveError" },
  secondary: { hash: "lastBackupHash2", status: "lastDrive2Status", error: "lastDrive2Error" },
};
const BACKUP_FORMAT = "madrasah-pg-json";
const BACKUP_VERSION = 2;
const RESTORE_REQUIRED_TABLES = ["users", "students", "settings"];

const BACKUP_TABLES = [
  "students",
  "attendance",
  "fee_charges",
  "payments",
  "income",
  "expenses",
  "hifz_logs",
  "settings",
  "users",
  "password_resets",
  "delete_requests",
  // ---- Added later: every remaining data table in server/sql/supabase_schema.sql
  // that holds real (non-transient) data. ORDER MATTERS — restoreJsonBackup()
  // inserts in this order and TRUNCATEs in reverse, so a table must come after
  // every table it has a foreign key to (parents first, children last):
  //   shifts -> staff -> staff_attendance / attendance_logs
  //   guardian_accounts -> guardian_students / guardian_reminders -> guardian_messages
  //   camera_bridges -> cameras -> camera_alarms
  // New tables must keep to that rule or restore fails with an FK violation.
  //
  // Deliberately NOT included (transient / self-describing, safe to lose):
  //   backup_restore_events (history of restores themselves; the restore writes
  //     its own row after the transaction), sync_requests (offline idempotency
  //     cache), device_commands (machine command queue — rebuilt from current
  //     gate state, never replayed), camera_events (high-volume event log),
  //     imou_account (a secret; the Admin connects it again), imou_usage (a counter),
  //     machine_tests (notes from before buying a machine).
  // Restoring a parent table already TRUNCATEs these via CASCADE, which is the
  // behaviour we want for them.
  "attendance_devices",
  "shifts",
  "staff",
  "staff_attendance",
  "attendance_logs",
  "results",
  "student_call_log",
  "receipt_counters",
  "audit_logs",
  "admissions",
  "notifications",
  "notification_reads",
  "guardian_accounts",
  "guardian_students",
  "teacher_class_assignments",
  "class_shifts",
  "class_posts",
  "class_post_reads",
  "guardian_reminders",
  "guardian_messages",
  "guardian_push_subscriptions",
  "admin_push_subscriptions",
  "sms_wallets",
  "sms_transactions",
  "institution_payment_gateways",
  "bkash_payment_intents",
  "own_sms_gateway",
  "sms_contacts",
  "sms_broadcast_logs",
  "camera_bridges",
  "cameras",
  "camera_alarms",
  "alarm_sounds",
  "gate_access",
  "leave_passes",
];

function defaultConfig() {
  return {
    enabled: false,
    intervalHours: 24,
    keepLocalCopies: 14,
    // Separate cap from keepLocalCopies because Drive has no automatic
    // rotation of its own (see pruneOldBackups in lib/googleDrive.js) — left
    // unbounded, every scheduled run would just add another file forever.
    keepDriveCopies: 14,
    // Extra long-term copies kept in Drive on top of the recent ones above:
    // the newest backup of each of the last N months (0 = off). Lets a
    // mistake noticed weeks later still be rolled back.
    keepMonthlyDriveCopies: 12,
    destinations: ["", "", ""],
    lastRunAt: "",
    // Sha256 of the last backup's table contents (see computeDataHash
    // below). Lets createBackup() detect "nothing changed since last time"
    // and skip uploading a byte-for-byte duplicate to Drive.
    lastBackupHash: "",
    lastBackupHash2: "", // same, for the second Google account
    // Server-maintained status fields for the "ব্যাকআপ অবস্থা" card (see
    // SERVER_MANAGED_CONFIG_KEYS in lib/backupStatus.js — PUT /config never
    // lets the client overwrite these).
    lastBackupSizeBytes: 0,
    lastBackupTableCount: 0,
    lastBackupRowCount: 0,
    lastDriveStatus: "", // uploaded | skipped | failed | not_connected
    lastDriveError: "",
    lastDrive2Status: "", // second Google account: uploaded | skipped | failed | not_connected
    lastDrive2Error: "",
    monitoringSince: "", // first time the stale-backup check saw this institution
    lastStaleAlertAt: "",
  };
}

async function getConfig() {
  const row = await db.get("SELECT value FROM settings WHERE key = $1", [CONFIG_KEY]);
  if (!row) return defaultConfig();
  try {
    return { ...defaultConfig(), ...JSON.parse(row.value) };
  } catch {
    return defaultConfig();
  }
}

async function saveConfig(config) {
  const destinations = (Array.isArray(config.destinations) ? config.destinations.slice(0, 3) : ["", "", ""]).map(
    (d) => {
      const trimmed = String(d || "").trim();
      // Reject relative segments so a typo like "../.." can't walk the
      // destination outside of wherever the admin intended. Now that this
      // route requires Super Admin, this is a safety net against mistakes
      // more than an attack defense, but it's cheap to keep.
      if (trimmed && trimmed.includes("..")) return "";
      return trimmed;
    }
  );
  const clean = {
    ...defaultConfig(),
    ...config,
    intervalHours: Math.max(1, Number(config.intervalHours) || 24),
    keepLocalCopies: Math.max(1, Number(config.keepLocalCopies) || 14),
    keepDriveCopies: Math.max(1, Number(config.keepDriveCopies) || 14),
    keepMonthlyDriveCopies: Number.isFinite(Number(config.keepMonthlyDriveCopies))
      ? Math.min(60, Math.max(0, Math.floor(Number(config.keepMonthlyDriveCopies))))
      : 12,
    destinations,
  };
  await db.run(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [CONFIG_KEY, JSON.stringify(clean)]
  );
  return clean;
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// Same allow-list as the CORS check in index.js (lib/allowedOrigins.js).
function isAllowedReturnOrigin(origin) {
  return Boolean(origin) && isAllowedOrigin(origin);
}

function safeOriginFromUrl(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function defaultClientOrigin() {
  return (
    (process.env.CLIENT_ORIGIN || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)[0] || "/"
  );
}

// Both restore routes take an optional `?tables=students,attendance,...`
// query param (the file-upload route already uses its body for the raw
// backup bytes, so the selection can't travel in the body there). Returns
// null (meaning "everything in the backup", the pre-existing behavior) when
// the param is absent so old bookmarked links / API callers are unaffected.
function parseSelectedTables(req) {
  const raw = req.query?.tables;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const list = raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  return list.length ? list : null;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

async function exportJsonBackup() {
  const tables = {};
  const counts = {};
  for (const table of BACKUP_TABLES) {
    tables[table] = await db.all(`SELECT * FROM ${table}`);
    counts[table] = Array.isArray(tables[table]) ? tables[table].length : 0;
  }
  return {
    version: BACKUP_VERSION,
    format: BACKUP_FORMAT,
    exportedAt: new Date().toISOString(),
    tables,
    counts,
  };
}

// Hashes only the table contents — never `exportedAt`, which is different
// on every single call by definition and would make every backup "look"
// changed even when the underlying data is byte-for-byte identical. Two
// exports of the same data always produce the same hash, so createBackup()
// below can tell "nothing changed since the last backup" apart from "real
// new data" and only upload to Drive (and only count against
// keepDriveCopies) in the second case.
function computeDataHash(snapshot) {
  return crypto.createHash("sha256").update(JSON.stringify(snapshot.tables)).digest("hex");
}

function normalizeBackupDocument(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Invalid madrasah backup file");
  }
  if (data.format && data.format !== BACKUP_FORMAT) {
    throw new Error(`Unsupported backup format: ${data.format}`);
  }
  const version = Number.isInteger(data.version) ? data.version : 1;
  if (version > BACKUP_VERSION) {
    throw new Error(`Backup version ${version} is newer than this server can restore`);
  }
  if (!data.tables || typeof data.tables !== "object" || Array.isArray(data.tables)) {
    throw new Error("Invalid madrasah backup file");
  }

  const missing = RESTORE_REQUIRED_TABLES.filter((t) => !Array.isArray(data.tables[t]));
  if (missing.length) {
    throw new Error(`Backup is missing required tables: ${missing.join(', ')}`);
  }

  const unsupported = Object.keys(data.tables).filter((table) => !BACKUP_TABLES.includes(table));
  const warnings = [];
  if (version < BACKUP_VERSION) warnings.push(`Older backup version ${version}; restore will still proceed.`);
  if (unsupported.length) warnings.push(`Ignoring unsupported tables: ${unsupported.join(', ')}`);

  return { data, version, warnings, unsupported };
}

async function getTableColumns(tx, table) {
  const rows = await tx.all(
    `SELECT column_name, data_type
     FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = $1
     ORDER BY ordinal_position`,
    [table]
  );
  const columns = rows.map((r) => r.column_name);
  columns.json = new Set(rows.filter((r) => /^jsonb?$/.test(r.data_type)).map((r) => r.column_name));
  return columns;
}

function toRestoreRow(row, allowedColumns) {
  const allowed = new Set(allowedColumns);
  const cleaned = {};
  for (const [key, value] of Object.entries(row || {})) {
    if (!allowed.has(key)) continue;
    // pg would send a JS array as a Postgres array, which a jsonb column rejects.
    const asJson = value !== null && typeof value === "object" && allowedColumns.json?.has(key);
    cleaned[key] = asJson ? JSON.stringify(value) : value;
  }
  return cleaned;
}

// Inserts `rows` into `table` using multi-row INSERT statements instead of
// one INSERT per row. A restore's real cost isn't Postgres's work — it's the
// network round trip to it (this server talks to a remote managed DB), and
// the old code paid that round trip ~2000+ times for a typical backup
// (1500 attendance rows alone). Batching cuts that to roughly one round
// trip per table.
//
// Rows are grouped by their exact set of present columns (same idea as
// toRestoreRow) because a single INSERT statement needs one fixed column
// list — in practice every row of a table shares the same keys (they all
// came from one `SELECT * FROM table` when the backup was made), so this
// almost always ends up as a single group per table, not a fallback to
// per-row. CHUNK_ROWS is capped by column count so a single statement never
// approaches Postgres's ~65535 bound-parameter limit.
async function insertRowsBatched(tx, table, rows, allowedColumns) {
  let inserted = 0;
  let i = 0;
  while (i < rows.length) {
    const first = toRestoreRow(rows[i], allowedColumns);
    const cols = Object.keys(first);
    if (!cols.length) {
      i += 1;
      continue;
    }
    const colKey = cols.slice().sort().join(",");
    const chunkRows = Math.max(1, Math.min(500, Math.floor(60000 / cols.length)));

    const group = [first];
    let j = i + 1;
    while (j < rows.length && group.length < chunkRows) {
      const cleaned = toRestoreRow(rows[j], allowedColumns);
      if (Object.keys(cleaned).sort().join(",") !== colKey) break;
      group.push(cols.reduce((acc, c) => ((acc[c] = cleaned[c]), acc), {}));
      j += 1;
    }

    const quotedCols = cols.map((c) => `"${c}"`).join(", ");
    const values = [];
    const rowPlaceholders = group.map((row, rIdx) => {
      const placeholders = cols.map((_, cIdx) => `$${rIdx * cols.length + cIdx + 1}`);
      for (const c of cols) values.push(row[c]);
      return `(${placeholders.join(", ")})`;
    });
    await tx.run(`INSERT INTO ${table} (${quotedCols}) VALUES ${rowPlaceholders.join(", ")}`, values);
    inserted += group.length;
    i = j;
  }
  return inserted;
}

// GENERATED BY DEFAULT AS IDENTITY columns (every restored table here
// except "settings", which has a text key, not a numeric id) keep their own
// sequence, separate from the actual id values just inserted. Restoring
// explicit ids — so students/attendance/payments/hifz_logs etc. keep the
// exact ids their cross-references (attendance.studentId, income.studentId,
// hifz_logs.studentId...) already point at — never advances that sequence;
// Postgres has no way to know we just did that. Left alone, the very next
// INSERT that doesn't specify an id (i.e. every normal "add a new
// student/attendance/income/expense/hifz entry" from the app, from then on)
// calls nextval(), which still returns 1 and collides with the id=1 row
// that was just restored — this is the "duplicate" error reported right
// after restoring a backup that has real data in it. This bumps each
// table's sequence past the highest id actually restored so nextval() is
// safe again. `table` always comes from the BACKUP_TABLES whitelist (same
// trust level as the TRUNCATE TABLE ${table} call above), never user input.
// GENERATED BY DEFAULT AS IDENTITY columns (every restored table here
// except "settings", which has a text key, not a numeric id) keep their own
// sequence, separate from the actual id values just inserted. Restoring
// explicit ids — so students/attendance/payments/hifz_logs etc. keep the
// exact ids their cross-references (attendance.studentId, income.studentId,
// hifz_logs.studentId...) already point at — never advances that sequence;
// Postgres has no way to know we just did that. Left alone, the very next
// INSERT that doesn't specify an id (i.e. every normal "add a new
// student/attendance/income/expense/hifz entry" from the app, from then on)
// calls nextval(), which still returns 1 and collides with the id=1 row
// that was just restored — this is the "duplicate" error reported right
// after restoring a backup that has real data in it. This bumps each
// table's sequence past the highest id actually restored so nextval() is
// safe again. `table` always comes from the BACKUP_TABLES whitelist (same
// trust level as the TRUNCATE TABLE ${table} call above), never user input.
//
// `hasIdColumn` must be checked BEFORE calling pg_get_serial_sequence:
// unlike most "return NULL if not applicable" Postgres functions, it
// throws ("column ... of relation ... does not exist") rather than
// returning NULL when the column itself doesn't exist — which "settings"
// hits every time, since it has no id column at all. allowedColumns is
// already fetched by the caller, so reuse it instead of a second query.
async function resetIdentitySequence(tx, table, allowedColumns) {
  if (!allowedColumns.includes("id")) return;
  await tx.run(`
    DO $$
    DECLARE seqname text;
    BEGIN
      seqname := pg_get_serial_sequence('${table}', 'id');
      IF seqname IS NOT NULL THEN
        EXECUTE format('SELECT setval(%L, COALESCE((SELECT MAX(id) FROM ${table}), 0) + 1, false)', seqname);
      END IF;
    END $$;
  `);
}

async function getCounts(tx, tables) {
  const counts = {};
  for (const table of tables) {
    const row = await tx.get(`SELECT COUNT(*)::int AS c FROM ${table}`);
    counts[table] = row?.c || 0;
  }
  return counts;
}

// NOTE: backups are JSON-only, on purpose. An earlier version also produced a
// pg_dump/psql SQL format, but restoring that onto a live, already-existing
// database required "--clean" (drop-and-recreate), which on managed Postgres
// (Supabase/Render) can drop and fail to properly recreate the "public"
// schema itself — taking the whole app down at boot ("no schema has been
// selected to create in"), far worse than a bad data restore. JSON restore
// only ever TRUNCATEs + INSERTs rows inside a single transaction; it never
// touches schema, so it can't cause that class of outage.
async function createBackup(config = null) {
  const activeConfig = config || (await getConfig());
  ensureDir(backupDir);
  const time = stamp();
  const filename = `madrasah-backup-${time}.json`;
  const localPath = path.join(backupDir, filename);

  const snapshot = await exportJsonBackup();
  const dataHash = computeDataHash(snapshot);
  fs.writeFileSync(localPath, JSON.stringify(snapshot, null, 2));
  const backupSizeBytes = fs.statSync(localPath).size;
  const backupRowCount = Object.values(snapshot.counts || {}).reduce((sum, n) => sum + (Number(n) || 0), 0);

  activeConfig.destinations
    .map((d) => String(d || "").trim())
    .filter(Boolean)
    .forEach((dest) => {
      ensureDir(dest);
      fs.copyFileSync(localPath, path.join(dest, filename));
    });

  const copies = fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith("madrasah-backup-") && f.endsWith(".json"))
    .sort()
    .reverse();
  copies.slice(activeConfig.keepLocalCopies).forEach((f) => fs.unlinkSync(path.join(backupDir, f)));

  // Each connected Google account is handled independently: its own
  // "nothing changed since my last upload" check, its own upload, its own
  // retention pruning and its own failure alert — so one broken account can
  // never block, or hide a problem in, the other.
  // (The local copy above still happens every time regardless — it's cheap,
  // already rotated by keepLocalCopies, and "Download backup" always needs
  // a fresh file to hand to the browser.)
  const slotResults = {}; // slot -> { status: uploaded|skipped|failed|not_connected, error }
  const pendingSlots = [];
  for (const slot of googleDrive.SLOTS) {
    const storedHash = activeConfig[DRIVE_SLOT_FIELDS[slot].hash];
    if (dataHash && storedHash && dataHash === storedHash) {
      slotResults[slot] = { status: "skipped", error: "" };
      console.log(`Backup data unchanged since the last ${slot} Drive upload — skipping Drive upload for ${filename}.`);
    } else {
      pendingSlots.push(slot);
    }
  }

  let tempEncPath = null;
  try {
    let uploadPath = localPath;
    let uploadFilename = filename;
    let uploadMimeType = "application/json";

    if (pendingSlots.length) {
      if (backupEncryption.isConfigured()) {
        tempEncPath = `${localPath}.enc`;
        backupEncryption.encryptFile(localPath, tempEncPath);
        uploadPath = tempEncPath;
        uploadFilename = `${filename}.enc`;
        uploadMimeType = "application/octet-stream";
      } else {
        console.warn(
          "BACKUP_ENCRYPTION_KEY is not set — backups uploaded to Google Drive will be plain, readable JSON."
        );
      }
    }

    for (const slot of pendingSlots) {
      try {
        const uploaded = await googleDrive.uploadBackupFile(uploadPath, uploadFilename, uploadMimeType, slot);
        if (!uploaded) {
          slotResults[slot] = { status: "not_connected", error: "" };
          continue;
        }
        console.log(`Backup uploaded to Google Drive (${slot}): ${uploadFilename}`);
        slotResults[slot] = { status: "uploaded", error: "" };
        // Only trim once something new actually landed.
        await googleDrive.pruneOldBackups(activeConfig.keepDriveCopies, activeConfig.keepMonthlyDriveCopies, slot);
      } catch (err) {
        // Best-effort, same as the local folder destinations above: a failed
        // upload must never block the backup itself from completing — but the
        // owner still needs to know THIS account's off-site copy didn't land.
        console.warn(`Google Drive backup upload failed (${slot}):`, err.message);
        slotResults[slot] = { status: "failed", error: err.message || String(err) };
        await alertBackupFailure(
          `${DRIVE_SLOT_LABEL_BN[slot]} Google অ্যাকাউন্টে ব্যাকআপ আপলোড করা যায়নি: ${err.message}`
        );
      }
    }
  } catch (err) {
    // Encryption (shared by every pending upload) failed: nothing was sent.
    console.warn("Preparing the Drive upload failed:", err.message);
    for (const slot of pendingSlots) {
      if (!slotResults[slot]) slotResults[slot] = { status: "failed", error: err.message || String(err) };
    }
    await alertBackupFailure(`Google Drive-এ ব্যাকআপ আপলোডের প্রস্তুতি ব্যর্থ হয়েছে: ${err.message}`);
  } finally {
    if (tempEncPath && fs.existsSync(tempEncPath)) fs.unlinkSync(tempEncPath);
  }

  const driveUploadSkipped = slotResults.primary?.status === "skipped";
  const failedSlots = googleDrive.SLOTS.filter((slot) => slotResults[slot]?.status === "failed");
  const driveUploadError = failedSlots.length
    ? failedSlots.map((slot) => `${DRIVE_SLOT_LABEL_BN[slot]}: ${slotResults[slot].error}`).join(" | ")
    : null;

  // Per slot, "commit" today's hash only when that account really holds this
  // data (uploaded) or already did (skipped). A failed or not-connected
  // account keeps its old hash, so the next run retries it instead of
  // wrongly assuming it is up to date.
  const slotPatch = {};
  for (const slot of googleDrive.SLOTS) {
    const f = DRIVE_SLOT_FIELDS[slot];
    const result = slotResults[slot] || { status: "not_connected", error: "" };
    const committed = result.status === "uploaded" || result.status === "skipped";
    slotPatch[f.hash] = committed && dataHash ? dataHash : activeConfig[f.hash] || "";
    slotPatch[f.status] = result.status;
    slotPatch[f.error] = result.error || "";
  }

  const saved = await saveConfig({
    ...activeConfig,
    ...slotPatch,
    lastRunAt: new Date().toISOString(),
    lastBackupSizeBytes: backupSizeBytes,
    lastBackupTableCount: BACKUP_TABLES.length,
    lastBackupRowCount: backupRowCount,
  });
  return { filename, localPath, format: "json", config: saved, driveUploadSkipped, driveUploadError, driveSlots: slotResults };
}

// `options.selectedTables`, when given, narrows a restore down to only those
// sections (e.g. the admin unchecked "users" and "income" in the restore
// preview). Anything not in BACKUP_TABLES is ignored rather than rejected,
// so a stale/garbled value from an old client just falls back safely.
// `options.actingUser` is who clicked "Confirm restore" — see the
// self-account preservation block below for why it's needed.
// `options.stripGoogleDriveAuth`, when true, drops the backed-up Google
// Drive connection (its OAuth tokens live in the "settings" table under
// GOOGLE_DRIVE_AUTH_KEYS) instead of restoring it. This is set for manual
// file-upload restores only (see performRestore's callers): someone
// installing fresh and uploading an old .json/.enc backup should NOT end up
// silently connected to whichever Google Drive account the ORIGINAL
// institution had linked — that's a different institution's Drive, and
// connecting to it must always be a deliberate action taken from the
// Google Drive section itself, never an automatic side effect of restoring
// a file. (Restoring directly from a Drive file the admin already picked
// in that section is a different case — they explicitly chose that
// account, so its connection is left alone there.)
async function restoreJsonBackup(data, options = {}) {
  const { data: backup, version, warnings } = normalizeBackupDocument(data);
  const requestedTables =
    Array.isArray(options.selectedTables) && options.selectedTables.length
      ? BACKUP_TABLES.filter((t) => options.selectedTables.includes(t))
      : BACKUP_TABLES;
  const tablesToRestore = requestedTables.filter((table) => Array.isArray(backup.tables[table]));
  if (!tablesToRestore.length) {
    throw new Error("No sections were selected to restore.");
  }
  const actingUser = options.actingUser || null;
  // keepCurrentGoogleDriveAuth (company-side restore): the institution's
  // CURRENT Google Drive connections stay exactly as they are, whatever the
  // backup holds — the backup's own (older, possibly expired/other-account)
  // auth rows are dropped and today's rows are put back after the settings
  // table is replaced. Implies stripGoogleDriveAuth.
  const keepCurrentGoogleDriveAuth = Boolean(options.keepCurrentGoogleDriveAuth);
  const stripGoogleDriveAuth = Boolean(options.stripGoogleDriveAuth) || keepCurrentGoogleDriveAuth;

  return await db.withTransaction(async (tx) => {
    const beforeCounts = await getCounts(tx, tablesToRestore);

    let keptDriveAuthRows = [];
    if (keepCurrentGoogleDriveAuth && tablesToRestore.includes("settings")) {
      keptDriveAuthRows = await tx.all("SELECT * FROM settings WHERE key = ANY($1::text[])", [GOOGLE_DRIVE_AUTH_KEYS]);
    }

    // If the "users" table is about to be wiped and replaced, capture the
    // acting Super Admin's own current row *before* the TRUNCATE below.
    // Without this, restoring a backup taken before this account existed
    // (e.g. right after setting up a brand-new install) would truncate
    // their login out of existence along with everything else, locking
    // the very person doing the restore out of the software they just
    // recovered.
    let actingUserRow = null;
    if (actingUser?.id && tablesToRestore.includes("users")) {
      actingUserRow = await tx.get('SELECT * FROM users WHERE id = $1', [actingUser.id]);
    }

    // Unticked tables that the TRUNCATE below would also empty.
    const keep = await readRowsToKeep(tx, tablesToRestore, BACKUP_TABLES);

    for (const table of [...tablesToRestore].reverse()) {
      await tx.query(`TRUNCATE TABLE ${table} RESTART IDENTITY CASCADE`);
    }

    const inserted = {};
    let selfAccountRestored = false;
    let googleDriveAuthStripped = false;
    for (const table of tablesToRestore) {
      let rows = backup.tables[table] || [];
      if (table === "settings" && stripGoogleDriveAuth) {
        const hadAuthRow = rows.some((r) => GOOGLE_DRIVE_AUTH_KEYS.includes(r?.key));
        if (hadAuthRow) {
          rows = rows.filter((r) => !GOOGLE_DRIVE_AUTH_KEYS.includes(r?.key));
          googleDriveAuthStripped = true;
        }
      }
      const allowedColumns = await getTableColumns(tx, table);
      inserted[table] = await insertRowsBatched(tx, table, rows, allowedColumns);
      if (table === "settings" && keptDriveAuthRows.length) {
        inserted[table] += await insertRowsBatched(tx, table, keptDriveAuthRows, allowedColumns);
        googleDriveAuthStripped = false; // nothing was lost: today's connections are back
      }
      await resetIdentitySequence(tx, table, allowedColumns);

      // Add the acting user's account back in if the backup didn't already
      // bring back one under the same email — if it did, that's the
      // backup's own version of them and takes priority (they'll need to
      // use whatever password was current as of that backup).
      if (table === "users" && actingUserRow) {
        const emailLower = String(actingUserRow.email || "").toLowerCase();
        const alreadyPresent = emailLower && rows.some((r) => String(r?.email || "").toLowerCase() === emailLower);
        if (emailLower && !alreadyPresent) {
          const cleaned = toRestoreRow(actingUserRow, allowedColumns);
          delete cleaned.id; // let RESTART IDENTITY assign a fresh id
          const cols = Object.keys(cleaned);
          if (cols.length) {
            const values = cols.map((col) => cleaned[col]);
            const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
            const quotedCols = cols.map((c) => `"${c}"`).join(", ");
            await tx.run(`INSERT INTO ${table} (${quotedCols}) VALUES (${placeholders})`, values);
            inserted[table] += 1;
            selfAccountRestored = true;
          }
        }
      }
    }

    const keepWarnings = [];
    for (const { table, rows } of keep.tables) {
      const allowedColumns = await getTableColumns(tx, table);
      const fitted = await fitRows(tx, table, rows, keep.foreignKeys);
      await insertRowsBatched(tx, table, fitted.rows, allowedColumns);
      await resetIdentitySequence(tx, table, allowedColumns);
      if (fitted.dropped) keepWarnings.push(`${table}: ${fitted.dropped} row(s) removed because the record they belong to is not in this backup.`);
      if (fitted.cleared) keepWarnings.push(`${table}: ${fitted.cleared} link(s) cleared because the linked record is not in this backup.`);
    }

    const afterCounts = await getCounts(tx, tablesToRestore);
    const finalWarnings = [...warnings, ...keepWarnings];
    if (googleDriveAuthStripped) {
      finalWarnings.push("Google Drive connection was not restored — reconnect it from the Google Drive section if needed.");
    }
    const report = {
      version,
      format: backup.format || BACKUP_FORMAT,
      exportedAt: backup.exportedAt || null,
      warnings: finalWarnings,
      beforeCounts,
      afterCounts,
      restoredRows: inserted,
      tables: tablesToRestore,
      selfAccountRestored,
      googleDriveAuthStripped,
      googleDriveAuthKept: keptDriveAuthRows.length > 0,
    };
    return report;
  });
}

async function getRestoreReport(buffer) {
  const data = decodeBackupToJson(buffer);
  const { data: backup, version, warnings, unsupported } = normalizeBackupDocument(data);
  const backupCounts = {};
  const currentCounts = {};
  for (const table of BACKUP_TABLES) {
    backupCounts[table] = Array.isArray(backup.tables[table]) ? backup.tables[table].length : 0;
    const row = await db.get(`SELECT COUNT(*)::int AS c FROM ${table}`);
    currentCounts[table] = row?.c || 0;
  }
  return { exportedAt: backup.exportedAt || null, version, format: backup.format || BACKUP_FORMAT, warnings, unsupportedTables: unsupported, backupCounts, currentCounts };
}

async function performRestore(buffer, user = null, selectedTables = null, stripGoogleDriveAuth = false, extraOptions = {}) {
  return await withRestoreLock(async () => {
    const beforeBackup = await createBackup();
    try {
      const report = await restoreJsonBackup(decodeBackupToJson(buffer), { selectedTables, actingUser: user, stripGoogleDriveAuth, keepCurrentGoogleDriveAuth: Boolean(extraOptions.keepCurrentGoogleDriveAuth) });
      await recordBackupEvent({ event: 'restore', status: 'success', user, backupVersion: report.version, backupFormat: report.format, report: { ...report, safetyBackup: beforeBackup.filename } });
      await recordAudit({
        action: "backup.restored",
        actor: user,
        entityType: "backup",
        entityId: 0,
        label: `Restored backup (v${report.version}, safety copy: ${beforeBackup.filename}, sections: ${report.tables.join(", ")})${report.selfAccountRestored ? " — restorer's own account kept" : ""}${report.googleDriveAuthStripped ? " — Google Drive connection not carried over" : ""}`,
        details: { restoredRows: report.restoredRows, warnings: report.warnings, selfAccountRestored: report.selfAccountRestored, googleDriveAuthStripped: report.googleDriveAuthStripped },
      });
      return { beforeBackup, report };
    } catch (e) {
      await recordBackupEvent({ event: 'restore', status: 'failed', user, error: e.message || 'Restore failed', report: { safetyBackup: beforeBackup.filename } });
      await recordAudit({
        action: "backup.restore-failed",
        actor: user,
        entityType: "backup",
        entityId: 0,
        label: `Restore failed: ${e.message || "Restore failed"}`,
      });
      throw e;
    }
  });
}

router.get("/", async (req, res) => {
  // Was previously guarded only by the generic "settings" permission, which
  // Admin also holds — meaning an Admin could call this directly (bypassing
  // the UI, which only shows the backup section to Super Admin) and download
  // a full database dump including every user's password hash. /restore and
  // the /google/* routes below already required Super Admin explicitly; this
  // brings download/config/run in line with them.
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can download backups" });
  }
  try {
    const { localPath, filename } = await createBackup();
    // Download log: who, when, from which device. The server can only know a
    // download was *started* (it can't see whether the file is still on the
    // phone afterwards), so that is exactly what is recorded — see the
    // "ব্যাকআপ অবস্থা" card (GET /status) which shows the latest one.
    const device = describeDevice(req.get("user-agent"));
    await recordBackupEvent({
      event: "download",
      status: "started",
      user: req.user,
      backupVersion: BACKUP_VERSION,
      backupFormat: "json",
      report: {
        filename,
        device,
        ip: req.ip || "",
        userAgent: String(req.get("user-agent") || "").slice(0, 200),
      },
    });
    await recordAudit({
      action: "backup.downloaded",
      actor: req.user,
      entityType: "backup",
      entityId: 0,
      label: `Backup downloaded: ${filename} (${device})`,
    });
    res.download(localPath, filename);
  } catch (e) {
    await recordBackupEvent({
      event: "download",
      status: "failed",
      user: req.user,
      backupFormat: "json",
      error: e.message || "Backup failed",
      report: { device: describeDevice(req.get("user-agent")), ip: req.ip || "" },
    });
    res.status(500).json({ error: e.message || "Backup failed" });
  }
});

// "ব্যাকআপ অবস্থা" card: one call that answers "is my backup actually
// working?" — last successful backup (time/size/tables), Drive state, mirror
// state, last download, and an overall green/yellow/red level with reasons.
router.get("/status", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can view backup status" });
  }
  try {
    const config = await getConfig();
    let drive = null;
    let drive2 = null;
    try {
      const all = await googleDrive.getAllStatus();
      drive = all.primary;
      drive2 = all.secondary;
    } catch (e) {
      console.warn("backup status: could not load Google Drive status:", e.message);
    }
    const mirror = backupMirror.getMirrorStatus();
    let lastDownload = null;
    try {
      const row = await db.get(
        `SELECT "requestedByName", "createdAt", report
         FROM backup_restore_events
         WHERE event = 'download' AND status = 'started'
         ORDER BY id DESC
         LIMIT 1`
      );
      if (row) {
        lastDownload = {
          by: row.requestedByName || "",
          at: row.createdAt,
          device: row.report?.device || "",
        };
      }
    } catch (e) {
      console.warn("backup status: could not load last download:", e.message);
    }
    const health = evaluateBackupHealth({ config, drive, drive2, mirror });
    res.json({
      level: health.level,
      reasons: health.reasons,
      enabled: Boolean(config.enabled),
      intervalHours: config.intervalHours,
      lastBackupAt: config.lastRunAt || "",
      lastBackupSizeBytes: Number(config.lastBackupSizeBytes) || 0,
      lastBackupTableCount: Number(config.lastBackupTableCount) || 0,
      lastBackupRowCount: Number(config.lastBackupRowCount) || 0,
      lastDriveStatus: config.lastDriveStatus || "",
      lastDriveError: config.lastDriveError || "",
      lastDrive2Status: config.lastDrive2Status || "",
      lastDrive2Error: config.lastDrive2Error || "",
      keepDriveCopies: config.keepDriveCopies,
      keepMonthlyDriveCopies: config.keepMonthlyDriveCopies,
      drive2: drive2
        ? {
            configured: drive2.configured,
            connected: drive2.connected,
            accountEmail: drive2.accountEmail,
            lastUploadAt: drive2.lastUploadAt,
            lastUploadError: drive2.lastUploadError,
          }
        : null,
      drive: drive
        ? {
            configured: drive.configured,
            connected: drive.connected,
            accountEmail: drive.accountEmail,
            lastUploadAt: drive.lastUploadAt,
            lastUploadError: drive.lastUploadError,
          }
        : null,
      mirror: {
        configured: mirror.configured,
        failedOver: mirror.failedOver,
        consecutiveFailures: mirror.consecutiveFailures,
        lastFailureAt: mirror.lastFailureAt,
        lastFailureReason: mirror.lastFailureReason,
      },
      lastDownload,
      staleAfterHours: STALE_AFTER_MS / (60 * 60 * 1000),
    });
  } catch (e) {
    res.status(500).json({ error: e.message || "Failed to load backup status" });
  }
});

router.get("/config", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can view backup settings" });
  }
  res.json({ ...(await getConfig()), driveEncryptionEnabled: backupEncryption.isConfigured() });
});

router.put("/config", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can change backup settings" });
  }
  // The Settings form sends back the whole config it loaded earlier. Keep the
  // server-maintained status fields (lastRunAt, size, Drive result, stale-alert
  // bookkeeping...) from the stored copy so saving the form can't overwrite
  // them with stale values.
  const existing = await getConfig();
  const incoming = { ...(req.body || {}) };
  for (const key of SERVER_MANAGED_CONFIG_KEYS) incoming[key] = existing[key];
  res.json(await saveConfig(incoming));
});

router.post("/run", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can run a backup" });
  }
  try {
    const result = await createBackup();
    await recordAudit({
      action: "backup.created",
      actor: req.user,
      entityType: "backup",
      entityId: 0,
      label: `Manual backup created: ${result.filename}`,
    });
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message || "Backup failed" });
  }
});

// Shared by upload/Drive restore AND preview: decrypts a .enc backup if
// needed and returns the parsed JSON. Only JSON backups are supported now
// (see the note above createBackup for why the old SQL path was removed).
function decodeBackupToJson(buffer) {
  let plain = buffer;
  let text = plain.toString("utf8");

  // An encrypted backup (see lib/backupEncryption.js) is binary and won't
  // start with "{", whether it arrived via the "restore from Drive" button
  // or was manually re-uploaded as a .enc file someone downloaded from the
  // Drive folder. Try decrypting first so both paths behave the same way.
  if (!text.trimStart().startsWith("{") && backupEncryption.isConfigured()) {
    try {
      plain = backupEncryption.decryptBuffer(buffer);
      // Company copies (lib/companyBackup.js) are gzip-compressed before
      // encryption; Drive copies are not. Accept both.
      if (plain.length > 2 && plain[0] === 0x1f && plain[1] === 0x8b) plain = zlib.gunzipSync(plain);
      text = plain.toString("utf8");
    } catch {
      // Not an encrypted backup either — fall through to the JSON.parse
      // below, which will throw a clear "Unsupported backup format" error.
    }
  }

  if (!text.trimStart().startsWith("{")) {
    throw new Error("Unsupported backup format. Only JSON madrasah backups (.json or encrypted .enc) can be restored.");
  }
  return JSON.parse(text);
}

router.post("/preview", express.raw({ type: ["application/octet-stream", "application/json"], limit: "100mb" }), async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can preview a backup" });
  }
  if (!req.body?.length) return res.status(400).json({ error: "Backup file required" });
  try {
    res.json(await getRestoreReport(req.body));
  } catch (e) {
    res.status(400).json({ error: e.message || "Could not read backup file" });
  }
});

router.post("/dry-run", express.raw({ type: ["application/octet-stream", "application/json"], limit: "100mb" }), async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can preview a backup" });
  }
  if (!req.body?.length) return res.status(400).json({ error: "Backup file required" });
  try {
    res.json(await getRestoreReport(req.body));
  } catch (e) {
    res.status(400).json({ error: e.message || "Could not read backup file" });
  }
});

router.post("/restore", express.raw({ type: ["application/octet-stream", "application/json"], limit: "100mb" }), async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can restore backup" });
  }
  if (!req.body?.length) return res.status(400).json({ error: "Backup file required" });

  try {
    // Manual upload — always strip any Google Drive connection the backup
    // file carries (see the big comment on restoreJsonBackup). Whoever is
    // running this is potentially setting up a brand-new install from an
    // old file and must never end up silently linked to another
    // institution's Drive account just because it happened to be connected
    // when that backup was taken.
    const { beforeBackup, report } = await performRestore(req.body, req.user, parseSelectedTables(req), true);
    res.json({
      ok: true,
      message: "Backup restored successfully.",
      safetyBackup: beforeBackup.filename,
      report,
    });
  } catch (e) {
    if (e instanceof RestoreLockError) {
      return res.status(409).json({ error: e.message });
    }
    res.status(500).json({ error: e.message || "Restore failed" });
  }
});

// Which Google account a /google/* call is about: "primary" (default, so old
// clients keep working) or "secondary". Anything else falls back to primary.
function slotFrom(req) {
  return googleDrive.normalizeSlot(req.query?.slot);
}

// Both accounts at once: { primary, secondary }.
router.get("/google/accounts", async (_req, res) => {
  try {
    res.json(await googleDrive.getAllStatus());
  } catch (e) {
    res.status(500).json({ error: e.message || "Failed to load Google Drive status" });
  }
});

router.get("/google/status", async (req, res) => {
  try {
    res.json(await googleDrive.getStatus(slotFrom(req)));
  } catch (e) {
    res.status(500).json({ error: e.message || "Failed to load Google Drive status" });
  }
});

router.get("/google/auth-url", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can connect Google Drive" });
  }
  try {
    if (!googleDrive.isConfigured()) {
      return res.status(400).json({
        error: "Google Drive integration is not configured on the server (missing GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET/GOOGLE_DRIVE_REDIRECT_URI).",
      });
    }
    // This app is multi-tenant (one subdomain per institution/training
    // site), so remember which one this request came from — the OAuth
    // callback below has no tenant context of its own and otherwise has no
    // way to know where to send the popup back to, or which tenant's schema
    // to save the connection into. Only trust the origin if it's actually
    // one of our allowed origins (same check CORS uses), so this can never
    // be turned into an open redirect. req.tenant is set by tenantResolve
    // from this request's own Host (this route IS reached tenant-aware,
    // unlike the callback below — see middleware/tenantResolve.js).
    const rawOrigin = req.get("origin") || (req.get("referer") ? safeOriginFromUrl(req.get("referer")) : "");
    const returnOrigin = isAllowedReturnOrigin(rawOrigin) ? rawOrigin : "";
    res.json({ url: googleDrive.getAuthUrl(req.user.id, returnOrigin, req.tenant?.code || "", slotFrom(req)) });
  } catch (e) {
    res.status(500).json({ error: e.message || "Failed to start Google Drive connection" });
  }
});

// Google redirects the browser here after the user approves/denies access.
// This is a top-level navigation (not a fetch), so it CANNOT rely on the
// "token" cookie the way every other route in this file does: that cookie
// is issued (and therefore only ever stored by the browser) for whichever
// tenant subdomain the admin actually logged into (e.g.
// dhaka-madrasah.example.com), because it's a host-only cookie with no
// `domain` attribute. GOOGLE_DRIVE_REDIRECT_URI, by contrast, always points
// at one fixed host registered once in Google Cloud Console (typically a
// dedicated api.example.com — see .env.example) — a DIFFERENT host than the
// tenant subdomain, for every single tenant. The browser therefore never
// attaches that cookie to this request, so req.user is never trustworthy
// here (this used to be read as req.user, which meant this route silently
// failed for every multi-tenant deployment). tenantResolve.js's
// isSkippedPath() also lets this request through without trying (and
// failing) to match this fixed Host to an institution.
//
// Instead, identity is re-derived from the signed `state` param itself:
// /google/auth-url below only ever mints it for a request that already
// passed cookie auth as Super Admin, so its `uid`/`institutionCode` claims
// are trustworthy. The institution code opens the correct tenant's database
// context by hand via withTenantByCode, and the uid is then looked up
// against *that* tenant's users table (not just decoded from the token) so
// a stale/deleted/demoted account can't complete the connection.
// Pulled out as a standalone named function (not just an inline router
// callback) so index.js can mount it directly on the Express app at
// /api/backup/google/callback BEFORE the global `app.use("/api", ...,
// requireAuth, ..., rbacMiddleware)` chain. That global chain used to run
// first for every /api/* path — including this one — and since Google's
// redirect never carries the tenant cookie (see the big comment above),
// requireAuth rejected the request with 401 "Login required" before this
// handler ever ran, no matter how carefully IT avoided depending on
// req.user. Mounting it earlier in index.js fixes that; it's still also
// wired up on the router below so a direct `/api/backup/google/callback`
// hit through the normal router (e.g. in tests) keeps working the same way.
async function googleCallbackHandler(req, res) {
  const { code, state, error } = req.query;

  // Prefer the tenant origin that was signed into `state` when the connect
  // flow started (see /google/auth-url above); fall back to the single
  // global CLIENT_ORIGIN for old links or single-tenant deployments. This
  // has to be resolved before the try/catch below so error redirects (e.g.
  // "access denied") also land back on the right tenant site instead of a
  // hardcoded one.
  const statePayload = typeof state === "string" ? googleDrive.decodeState(state) : null;
  const clientOrigin =
    statePayload?.origin && isAllowedReturnOrigin(statePayload.origin) ? statePayload.origin : defaultClientOrigin();
  const institutionCode = statePayload?.institutionCode || "";

  const finishConnection = async () => {
    if (error) throw new Error(String(error));
    if (!code || !state) throw new Error("Missing Google authorization code");
    if (!statePayload || statePayload.purpose !== "google-drive-oauth" || !statePayload.uid) {
      throw new Error("Google Drive connection link expired. Please try connecting again.");
    }
    // Re-verify the connecting user against THIS tenant's own users table
    // (rather than trusting req.user, which is unavailable here — see the
    // comment above the route) so a token minted for institution A can
    // never be replayed to connect institution B's Drive, and so a user
    // who was demoted/removed after clicking "Connect" can't slip through.
    const user = await db.get("SELECT id, role FROM users WHERE id = $1", [statePayload.uid]);
    if (!user || user.role !== "Super Admin") {
      throw new Error("Only Super Admin can connect Google Drive");
    }
    await googleDrive.handleCallback(String(code), String(state), user.id);
  };

  try {
    if (institutionCode && process.env.MULTI_TENANT_MODE === "true") {
      await tenantResolve.withTenantByCode(institutionCode, finishConnection);
    } else {
      await finishConnection();
    }
    res.redirect(`${clientOrigin}/settings?googleDrive=connected`);
  } catch (e) {
    res.redirect(`${clientOrigin}/settings?googleDrive=error&message=${encodeURIComponent(e.message || "Google Drive connection failed")}`);
  }
}

router.get("/google/callback", googleCallbackHandler);

router.get("/google/files", async (req, res) => {
  try {
    res.json(await googleDrive.listBackupFiles(slotFrom(req)));
  } catch (e) {
    res.status(500).json({ error: e.message || "Failed to load Google Drive backups" });
  }
});

router.get("/google/preview/:fileId", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can preview a backup" });
  }
  try {
    const buffer = await googleDrive.downloadBackupFile(req.params.fileId, slotFrom(req));
    res.json(await getRestoreReport(buffer));
  } catch (e) {
    res.status(400).json({ error: e.message || "Could not read backup file" });
  }
});

router.post("/google/restore/:fileId", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can restore backup" });
  }
  try {
    const buffer = await googleDrive.downloadBackupFile(req.params.fileId, slotFrom(req));
    // stripGoogleDriveAuth intentionally left at its default (false) here:
    // the admin picked this file from an already-connected Google Drive
    // account in the Drive section, so keeping that connection is the
    // expected outcome — unlike the manual-upload /restore route above,
    // nothing is being silently inherited here.
    const { beforeBackup, report } = await performRestore(buffer, req.user, parseSelectedTables(req));
    res.json({
      ok: true,
      message: "Backup restored successfully.",
      safetyBackup: beforeBackup.filename,
      report,
    });
  } catch (e) {
    if (e instanceof RestoreLockError) {
      return res.status(409).json({ error: e.message });
    }
    res.status(500).json({ error: e.message || "Restore failed" });
  }
});

router.post("/google/dry-run/:fileId", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can preview a backup" });
  }
  try {
    const buffer = await googleDrive.downloadBackupFile(req.params.fileId, slotFrom(req));
    res.json(await getRestoreReport(buffer));
  } catch (e) {
    res.status(400).json({ error: e.message || "Could not read backup file" });
  }
});

router.post("/google/disconnect", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can disconnect Google Drive" });
  }
  try {
    const slot = slotFrom(req);
    await googleDrive.disconnect(slot);
    res.json(await googleDrive.getStatus(slot));
  } catch (e) {
    res.status(500).json({ error: e.message || "Failed to disconnect Google Drive" });
  }
});

router.get("/restores", async (req, res) => {
  if (req.user?.role !== "Super Admin") {
    return res.status(403).json({ error: "Only Super Admin can view restore logs" });
  }
  try {
    const rows = await db.all(
      `SELECT id, event, status, "requestedByName" AS "requestedByName", "backupVersion" AS "backupVersion", "backupFormat" AS "backupFormat", report, error, "createdAt"
       FROM backup_restore_events
       ORDER BY id DESC
       LIMIT 20`
    );
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message || "Failed to load restore logs" });
  }
});

// Runs one due-check-and-backup cycle for whichever tenant the current DB
// connection is already pointed at (single-tenant deployments) or for the
// institution `withTenantByCode` has already switched into (multi-tenant —
// see runCronBackupForAllTenants below). Shared by both the setInterval
// fallback and the /cron-run endpoint so "is it due" and "alert on failure"
// logic lives in exactly one place.
// "২ দিনের বেশি ব্যাকআপ না হলে সুপার অ্যাডমিনের ফোনে পুশ" — runs at the top of
// every due-check, BEFORE the `enabled` early-return, because "automatic
// backup switched off" is one of the ways a backup silently stops. Uses the
// last completed backup (automatic or manual) as the reference; for an
// institution that has never backed up, the clock starts the first time this
// check sees it (monitoringSince), so a brand-new institution isn't alerted
// instantly. Repeats at most once a day until a backup completes. Returns the
// (possibly updated) config so the caller never writes back a stale copy.
async function checkBackupStaleness(config) {
  const nowMs = Date.now();
  let referenceMs = config.lastRunAt ? Date.parse(config.lastRunAt) : NaN;
  if (!Number.isFinite(referenceMs)) {
    if (!config.monitoringSince) {
      return await saveConfig({ ...config, monitoringSince: new Date(nowMs).toISOString() });
    }
    referenceMs = Date.parse(config.monitoringSince);
  }
  if (!Number.isFinite(referenceMs) || nowMs - referenceMs < STALE_AFTER_MS) return config;

  const lastAlertMs = config.lastStaleAlertAt ? Date.parse(config.lastStaleAlertAt) : NaN;
  if (Number.isFinite(lastAlertMs) && nowMs - lastAlertMs < STALE_ALERT_REPEAT_MS) return config;

  const days = Math.floor((nowMs - referenceMs) / (24 * 60 * 60 * 1000));
  const hint = config.enabled
    ? "স্বয়ংক্রিয় ব্যাকআপ চালু আছে, কিন্তু রান হচ্ছে না — Cloud Scheduler / cron ঠিক আছে কি না দেখুন।"
    : "স্বয়ংক্রিয় ব্যাকআপ বন্ধ আছে — সেটিংস থেকে চালু করুন বা এখনই ব্যাকআপ নিন।";
  await alertBackupStale(`গত ${days} দিনের বেশি সময় ধরে কোনো ব্যাকআপ হয়নি। ${hint}`);
  return await saveConfig({ ...config, lastStaleAlertAt: new Date(nowMs).toISOString() });
}

async function runDueBackupCheck() {
  let config = await getConfig();
  try {
    config = await checkBackupStaleness(config);
  } catch (e) {
    // Monitoring must never be able to stop the real backup below.
    console.error("checkBackupStaleness failed:", e.message);
  }
  if (!config.enabled) return { ran: false, reason: "disabled" };
  const last = config.lastRunAt ? new Date(config.lastRunAt).getTime() : 0;
  // 30 min tolerance: a daily cron fires a little earlier than yesterday's
  // run finished (lastRunAt is stamped at the END of a run), and without this
  // every second daily trigger would be skipped as "not due".
  const dueMs = (Number(config.intervalHours) || 24) * 60 * 60 * 1000 - 30 * 60 * 1000;
  if (Date.now() - last < dueMs) return { ran: false, reason: "not_due" };
  const result = await createBackup(config);
  // A Drive-upload failure inside createBackup() already fired
  // alertBackupFailure for this exact run — sending a "success" push right
  // after would be confusing (and wrong: the off-site copy didn't land).
  if (!result.driveUploadError) {
    const uploadedCount = Object.values(result.driveSlots || {}).filter((r) => r.status === "uploaded").length;
    const message = uploadedCount > 0
      ? `${result.filename} — সফলভাবে সেভ হয়েছে এবং ${uploadedCount}টি Google অ্যাকাউন্টে আপলোড হয়েছে।`
      : result.driveUploadSkipped
        ? `${result.filename} — গতকাল থেকে ডেটাতে কোনো নতুন পরিবর্তন নেই, তাই Google Drive-এ নতুন কপি আপলোড করা হয়নি (লোকাল কপি নেওয়া হয়েছে)।`
        : `${result.filename} — লোকাল কপি সেভ হয়েছে (Google Drive সংযুক্ত নেই)।`;
    await alertBackupSuccess(message);
  }
  return { ran: true };
}

// Best-effort fallback for whenever the process happens to already be
// warm/running continuously (a VPS, PM2, or a Cloud Run instance that's
// staying alive due to steady traffic). On Cloud Run specifically, an idle
// instance scales to zero and this interval simply stops firing — which is
// exactly why /cron-run below exists as the *reliable* trigger. Left in
// place as a harmless second layer, not a replacement for it.
setInterval(
  sparingly(() => {
    runDueBackupCheck().catch(async (e) => {
      console.error("Auto backup failed:", e.message);
      await alertBackupFailure(`ব্যাকআপ প্রসেস চালানো যায়নি: ${e.message}`);
    });
  }),
  15 * 60 * 1000
);

// ---------------------------------------------------------------------------
// /cron-run — the reliable trigger, meant to be called by an external
// scheduler (Google Cloud Scheduler's free tier — 3 jobs/month per billing
// account at no cost — instead of paying for an always-on `--min-instances`
// Cloud Run instance). Cloud Scheduler wakes the Cloud Run service up with
// one HTTP request on whatever cron schedule you set (e.g. daily at 2am);
// the service handles that single request and is then free to scale back
// to zero again, so this costs nothing beyond what Cloud Scheduler's free
// tier already covers.
//
// Mounted directly on the app in index.js, BEFORE the global
// requireAuth/rbac chain (same reason as googleCallbackHandler above) —
// Cloud Scheduler can't carry a browser session cookie. Authenticated
// instead with a shared secret (BACKUP_CRON_SECRET) that only Cloud
// Scheduler and this server know, checked with a constant-time comparison
// so response-time can't leak how many characters matched.
// ---------------------------------------------------------------------------

function verifyCronSecret(req) {
  const expected = process.env.BACKUP_CRON_SECRET || "";
  if (!expected) return false; // unset = the endpoint refuses every request, not just unauthenticated ones
  const provided = String(req.get("x-cron-secret") || "");
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function runCronBackupForAllTenants() {
  if (process.env.MULTI_TENANT_MODE !== "true") {
    return [{ institutionCode: null, ...(await runDueBackupCheck()) }];
  }
  const institutions = await registryDb.listInstitutions({ status: "active" });
  const results = [];
  for (const inst of institutions) {
    try {
      const result = await tenantResolve.withTenantByCode(inst.code, () => runDueBackupCheck());
      results.push({ institutionCode: inst.code, ...result });
    } catch (e) {
      results.push({ institutionCode: inst.code, ran: false, error: e.message });
      // Best-effort per tenant: one institution's DB hiccup must never stop
      // the rest of the tenants in this run from getting checked too.
      await tenantResolve
        .withTenantByCode(inst.code, () => alertBackupFailure(`ব্যাকআপ প্রসেস চালানো যায়নি: ${e.message}`))
        .catch(() => {});
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Company-side copies (lib/companyBackup.js). Independent of every
// institution setting: runs for trial/active/suspended institutions whether or
// not they enabled auto-backup or connected Drive, and — unlike the
// institution-side step above — also for suspended / expired ones
// (allowInactive), so an institution that stopped paying keeps a safe copy.
// Cancelled institutions get no NEW copies (existing ones stay in storage).
// Multi-tenant only: a single-tenant deployment has no registry to record
// per-institution state in.
// ---------------------------------------------------------------------------

// The institution's OWN backup situation, snapshotted into the company state
// so the platform list can show it without opening every tenant.
async function collectTenantBackupFacts() {
  const config = await getConfig();
  const drives = await googleDrive.getAllStatus();
  const slim = (d) => ({ connected: Boolean(d?.connected), accountEmail: d?.accountEmail || "", lastUploadError: d?.lastUploadError || "" });
  return {
    autoEnabled: Boolean(config.enabled),
    lastBackupAt: config.lastRunAt || "",
    drive: slim(drives.primary),
    drive2: slim(drives.secondary),
    checkedAt: new Date().toISOString(),
  };
}

async function runCompanyCopyForInstitution(institution, { force = false } = {}) {
  return tenantResolve.withTenantByCode(
    institution.code,
    () =>
      companyBackup.runForCurrentTenant({
        institution,
        exportSnapshot: exportJsonBackup,
        collectFacts: collectTenantBackupFacts,
        force,
      }),
    { allowInactive: true }
  );
}

// ---------------------------------------------------------------------------
// Company-side RESTORE (ধাপ ৩-২). Brings an institution's data back from one
// of the company's own copies, driven by a platform admin (routes/platform.js
// — super_admin only). Everything runs inside the institution's own tenant
// context, using the SAME restore engine institutions use for themselves
// (performRestore → one transaction, TRUNCATE + INSERT per selected section,
// own safety copy, audit rows), plus company-side guard rails:
//   1. a fresh company copy of the CURRENT data is taken first and must
//      succeed — no safety copy, no restore;
//   2. only sections the admin ticked are touched;
//   3. the institution's current Google Drive connections are kept;
//   4. the acting user is a synthetic "platform" user (never a tenant user id).
// ---------------------------------------------------------------------------

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// What restoring this copy would change: per-section row counts of the copy vs
// the live database. Nothing is modified.
async function previewCompanyCopy(institution, fileName) {
  if (!companyBackup.isValidCopyName(fileName)) throw httpError(400, "অবৈধ কপির নাম");
  let buffer;
  try {
    buffer = await companyBackup.getCopy(institution.code, fileName);
  } catch (e) {
    throw httpError(404, `কপিটি পড়া যায়নি: ${e.message}`);
  }
  try {
    return await tenantResolve.withTenantByCode(institution.code, () => getRestoreReport(buffer), { allowInactive: true });
  } catch (e) {
    if (e.status) throw e;
    throw httpError(400, e.message || "কপিটি পড়া যায়নি");
  }
}

async function restoreFromCompanyCopy(institution, { fileName, tables, admin }) {
  if (!companyBackup.isConfigured()) throw httpError(400, "কোম্পানির ব্যাকআপ স্টোরেজ সেটআপ করা নেই।");
  if (!companyBackup.isValidCopyName(fileName)) throw httpError(400, "অবৈধ কপির নাম");
  const selected = Array.isArray(tables) ? BACKUP_TABLES.filter((t) => tables.includes(t)) : [];
  if (!selected.length) throw httpError(400, "অন্তত একটা সেকশন বাছাই করুন।");

  // Read + validate the copy BEFORE touching anything.
  let buffer;
  try {
    buffer = await companyBackup.getCopy(institution.code, fileName);
    normalizeBackupDocument(decodeBackupToJson(buffer));
  } catch (e) {
    throw httpError(400, `কপিটি ব্যবহার করা যাচ্ছে না: ${e.message}`);
  }

  const platformUser = {
    id: null, // never a tenant user id (a platform admin id could collide with one)
    name: `প্ল্যাটফর্ম: ${admin.email}`,
    role: "Platform Admin",
    email: admin.email,
  };

  const outcome = await tenantResolve.withTenantByCode(
    institution.code,
    async () => {
      // 1) Safety copy of the CURRENT data in company storage — mandatory.
      const safety = await companyBackup.runForCurrentTenant({
        institution,
        exportSnapshot: exportJsonBackup,
        collectFacts: collectTenantBackupFacts,
        force: true,
      });
      if (safety.status !== "uploaded") {
        throw httpError(502, `রিস্টোর শুরু হয়নি: বর্তমান ডাটার নিরাপত্তা-কপি নেওয়া যায়নি (${safety.error || safety.status})।`);
      }
      // 2) The restore itself (also takes the institution's own local safety backup).
      const { beforeBackup, report } = await performRestore(buffer, platformUser, selected, true, { keepCurrentGoogleDriveAuth: true });
      return { safetyCopy: safety.key, localSafetyBackup: beforeBackup.filename, report };
    },
    { allowInactive: true }
  );

  await companyBackup.markRestored(institution, {
    file: fileName,
    tables: outcome.report.tables,
    safetyKey: outcome.safetyCopy,
    byEmail: admin.email,
  });
  return outcome;
}

async function runCompanyCopiesForAllTenants() {
  const setup = companyBackup.describeSetup();
  if (process.env.MULTI_TENANT_MODE !== "true" || !setup.configured) {
    return { configured: setup.configured, missing: setup.missing, results: [] };
  }
  const institutions = (await registryDb.listInstitutions()).filter((i) => i.status !== "cancelled");
  const results = [];
  for (const inst of institutions) {
    try {
      const r = await runCompanyCopyForInstitution(inst);
      results.push({ institutionCode: inst.code, ...r });
    } catch (e) {
      // e.g. the tenant schema could not be opened — record it so the list
      // shows red instead of the problem staying invisible.
      console.warn(`company copy failed for ${inst.code}:`, e.message);
      results.push({ institutionCode: inst.code, status: "failed", error: e.message });
      await companyBackup.recordFailure(inst, e.message);
    }
  }

  // One digest e-mail for everything in red (repeats at most once a day per institution).
  try {
    const alertable = await companyBackup.collectAlertable();
    if (alertable.length && (await notifyCompanyBackupProblems(alertable))) {
      await companyBackup.markAlerted(alertable);
    }
  } catch (e) {
    console.warn("company backup alert digest failed:", e.message);
  }
  return { configured: true, missing: [], results };
}

// What the restore test checks a copy against: the SAME constants the real
// restore engine above uses, so the test cannot drift from it.
const RESTORE_TEST_SPEC = { format: BACKUP_FORMAT, requiredTables: RESTORE_REQUIRED_TABLES, tables: BACKUP_TABLES };

async function cronRunHandler(req, res) {
  if (!verifyCronSecret(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const results = await runCronBackupForAllTenants();
    // Company-side copies run in their own step so a problem there can never
    // affect (or be hidden by) the institutions' own backups above.
    let companyCopies = { configured: companyBackup.isConfigured(), results: [] };
    try {
      companyCopies = await runCompanyCopiesForAllTenants();
    } catch (e) {
      console.error("company backup copies failed:", e.message);
      companyCopies = { ...companyCopies, error: e.message };
    }
    // ধাপ ৪-গ: monthly automatic restore test of the newest company copy (a few
    // institutions per night; never touches live data). Own step + try/catch so
    // a problem here can't hide or break the backups above.
    let restoreTests = { configured: false, results: [] };
    try {
      restoreTests = await restoreTest.runMonthlyForAllTenants(RESTORE_TEST_SPEC);
    } catch (e) {
      console.error("restore test run failed:", e.message);
      restoreTests = { ...restoreTests, error: e.message };
    }
    res.json({ ok: true, results, companyCopies, restoreTests });
  } catch (e) {
    res.status(500).json({ error: e.message || "Cron backup run failed" });
  }
}

router.post("/cron-run", cronRunHandler);
router.cronRunHandler = cronRunHandler;

// Test-only hook: exposes the core backup/restore functions so
// scripts/backup-restore.test.js can exercise them directly against a
// throwaway test database, without going through HTTP/auth. Nothing here
// changes the routes above or is reachable from the network — it's just a
// property on the exported router object. See that script for the actual
// test scenarios (round-trip restore, corrupt/wrong-key rejection,
// concurrent-restore locking).
// Used by routes/platform.js (platform admin "ব্যাকআপ স্বাস্থ্য" page).
router.company = {
  runForInstitution: runCompanyCopyForInstitution,
  previewCopy: previewCompanyCopy,
  restoreFromCopy: restoreFromCompanyCopy,
  testRestore: (institution) => restoreTest.testInstitution(institution, RESTORE_TEST_SPEC),
  BACKUP_TABLES,
  RestoreLockError,
};

router.__test__ = {
  createBackup,
  restoreJsonBackup,
  checkBackupStaleness,
  decodeBackupToJson,
  getRestoreReport,
  performRestore,
  normalizeBackupDocument,
  BACKUP_TABLES,
  RESTORE_REQUIRED_TABLES,
  GOOGLE_DRIVE_AUTH_KEY: GOOGLE_DRIVE_AUTH_KEYS[0], // primary row (kept for older tests)
  GOOGLE_DRIVE_AUTH_KEYS,
};

// Exposed separately (not just reachable through the router below) so
// index.js can mount it directly on the app, ahead of the global
// requireAuth/rbac chain — see the big comment above googleCallbackHandler
// for why that's required.
router.googleCallbackHandler = googleCallbackHandler;

module.exports = router;
