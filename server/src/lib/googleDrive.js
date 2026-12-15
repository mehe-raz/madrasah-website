const fs = require("fs");
const { google } = require("googleapis");
const jwt = require("jsonwebtoken");
const db = require("../db");
const { JWT_SECRET } = require("../middleware/auth");
const { selectBackupsToKeep } = require("./backupRetention");

// Settings-table key used to persist the connection (refresh token, folder, etc).
// Follows the same pattern as backupConfig in routes/backup.js.
//
// Two independent connections ("slots") are supported so a single Google
// account problem (blocked, expired token, file deleted by mistake) can never
// leave the institution without an off-site copy: "primary" keeps the original
// key (so existing installs keep working untouched), "secondary" is new.
const SLOT_KEYS = { primary: "googleDriveAuth", secondary: "googleDriveAuth2" };
const SLOTS = Object.keys(SLOT_KEYS);
const CONFIG_KEY = SLOT_KEYS.primary; // legacy alias
const FOLDER_NAME = "Madrasah ERP Backups";
const STATE_PURPOSE = "google-drive-oauth";

// drive.file: app can only see/manage files & folders it creates itself.
// This is the least-privilege scope for this use case (no access to the
// user's other Drive content), which also keeps the app outside Google's
// "restricted scope" verification requirements.
const SCOPES = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/userinfo.email",
];

function normalizeSlot(slot) {
  return SLOT_KEYS[slot] ? slot : "primary";
}

function isConfigured() {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_DRIVE_REDIRECT_URI
  );
}

function createOAuthClient() {
  if (!isConfigured()) {
    throw new Error("Google Drive integration is not configured on the server");
  }
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_DRIVE_REDIRECT_URI
  );
}

function defaultAuthState() {
  return {
    connected: false,
    refreshToken: "",
    accountEmail: "",
    folderId: "",
    folderLink: "",
    connectedAt: "",
    lastUploadAt: "",
    lastUploadError: "",
  };
}

async function getAuthState(slot = "primary") {
  const row = await db.get("SELECT value FROM settings WHERE key = $1", [SLOT_KEYS[normalizeSlot(slot)]]);
  if (!row) return defaultAuthState();
  try {
    return { ...defaultAuthState(), ...JSON.parse(row.value) };
  } catch {
    return defaultAuthState();
  }
}

async function saveAuthState(patch, slot = "primary") {
  const current = await getAuthState(slot);
  const next = { ...current, ...patch };
  await db.run(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [SLOT_KEYS[normalizeSlot(slot)], JSON.stringify(next)]
  );
  return next;
}

// Short-lived signed state token instead of server-side session storage,
// to protect the OAuth redirect against CSRF while staying stateless. Also
// carries the origin (e.g. https://some-tenant.example.com) the connect
// flow was started from, so the callback below can send the popup back to
// that same tenant site instead of one hardcoded CLIENT_ORIGIN, AND the
// institution code, so the callback (which Google always sends to one
// fixed backend URL with no tenant subdomain of its own) knows which
// tenant's schema to save the connection into. Signing both into the token
// (rather than trusting query params on the callback) means neither can be
// tampered with to build an open redirect or write into the wrong tenant.
function buildStateToken(userId, origin, institutionCode, slot = "primary") {
  return jwt.sign(
    {
      uid: userId,
      purpose: STATE_PURPOSE,
      origin: origin || "",
      institutionCode: institutionCode || "",
      slot: normalizeSlot(slot),
    },
    JWT_SECRET,
    { expiresIn: "10m" }
  );
}

// Verifies signature + shape only, without throwing — used by the callback
// route to recover the return origin/institution even before/regardless of
// whether the fuller verifyStateToken() check below (uid match, etc.)
// passes, so error redirects can also go back to the right tenant site.
function decodeState(state) {
  try {
    return jwt.verify(state, JWT_SECRET);
  } catch {
    return null;
  }
}

function verifyStateToken(state, userId) {
  const payload = decodeState(state);
  if (!payload) {
    throw new Error("Google Drive connection link expired. Please try connecting again.");
  }
  if (payload.purpose !== STATE_PURPOSE || payload.uid !== userId) {
    throw new Error("Invalid Google Drive connection request");
  }
  return payload;
}

