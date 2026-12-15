// ============================================================================
// lib/backupStatus.js — pure helpers behind the "ব্যাকআপ অবস্থা" card
// ============================================================================
// No database or network access in here on purpose: routes/backup.js gathers
// the raw facts (config row, Drive status, mirror counters, last download
// event) and hands them to evaluateBackupHealth(), so the green/yellow/red
// rules live in exactly one small, easily-testable place.
// ============================================================================

const HOUR_MS = 60 * 60 * 1000;

// "২ দিনের বেশি ব্যাকআপ না হলে" — the threshold at which a Super Admin gets
// a push notification (routes/backup.js checkBackupStaleness) and the card
// turns red.
const STALE_AFTER_MS = 48 * HOUR_MS;
// While a backup stays overdue, remind at most once per day — one push is
// easy to miss, one per cron tick would be spam.
const STALE_ALERT_REPEAT_MS = 24 * HOUR_MS;

// Fields the server itself maintains inside the `backupConfig` settings row.
// The Settings page PUTs the whole config object back when saving, so these
// must be preserved from the stored copy (never taken from the request body),
// otherwise saving the form would overwrite fresh values with stale ones.
const SERVER_MANAGED_CONFIG_KEYS = [
  "lastRunAt",
  "lastBackupHash",
  "lastBackupHash2",
  "lastBackupSizeBytes",
  "lastBackupTableCount",
  "lastBackupRowCount",
  "lastDriveStatus",
  "lastDriveError",
  "lastDrive2Status",
  "lastDrive2Error",
  "monitoringSince",
  "lastStaleAlertAt",
];

// Short, human label for the download log ("Android · Chrome"). Intentionally
// coarse — enough for "was that my phone or an unknown laptop?", not a
// fingerprint.
function describeDevice(userAgent) {
  const ua = String(userAgent || "");
  if (!ua) return "অজানা ডিভাইস";
  let os = "অন্যান্য";
  if (/Android/i.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/i.test(ua)) os = "iPhone/iPad";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "Mac";
  else if (/Linux/i.test(ua)) os = "Linux";
  let browser = "ব্রাউজার";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\//i.test(ua) || /CriOS\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";
  return `${os} · ${browser}`;
}

const LEVEL_RANK = { green: 0, yellow: 1, red: 2 };

// config: the stored backupConfig. drive: googleDrive.getStatus() result (or
// null if it couldn't be loaded). mirror: backupMirror.getMirrorStatus().
// Returns { level, reasons: [{ level, code, message }] } — `reasons` lists
// every problem found (worst first), so the card can say *why* it is not green.
function evaluateBackupHealth({ config, drive, drive2, mirror, now = Date.now() }) {
  const reasons = [];
  const add = (level, code, message) => reasons.push({ level, code, message });

  const lastRunMs = config?.lastRunAt ? Date.parse(config.lastRunAt) : NaN;
  const hasRun = Number.isFinite(lastRunMs);
  const intervalMs = (Number(config?.intervalHours) || 24) * HOUR_MS;

  if (!hasRun) {
    add("red", "never_ran", "এখনো কোনো সফল ব্যাকআপ নেওয়া হয়নি।");
  } else {
    const age = now - lastRunMs;
    if (age > STALE_AFTER_MS) {
      add("red", "stale", `শেষ ব্যাকআপ ${Math.floor(age / (24 * HOUR_MS))} দিনের বেশি আগে — ব্যাকআপ চলছে না।`);
    } else if (age > Math.max(26 * HOUR_MS, intervalMs * 1.5)) {
      add("yellow", "overdue", "ব্যাকআপ নির্ধারিত সময়ের চেয়ে দেরি হচ্ছে।");
    }
  }

  if (!config?.enabled) {
    add("yellow", "auto_disabled", "স্বয়ংক্রিয় ব্যাকআপ বন্ধ আছে।");
  }

  if (drive) {
    if (!drive.configured) {
      add("yellow", "drive_not_configured", "সার্ভারে Google Drive সেটআপ করা নেই।");
    } else if (!drive.connected) {
      add("yellow", "drive_disconnected", "Google Drive সংযুক্ত নেই — অফ-সাইট কপি যাচ্ছে না।");
    } else if (config?.lastDriveStatus === "failed" || drive.lastUploadError) {
      add("red", "drive_upload_failed", "শেষ Google Drive আপলোড ব্যর্থ হয়েছে।");
    }
  }

  // Second Google account: only meaningful once the first is connected. Having
  // just one means a single account problem can silently end off-site backups.
  if (drive && drive.configured && drive.connected && drive2) {
    if (!drive2.connected) {
      add("yellow", "drive2_disconnected", "দ্বিতীয় Google অ্যাকাউন্ট সংযুক্ত নেই — অফ-সাইট কপি মাত্র একটা জায়গায় যাচ্ছে।");
    } else if (config?.lastDrive2Status === "failed" || drive2.lastUploadError) {
      add("red", "drive2_upload_failed", "দ্বিতীয় Google অ্যাকাউন্টে শেষ আপলোড ব্যর্থ হয়েছে।");
    }
  }

  if (mirror && mirror.configured) {
    if (mirror.failedOver) {
      add("red", "mirror_failed_over", "প্রাইমারি ডাটাবেজ ডাউন — সাইট এখন ব্যাকআপ ডাটাবেজে চলছে।");
    } else if (mirror.consecutiveFailures >= (mirror.alertAfter || 3)) {
      add("red", "mirror_failing", "ব্যাকআপ ডাটাবেজে মিরর হচ্ছে না — দুই ডাটাবেজ আলাদা হয়ে যাচ্ছে।");
    } else if (mirror.consecutiveFailures > 0) {
      add("yellow", "mirror_warning", "ব্যাকআপ ডাটাবেজে সাম্প্রতিক মিরর লেখা ব্যর্থ হয়েছে।");
    }
  }

  reasons.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level]);
  const level = reasons.length ? reasons[0].level : "green";
  return { level, reasons };
}

module.exports = {
  STALE_AFTER_MS,
  STALE_ALERT_REPEAT_MS,
  SERVER_MANAGED_CONFIG_KEYS,
  describeDevice,
  evaluateBackupHealth,
};
