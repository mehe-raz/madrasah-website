// Turning the second login code on and off (docs/TWO_FACTOR.md). Mounted behind
// requireAuth + CSRF. The code itself is asked for in routes/auth.js (login).
const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db");
const { requirePermission } = require("../middleware/rbac");
const { validate } = require("../middleware/validate");
const { clientLimiter } = require("../lib/clientIp");
const { recordAudit } = require("../lib/auditLog");
const { twoFactorPasswordSchema, twoFactorCodeSchema, twoFactorOffSchema } = require("../lib/authSchemas");
const { newSecret, lockSecret, newRecoveryCodes, useCode, turnOff } = require("../lib/twoFactor");

const router = express.Router();
router.use(requirePermission("settings"));

// Every write here checks a password or a code, so wrong answers are limited.
const guessLimiter = clientLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: "অনেকবার ভুল হয়েছে। ১৫ মিনিট পর আবার চেষ্টা করুন।" },
});

const WRONG_PASSWORD = "আপনার পাসওয়ার্ড মেলেনি।";
const WRONG_CODE = "কোড মেলেনি। অ্যাপে এখন যে কোড দেখাচ্ছে সেটা দিন।";

const me = (req) => db.get("SELECT * FROM users WHERE id = $1", [req.user.id]);
const passwordOk = (row, password) => bcrypt.compare(password, row.passwordHash || "");

router.get("/", async (req, res) => {
  const row = await me(req);
  res.json({ enabled: !!row.totpEnabledAt, recoveryLeft: row.totpEnabledAt ? JSON.parse(row.totpRecovery || "[]").length : 0 });
});

// Step 1: a new key, not in use until step 2 proves the phone has it.
router.post("/setup", guessLimiter, validate(twoFactorPasswordSchema), async (req, res) => {
  const row = await me(req);
  if (!(await passwordOk(row, req.body.password))) return res.status(400).json({ error: WRONG_PASSWORD });
  if (row.totpEnabledAt) return res.status(409).json({ error: "দ্বিতীয় কোড আগে থেকেই চালু আছে।" });
  const secret = newSecret();
  await db.run('UPDATE users SET "totpSecret" = $1, "totpLastStep" = NULL WHERE id = $2 AND "totpEnabledAt" IS NULL', [lockSecret(secret), row.id]);
  const label = encodeURIComponent(`Madrasah ERP:${row.email}`);
  res.json({ secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent("Madrasah ERP")}` });
});

router.post("/enable", guessLimiter, validate(twoFactorCodeSchema), async (req, res) => {
  const row = await me(req);
  if (row.totpEnabledAt || !row.totpSecret) return res.status(409).json({ error: "আবার শুরু থেকে করুন।" });
  // Recovery codes don't exist yet, so only a code from the phone can match.
  if ((await useCode({ ...row, totpRecovery: null }, req.body.code)) !== "app") return res.status(400).json({ error: WRONG_CODE });
  const { codes, stored } = newRecoveryCodes();
  await db.run('UPDATE users SET "totpEnabledAt" = NOW(), "totpRecovery" = $1 WHERE id = $2', [stored, row.id]);
  await recordAudit({ action: "auth.two_factor_on", actor: req.user, entityType: "user", entityId: row.id, label: `Second login code turned on: ${row.name}` });
  res.json({ recoveryCodes: codes });
});

router.post("/disable", guessLimiter, validate(twoFactorOffSchema), async (req, res) => {
  const row = await me(req);
  if (!(await passwordOk(row, req.body.password))) return res.status(400).json({ error: WRONG_PASSWORD });
  if (row.totpEnabledAt && !(await useCode(row, req.body.code))) return res.status(400).json({ error: WRONG_CODE });
  await turnOff(row.id);
  await recordAudit({ action: "auth.two_factor_off", actor: req.user, entityType: "user", entityId: row.id, label: `Second login code turned off: ${row.name}` });
  res.json({ ok: true });
});

// Someone lost their phone and recovery codes: a Super Admin turns it off for them.
router.post("/reset/:userId", guessLimiter, validate(twoFactorPasswordSchema), async (req, res) => {
  if (req.user.role !== "Super Admin") return res.status(403).json({ error: "শুধু সুপার অ্যাডমিন এটা করতে পারেন।" });
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: "User not found" });
  // Own account: only through /disable, which also asks for a code.
  if (userId === req.user.id) return res.status(400).json({ error: "নিজেরটা \"দ্বিতীয় কোড\" অংশ থেকে বন্ধ করুন।" });
  if (!(await passwordOk(await me(req), req.body.password))) return res.status(400).json({ error: WRONG_PASSWORD });
  const target = await db.get("SELECT id, name, role FROM users WHERE id = $1", [userId]);
  if (!target) return res.status(404).json({ error: "User not found" });
  await turnOff(target.id);
  await recordAudit({ action: "auth.two_factor_reset", actor: req.user, entityType: "user", entityId: target.id, label: `Second login code turned off by Super Admin for ${target.role}: ${target.name}` });
  res.json({ ok: true });
});

module.exports = router;
