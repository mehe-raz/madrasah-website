// The institution's own computer or phone as the camera server
// (docs/CAMERA_GUIDE.md). It keeps one question open here ("does anybody want to
// watch?"); a viewer's offer is handed to it and its answer handed back. After
// that the video goes from device to device (WebRTC) and never through this
// server: Render's free plan has only 5 GB a month for the whole site.
// In memory only: one server process, and a host asks again within a minute.
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { JWT_SECRET } = require("../middleware/auth");
const tenantContext = require("../tenantContext");

const PURPOSE = "camera-host";
const TOKEN_DAYS = 30;
const WAIT_MS = 50_000; // the site's hosting cuts a question off after about two minutes
const AWAY_MS = 10_000; // between two questions
const ANSWER_MS = 20_000;
const MOST_HOSTS = 200;

const institutionCode = () => tenantContext.get()?.institution?.code || "";

/** cameras: the serial numbers this device may serve. */
const signHostToken = (cameras) =>
  jwt.sign({ purpose: PURPOSE, institution: institutionCode(), cameras }, JWT_SECRET, { expiresIn: `${TOKEN_DAYS}d` });

function readHostToken(token) {
  try {
    const pass = jwt.verify(token, JWT_SECRET);
    return pass.purpose === PURPOSE && Array.isArray(pass.cameras) ? pass : null;
  } catch {
    return null;
  }
}

const hosts = new Map(); // "institution|id" -> { institution, name, cameras: Set, seen, give, queue }
const asked = new Map(); // question id -> { host, answer(result) }

const isThere = (host) => Boolean(host.give) || Date.now() - host.seen < AWAY_MS;

function forgetGone() {
  for (const [key, host] of hosts) if (!isThere(host)) hosts.delete(key);
}

/** The host's open question: resolves with what viewers want, [] after a while. */
function wait({ institution, cameras: allowed }, { host: id, name, cameras }, waitMs = WAIT_MS) {
  const key = `${institution}|${id}`;
  forgetGone();
  if (!hosts.has(key) && hosts.size >= MOST_HOSTS) return { requests: Promise.resolve([]), leave() {} };
  const host = hosts.get(key) || { institution, queue: [] };
  hosts.set(key, host);
  host.name = name;
  host.cameras = new Set(cameras.filter((c) => allowed.includes(c)));
  host.give?.(); // an older question of the same host
  let done;
  const requests = new Promise((resolve) => {
    const timer = setTimeout(() => done(), waitMs);
    done = () => {
      clearTimeout(timer);
      if (host.give === done) host.give = null;
      host.seen = Date.now();
      resolve(host.queue.splice(0));
    };
  });
  host.give = done;
  if (host.queue.length) done();
  return { requests, leave: () => host.give === done && done() };
}

const serving = (institution, camera) =>
  [...hosts.values()].filter((h) => h.institution === institution && h.cameras.has(camera) && isThere(h)).sort((a, b) => Boolean(b.give) - Boolean(a.give));

/** Names of the devices that serve this institution's cameras now. */
const serversOf = (institution) =>
  [...hosts.values()].filter((h) => h.institution === institution && h.cameras.size && isThere(h)).map((h) => ({ name: h.name, cameras: [...h.cameras] }));

const canServe = (institution, camera) => serving(institution, camera).length > 0;

function askOne(host, request, answerMs) {
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const answer = (result) => {
      clearTimeout(timer);
      asked.delete(id);
      const at = host.queue.findIndex((r) => r.id === id);
      if (at >= 0) host.queue.splice(at, 1); // never fetched
      resolve(result);
    };
    const timer = setTimeout(() => answer({ error: "NO_HOST" }), answerMs);
    asked.set(id, { institution: host.institution, answer });
    host.queue.push({ ...request, id });
    host.give?.();
  });
}

/** { answer } of the first device that can show the camera, or { error }. */
async function ask(institution, request, answerMs = ANSWER_MS) {
  let result = { error: "NO_HOST" };
  for (const host of serving(institution, request.camera).slice(0, 2)) {
    result = await askOne(host, request, answerMs);
    if (result.answer) return result;
  }
  return result;
}

/** False: nobody waits for it any more. */
function reply(institution, id, result) {
  const question = asked.get(id);
  if (!question || question.institution !== institution) return false;
  question.answer(result);
  return true;
}

// ---- where the two devices learn their own internet address -------------------

const STUN = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];

/**
 * With a free Cloudflare TURN key (docs/CAMERA_GUIDE.md) also those networks work
 * that let no direct connection through: Cloudflare then passes the video on.
 */
async function iceServers() {
  const { CF_TURN_KEY_ID, CF_TURN_API_TOKEN } = process.env;
  if (!CF_TURN_KEY_ID || !CF_TURN_API_TOKEN) return STUN;
  try {
    const answer = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(CF_TURN_KEY_ID)}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { Authorization: `Bearer ${CF_TURN_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: 3600 }),
      signal: AbortSignal.timeout(5000),
    });
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
    const { iceServers: list } = await answer.json();
    return Array.isArray(list) ? list : [list];
  } catch (e) {
    console.error("[camera-host] no TURN:", e.message);
    return STUN;
  }
}

module.exports = { TOKEN_DAYS, institutionCode, signHostToken, readHostToken, wait, ask, reply, canServe, serversOf, iceServers, _hosts: hosts };
