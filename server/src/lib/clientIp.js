const rateLimit = require("express-rate-limit");
const { ipKeyGenerator } = rateLimit;

// Visitors reach this server as: phone -> Vercel -> Cloudflare -> Render, so
// req.ip is a shared proxy address and limits keyed on it hit everybody at once.
//
// clientKey: the visitor's own address (first X-Forwarded-For entry; Vercel
// overwrites whatever the visitor sent). A caller that skips Vercel can fake it,
// so sensitive routes ALSO get edgeLimiter, keyed on an address that can't be faked.
function clientKey(req) {
  const first = String(req.get("x-forwarded-for") || "").split(",")[0].trim();
  return ipKeyGenerator(first || req.ip || "unknown");
}

// Whoever connected to Cloudflare: Vercel's server, or a direct caller itself.
function edgeKey(req) {
  return ipKeyGenerator(req.get("cf-connecting-ip") || req.ip || "unknown");
}

function clientLimiter(options) {
  return rateLimit({ keyGenerator: clientKey, ...options });
}

function edgeLimiter(options) {
  return rateLimit({ keyGenerator: edgeKey, standardHeaders: false, legacyHeaders: false, ...options });
}

module.exports = { clientKey, edgeKey, clientLimiter, edgeLimiter };