function getAuthUrl(userId, returnOrigin, institutionCode, slot = "primary") {
  const client = createOAuthClient();
  return client.generateAuthUrl({
    access_type: "offline",
    // Force the consent screen so Google reliably issues a refresh_token,
    // even if this user authorized the app once before.
    prompt: "consent",
    scope: SCOPES,
    state: buildStateToken(userId, returnOrigin, institutionCode, slot),
  });
}

async function ensureFolder(drive, existingFolderId) {
  if (existingFolderId) {
    try {
      const found = await drive.files.get({
        fileId: existingFolderId,
        fields: "id, name, webViewLink, trashed",
      });
      if (found.data && !found.data.trashed) return found.data;
    } catch {
      // Folder missing/inaccessible (e.g. deleted by user) — fall through and recreate it.
    }
  }

  const existing = await drive.files.list({
    q: `name = '${FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id, name, webViewLink)",
    spaces: "drive",
  });
  if (existing.data.files?.length) return existing.data.files[0];

  const created = await drive.files.create({
    requestBody: { name: FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" },
    fields: "id, webViewLink",
  });
  return created.data;
}

async function handleCallback(code, state, userId) {
  const statePayload = verifyStateToken(state, userId);
  const slot = normalizeSlot(statePayload.slot);
  const client = createOAuthClient();
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error(
      "Google did not return a refresh token. Remove the app's access at https://myaccount.google.com/permissions and try connecting again."
    );
  }
  client.setCredentials(tokens);

  const oauth2 = google.oauth2({ version: "v2", auth: client });
  const { data: profile } = await oauth2.userinfo.get();

  // The whole point of the second slot is surviving one account's failure —
  // connecting the SAME Google account twice would defeat that silently.
  const otherSlot = SLOTS.find((x) => x !== slot);
  const other = await getAuthState(otherSlot);
  if (
    other.connected &&
    other.accountEmail &&
    profile.email &&
    other.accountEmail.toLowerCase() === String(profile.email).toLowerCase()
  ) {
    throw new Error(
      `${profile.email} ইতিমধ্যে অন্য স্লটে সংযুক্ত আছে। নিরাপত্তার জন্য দুটো আলাদা Google অ্যাকাউন্ট ব্যবহার করুন।`
    );
  }

  const drive = google.drive({ version: "v3", auth: client });
  const folder = await ensureFolder(drive, null);

  return saveAuthState({
    connected: true,
    refreshToken: tokens.refresh_token,
    accountEmail: profile.email || "",
    folderId: folder.id,
    folderLink: folder.webViewLink || `https://drive.google.com/drive/folders/${folder.id}`,
    connectedAt: new Date().toISOString(),
    lastUploadAt: "",
    lastUploadError: "",
  }, slot);
}

async function getDriveClient(slot = "primary") {
  const state = await getAuthState(slot);
  if (!state.connected || !state.refreshToken) return null;
  const client = createOAuthClient();
  client.setCredentials({ refresh_token: state.refreshToken });
  return { client, drive: google.drive({ version: "v3", auth: client }), state };
}

async function getStatus(slot = "primary") {
  const state = await getAuthState(slot);
  return {
    slot: normalizeSlot(slot),
    configured: isConfigured(),
    connected: Boolean(state.connected),
    accountEmail: state.accountEmail || "",
    folderLink: state.folderLink || "",
    connectedAt: state.connectedAt || "",
    lastUploadAt: state.lastUploadAt || "",
    lastUploadError: state.lastUploadError || "",
  };
}

// Both slots at once: { primary, secondary }, each shaped like getStatus().
async function getAllStatus() {
  const out = {};
  for (const slot of SLOTS) out[slot] = await getStatus(slot);
  return out;
}

async function disconnect(slot = "primary") {
  const state = await getAuthState(slot);
  if (state.refreshToken) {
    try {
      const client = createOAuthClient();
      await client.revokeToken(state.refreshToken);
    } catch (err) {
      console.warn("Google Drive token revoke failed:", err.message);
    }
  }
  await saveAuthState(defaultAuthState(), slot);
}

