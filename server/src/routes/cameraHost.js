// The device that serves the cameras asks here (lib/cameraHosts.js). It has no
// login, only its own token, and nothing here reads the database: this is asked
// all day, and Neon's free plan counts the hours the database is awake. Mounted
// before tenantResolve; the token says which institution it is.
const express = require("express");
const { clientLimiter } = require("../lib/clientIp");
const { validate } = require("../middleware/validate");
const { cameraHostWaitSchema, cameraHostAnswerSchema } = require("../lib/cameraSchemas");
const { readHostToken, wait, reply } = require("../lib/cameraHosts");

const router = express.Router();
router.use(clientLimiter({ windowMs: 60_000, max: 120 }));

const host = (req, res, next) => {
  req.cameraHost = readHostToken(req.body.token);
  if (!req.cameraHost) return res.status(401).json({ error: "সময় শেষ, ক্যামেরা পাতা থেকে আবার চালু করুন" });
  next();
};

router.post("/wait", validate(cameraHostWaitSchema), host, async (req, res) => {
  const { requests, leave } = wait(req.cameraHost, req.body);
  res.on("close", leave);
  res.json({ requests: await requests });
});

router.post("/answer", validate(cameraHostAnswerSchema), host, (req, res) => {
  const { id, answer, error } = req.body;
  res.json({ taken: reply(req.cameraHost.institution, id, answer ? { answer } : { error: error || "NO_ANSWER" }) });
});

module.exports = router;
