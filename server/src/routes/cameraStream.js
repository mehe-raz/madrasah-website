// server/src/routes/cameraStream.js
// ============================================================================
// Live-view stream proxy (docs/CCTV_INTEGRATION_PLAN.md, Phase 4)
// ============================================================================
// Mounted in index.js at /api/camera-stream, in the same spot as
// /api/camera-bridge and /api/device — after tenantResolve, before the
// staff requireAuth/rbac chain, because the caller here is a <video>/hls.js
// element, not a fetch() call carrying the staff login cookie. It
// authenticates each request with its own short-lived signed token
// (routes/cameras.js's GET /:id/stream-url issues it; lib/cameraStreamAuth.js
// verifies it here) instead.
//
//   GET /:cameraId/index.m3u8  — the bridge's playlist (MediaMTX)
//   GET /:cameraId/media?u=…   — everything else: a playlist or a piece of video
//                                whose real address is sealed in "u". An Imou
//                                camera (docs/CAMERA_GUIDE.md) starts here.
//
//   POST /:cameraId/turn       — moves an Imou camera (Android app's own screen)
//
// What this hides: the real address (the bridge's tunnel, or Imou's, which lets
// anyone who has it watch) never reaches the browser. Every address inside a
// playlist is replaced by a sealed link back to this route, so it does not
// matter how the source names its files or whether it uses nested playlists.
// ============================================================================

const express = require("express");
const db = require("../db");
const { verifyStreamToken, mediaLink, openAddress } = require("../lib/cameraStreamAuth");
const { validate } = require("../middleware/validate");
const { cameraTurnSchema } = require("../lib/cameraSchemas");
const { imouAccount } = require("../lib/imouAccount");
const imou = require("../lib/imouCloud");
const { addUsage } = require("../lib/imouUsage");

const router = express.Router();

// Read fresh on every request (not just at token-issue time) — if an Admin
// deactivates the camera or bridge, or clears the tunnel URL, playback stops
// immediately instead of waiting out the token's remaining TTL.
// Returns null when the camera may not be watched. For a bridge camera:
// "playlist" is its address and "login" what its MediaMTX asks for (the bridge's
// own Device ID + Secret Key), so that knowing the tunnel address is not enough
// to watch. An Imou camera has neither: its links carry the address.
async function findSource(cameraId) {
  const camera = await db.get(
    `SELECT c.source, c."streamPath", b."tunnelUrl", b."deviceId", b."secretKey"
     FROM cameras c
     LEFT JOIN camera_bridges b ON b."deviceId" = c."bridgeDeviceId" AND b.active = true
     WHERE c.id = $1 AND c.active = true`,
    [cameraId]
  );
  if (!camera) return null;
  if (camera.source === "imou") return { imou: true };
  if (!camera.streamPath || !camera.tunnelUrl) return null;

  // http://<bridge-tunnel>/<streamPath>/index.m3u8 (see cameraSchemas.js)
  const base = camera.tunnelUrl.replace(/\/+$/, "");
  const streamPath = camera.streamPath.replace(/^\/+/, "").replace(/\/+$/, "");
  return {
    playlist: `${base}/${streamPath}/index.m3u8`,
    login: `Basic ${Buffer.from(`${camera.deviceId}:${camera.secretKey}`).toString("base64")}`,
  };
}

/** Replaces every address in an HLS playlist: whole lines and URI="…" in tags. */
function rewritePlaylist(text, baseUrl, link) {
  const swap = (ref) => link(new URL(ref, baseUrl).href);
  return text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) return line.replace(/URI="([^"]+)"/g, (_, ref) => `URI="${swap(ref)}"`);
      return swap(trimmed);
    })
    .join("\n");
}

async function sendUpstream(res, cameraId, address, token, source) {
  let upstream;
  let body;
  try {
    // The login goes to the bridge itself and nowhere else.
    const toBridge = source.login && new URL(address).origin === new URL(source.playlist).origin;
    const headers = toBridge ? { Authorization: source.login } : {};
    upstream = await fetch(address, { headers, signal: AbortSignal.timeout(20_000) });
    body = Buffer.from(await upstream.arrayBuffer());
  } catch (e) {
    console.error("cameraStream: upstream fetch failed:", e.message);
    return res.status(502).json({ error: "ক্যামেরায় পৌঁছানো যায়নি" });
  }
  if (source.imou) await addUsage(body.length);
  // 502 even for "not found": a stream that is only just starting says that,
  // and the player tries again only after a server error.
  if (!upstream.ok) return res.status(502).json({ error: "স্ট্রিম পাওয়া যায়নি" });

  // Live content changes constantly — never let a browser/CDN cache it.
  res.set("Cache-Control", "no-store");
  if (body.subarray(0, 7).toString() === "#EXTM3U") {
    res.set("Content-Type", "application/vnd.apple.mpegurl");
    // upstream.url: the address after any redirect.
    return res.send(rewritePlaylist(body.toString("utf8"), upstream.url, (url) => mediaLink(cameraId, url, token)));
  }
  // Nothing but video or audio may be shown as such on this site's own address.
  const type = upstream.headers.get("content-type") || "";
  res.set("Content-Type", /^(video|audio)\/[\w.+-]+$/.test(type) ? type : "application/octet-stream");
  res.send(body);
}

const play = (addressOf) => async (req, res) => {
  const cameraId = Number(req.params.cameraId);
  const { token } = req.query;
  if (!token || !verifyStreamToken(token, cameraId)) {
    return res.status(401).json({ error: "স্ট্রিম টোকেন অবৈধ বা মেয়াদোত্তীর্ণ" });
  }
  const source = await findSource(cameraId);
  const address = source && addressOf(req, cameraId, source);
  if (!address) return res.status(400).json({ error: "এই ক্যামেরার স্ট্রিম এখন উপলব্ধ নয়" });
  await sendUpstream(res, cameraId, address, token, source);
};

router.get("/:cameraId/index.m3u8", play((req, cameraId, source) => source.playlist));
router.get("/:cameraId/media", play((req, cameraId) => openAddress(cameraId, req.query.u)));

// The Android app's camera screen (GET /api/cameras/:id/app-token gives the token).
router.post("/:cameraId/turn", validate(cameraTurnSchema), async (req, res) => {
  const cameraId = Number(req.params.cameraId);
  if (!verifyStreamToken(req.query.token, cameraId)) {
    return res.status(401).json({ error: "সময় শেষ, ক্যামেরা পাতা থেকে আবার খুলুন" });
  }
  const camera = await db.get(
    `SELECT "imouDeviceId", "imouChannelId" FROM cameras WHERE id = $1 AND active = true AND source = 'imou'`,
    [cameraId]
  );
  if (!camera) return res.status(404).json({ error: "ক্যামেরা পাওয়া যায়নি" });
  try {
    await imou.turn(await imouAccount(), camera.imouDeviceId, camera.imouChannelId || "0", req.body.direction);
  } catch (e) {
    if (!(e instanceof imou.ImouError)) throw e;
    return res.status(400).json({ error: e.message });
  }
  res.json({ ok: true });
});

module.exports = router;
module.exports.rewritePlaylist = rewritePlaylist;
