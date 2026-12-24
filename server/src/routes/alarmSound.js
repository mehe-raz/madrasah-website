// A camera fetches an alarm sound here (lib/cameraSounds.js). It has no login:
// the link itself is signed, for one sound and one hour. Mounted before
// tenantResolve, because the link says whose sound it is.
const express = require("express");
const { readLink } = require("../lib/cameraSounds");
const { soundFile } = require("../lib/alarmTones");
const { withTenantByCode } = require("../middleware/tenantResolve");

const router = express.Router();

router.get("/:token/sound.wav", async (req, res) => {
  const link = readLink(req.params.token);
  if (!link) return res.status(403).end();
  const read = () => soundFile(link.key);
  const file = await (link.institution ? withTenantByCode(link.institution, read) : read());
  if (!file) return res.status(404).end();
  res.type("audio/wav").set("Cache-Control", "no-store").send(file);
});

module.exports = router;
