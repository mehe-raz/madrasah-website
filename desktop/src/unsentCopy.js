/**
 * A second, encrypted copy of what has not reached the server yet (fees,
 * attendance, admissions), in case the app's own storage is damaged or cleared.
 * `lock` encrypts with the Windows account (Electron safeStorage), so another
 * person or computer cannot read the file.
 */
const fs = require("fs");

const MAX_CHARS = 50_000_000;

function saveCopy(file, json, lock) {
  if (typeof json !== "string" || json.length > MAX_CHARS || !Array.isArray(JSON.parse(json))) return false;
  if (!lock.isEncryptionAvailable()) return false; // never write it readable
  // Written beside and then swapped in: a power cut leaves the old or the new copy, never half of one.
  const temp = file + ".new";
  const fd = fs.openSync(temp, "w");
  try {
    fs.writeFileSync(fd, lock.encryptString(json));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
  return true;
}

/** The saved list as JSON, or null when there is none or it can't be read. */
function readCopy(file, lock) {
  try {
    const json = lock.decryptString(fs.readFileSync(file));
    return Array.isArray(JSON.parse(json)) ? json : null;
  } catch {
    return null;
  }
}

module.exports = { saveCopy, readCopy };
