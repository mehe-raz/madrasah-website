/**
 * Second login code (TOTP, RFC 6238: Google Authenticator and similar apps) for
 * Admin/Super Admin. Used by routes/auth.js (login) and routes/twoFactor.js.
 *
 * The secret is stored encrypted with a key derived from JWT_SECRET. If that
 * value is ever replaced, codes from the phone stop matching, but the recovery
 * codes (plain hashes) still work — see docs/TWO_FACTOR.md.
 */
const crypto = require("crypto");
const db = require("../db");
const { JWT_SECRET } = require("../middleware/auth");

const STEP_SECONDS = 30;
const RECOVERY_CODES = 8;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function toBase32(buffer) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

function fromBase32(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of text) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

const newSecret = () => toBase32(crypto.randomBytes(20));

function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac("sha1", fromBase32(secret)).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The time step this code belongs to (one step of clock difference allowed), or null. */
function matchingStep(secret, code, now = Date.now()) {
  const current = Math.floor(now / 1000 / STEP_SECONDS);
  for (const step of [current, current - 1, current + 1]) {
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}

const key = () => Buffer.from(crypto.hkdfSync("sha256", JWT_SECRET, "", "two-factor-secret", 32));

function lockSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** null when it cannot be read (JWT_SECRET was replaced). */
function unlockSecret(stored) {
  try {
    const raw = Buffer.from(stored, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Phone keyboards may produce Bangla digits; spaces and dashes are only for reading. */
function cleanCode(input) {
  return String(input ?? "")
    .replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6))
    .replace(/[\s-]/g, "")
    .toUpperCase();
}

const hashRecovery = (code) => crypto.createHash("sha256").update(cleanCode(code)).digest("hex");

/** 12 random base32 characters each (60 bits), shown once as XXXX-XXXX-XXXX. */
function newRecoveryCodes() {
  const codes = Array.from({ length: RECOVERY_CODES }, () =>
    toBase32(crypto.randomBytes(10)).slice(0, 12).match(/.{4}/g).join("-")
  );
  return { codes, stored: JSON.stringify(codes.map(hashRecovery)) };
}

/**
 * Accepts a code for this user row and uses it up, so the same code never
 * works twice, not even in two requests at the same moment.
 * Returns "app", "recovery" or null.
 */
async function useCode(row, input) {
  const code = cleanCode(input);
  if (/^\d{6}$/.test(code)) {
    const secret = row.totpSecret && unlockSecret(row.totpSecret);
    const step = secret ? matchingStep(secret, code) : null;
    if (step === null) return null;
    const used = await db.get(
      'UPDATE users SET "totpLastStep" = $1 WHERE id = $2 AND ("totpLastStep" IS NULL OR "totpLastStep" < $1) RETURNING id',
      [step, row.id]
    );
    return used ? "app" : null;
  }
  if (!/^[A-Z2-7]{12}$/.test(code) || !row.totpRecovery) return null;
  const left = JSON.parse(row.totpRecovery);
  const hash = hashRecovery(code);
  if (!left.includes(hash)) return null;
  const used = await db.get(
    'UPDATE users SET "totpRecovery" = $1 WHERE id = $2 AND "totpRecovery" = $3 RETURNING id',
    [JSON.stringify(left.filter((h) => h !== hash)), row.id, row.totpRecovery]
  );
  return used ? "recovery" : null;
}

const turnOff = (userId) =>
  db.run(
    'UPDATE users SET "totpSecret" = NULL, "totpEnabledAt" = NULL, "totpLastStep" = NULL, "totpRecovery" = NULL WHERE id = $1',
    [userId]
  );

module.exports = { newSecret, codeAt, matchingStep, lockSecret, unlockSecret, cleanCode, newRecoveryCodes, hashRecovery, useCode, turnOff, STEP_SECONDS };