// Uploads a backup file to the app's Drive folder. No-ops (returns null)
// when Google Drive isn't connected, so callers can treat it the same way
// the existing local-folder destinations are treated (best-effort).
async function uploadBackupFile(localPath, filename, mimeType, slot = "primary") {
  const conn = await getDriveClient(slot);
  if (!conn) return null;

  try {
    const folder = await ensureFolder(conn.drive, conn.state.folderId);
    if (folder.id !== conn.state.folderId || folder.webViewLink !== conn.state.folderLink) {
      await saveAuthState({ folderId: folder.id, folderLink: folder.webViewLink }, slot);
    }

    const res = await conn.drive.files.create({
      requestBody: { name: filename, parents: [folder.id] },
      media: { mimeType, body: fs.createReadStream(localPath) },
      fields: "id, webViewLink",
    });
    await saveAuthState({ lastUploadAt: new Date().toISOString(), lastUploadError: "" }, slot);
    return res.data;
  } catch (err) {
    await saveAuthState({ lastUploadError: err.message || String(err) }, slot);
    throw err;
  }
}

// Applies selectBackupsToKeep to the slot's Drive folder. Drive never rotates
// on its own — without this every backup with new data would pile up forever.
// No-ops if the slot isn't connected, and never throws (called as a
// best-effort step right after a successful upload).
async function pruneOldBackups(keepRecent, keepMonthly = 12, slot = "primary") {
  const conn = await getDriveClient(slot);
  if (!conn) return;

  try {
    const folder = await ensureFolder(conn.drive, conn.state.folderId);
    const res = await conn.drive.files.list({
      q: `'${folder.id}' in parents and trashed = false`,
      fields: "files(id, name, createdTime)",
      orderBy: "createdTime desc",
      pageSize: 1000,
      spaces: "drive",
    });
    const { remove } = selectBackupsToKeep(res.data.files || [], keepRecent, keepMonthly);
    for (const f of remove) {
      try {
        await conn.drive.files.delete({ fileId: f.id });
      } catch (err) {
        console.warn(`Failed to prune old Drive backup "${f.name}":`, err.message);
      }
    }
  } catch (err) {
    console.warn("Failed to list Drive backups for pruning:", err.message);
  }
}

// Lists backup files sitting in the app's Drive folder, newest first, with
// size and created date so the UI can show something like WhatsApp's
// "last backed up X, size Y" list. Returns [] when Drive isn't connected.
async function listBackupFiles(slot = "primary") {
  const conn = await getDriveClient(slot);
  if (!conn) return [];

  const folder = await ensureFolder(conn.drive, conn.state.folderId);
  if (folder.id !== conn.state.folderId || folder.webViewLink !== conn.state.folderLink) {
    await saveAuthState({ folderId: folder.id, folderLink: folder.webViewLink }, slot);
  }

  const res = await conn.drive.files.list({
    q: `'${folder.id}' in parents and trashed = false`,
    fields: "files(id, name, size, createdTime, mimeType)",
    orderBy: "createdTime desc",
    pageSize: 100,
    spaces: "drive",
  });
  return (res.data.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    size: Number(f.size || 0),
    createdTime: f.createdTime,
  }));
}

// Downloads a single backup file's raw content by its Drive file id, so it
// can be fed into the same restore logic used for a manually uploaded file.
async function downloadBackupFile(fileId, slot = "primary") {
  const conn = await getDriveClient(slot);
  if (!conn) throw new Error("Google Drive is not connected");

  const res = await conn.drive.files.get(
    { fileId, alt: "media" },
    { responseType: "arraybuffer" }
  );
  return Buffer.from(res.data);
}

module.exports = {
  SLOTS,
  SLOT_KEYS,
  normalizeSlot,
  selectBackupsToKeep,
  getAllStatus,
  isConfigured,
  getAuthUrl,
  decodeState,
  handleCallback,
  getStatus,
  disconnect,
  uploadBackupFile,
  pruneOldBackups,
  listBackupFiles,
  downloadBackupFile,
};
