// Kiosk access in two steps. The link carries a pairing key that works once:
// the first tablet to open it gets its own random token, and only that token
// can read scans. Neither can be used to record punches.
const crypto = require("crypto");

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");

function kioskKey(secretKey, nonce = "") {
  return crypto.createHmac("sha256", String(secretKey)).update(`kiosk-view:${nonce}`).digest("hex").slice(0, 32);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

const isKioskKey = (secretKey, nonce, given) => Boolean(secretKey) && safeEqual(kioskKey(secretKey, nonce), given);
const isKioskToken = (tokenHash, given) => Boolean(given) && safeEqual(tokenHash, sha256(given));
const newToken = () => crypto.randomBytes(24).toString("hex");

module.exports = { kioskKey, isKioskKey, isKioskToken, newToken, sha256 };
