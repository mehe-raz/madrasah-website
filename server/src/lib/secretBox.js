/**
 * Small encrypted strings for the camera feature: the institution's Imou
 * App Secret at rest, and the real video address inside a player link.
 * The key comes from JWT_SECRET (as in lib/twoFactor.js), so nothing extra has
 * to be set on the server. A value sealed for one purpose does not open for
 * another. Equal input gives equal output: a player must see the same address
 * for the same piece of video each time the playlist is refreshed.
 */
const crypto = require("crypto");
const { JWT_SECRET } = require("../middleware/auth");

const key = (purpose) => Buffer.from(crypto.hkdfSync("sha256", JWT_SECRET, "", purpose, 32));

function seal(text, purpose) {
  const k = key(purpose);
  const iv = crypto.createHmac("sha256", k).update(text, "utf8").digest().subarray(0, 12);
  const cipher = crypto.createCipheriv("aes-256-gcm", k, iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** null when it was changed, sealed for something else, or JWT_SECRET was replaced. */
function open(sealed, purpose) {
  try {
    const raw = Buffer.from(String(sealed), "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key(purpose), raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

module.exports = { seal, open };
