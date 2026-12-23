/**
 * Plays a camera on this network: a small RTSP client (video only, over TCP).
 * Hands out whole pictures as H.264/H.265 "Annex B" bytes, which the page
 * decodes itself (client/src/components/LocalCameraVideo.tsx).
 * No Electron here: desktop/test/rtsp.test.js runs it against a fake camera.
 */
const net = require("net");
const crypto = require("crypto");

const START = Buffer.from([0, 0, 0, 1]);
const TIMEOUT_MS = 8000;
const KEEP_ALIVE_MS = 25_000;
const MAX_BUFFER = 8 * 1024 * 1024;

class CameraError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // WRONG_CODE | NO_ANSWER | NO_VIDEO | CLOSED
  }
}

const md5 = (text) => crypto.createHash("md5").update(text).digest("hex");

/** The camera's challenge: `Digest realm="Login to 6C01…", nonce="…"`. */
function parseChallenge(header) {
  const lines = [].concat(header || []);
  const digest = lines.find((l) => /^digest\s/i.test(l));
  if (!digest) return null; // never answer "Basic": it would send the code readable
  const get = (name) => (digest.match(new RegExp(`${name}="?([^",]*)"?`, "i")) || [])[1] || "";
  return { realm: get("realm"), nonce: get("nonce"), qop: /auth/i.test(get("qop")) ? "auth" : "", opaque: get("opaque") };
}

function digestHeader(c, method, uri, user, password) {
  const ha1 = md5(`${user}:${c.realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const nc = "00000001";
  const cnonce = crypto.randomBytes(8).toString("hex");
  const response = c.qop ? md5(`${ha1}:${c.nonce}:${nc}:${cnonce}:auth:${ha2}`) : md5(`${ha1}:${c.nonce}:${ha2}`);
  return (
    `Digest username="${user}", realm="${c.realm}", nonce="${c.nonce}", uri="${uri}", response="${response}"` +
    (c.qop ? `, qop=auth, nc=${nc}, cnonce="${cnonce}"` : "") +
    (c.opaque ? `, opaque="${c.opaque}"` : "")
  );
}

/** The video part of the camera's description (SDP). */
function parseSdp(sdp) {
  const media = sdp.split(/\r?\n(?=m=)/).find((part) => part.startsWith("m=video"));
  if (!media) return null;
  const codec = (media.match(/a=rtpmap:\d+ (H26[45])\//i) || [])[1]?.toUpperCase();
  const control = (media.match(/a=control:(\S+)/) || [])[1];
  if (!codec || !control) return null;
  const parameters = [];
  for (const [, list] of media.matchAll(/sprop-(?:parameter-sets|vps|sps|pps)=([^;\s]+)/g)) {
    for (const one of list.split(",")) if (one) parameters.push(Buffer.from(one, "base64"));
  }
  return { codec, control, parameters };
}

const nalType = (codec, first) => (codec === "H264" ? first & 0x1f : (first >> 1) & 0x3f);
const isParameter = (codec, type) => (codec === "H264" ? type === 7 || type === 8 : type >= 32 && type <= 34);
const isKey = (codec, type) => (codec === "H264" ? type === 5 : type >= 16 && type <= 21);

/** What WebCodecs calls this video. */
function codecName(codec, parameters) {
  if (codec === "H265") return "hev1.1.6.L153.B0";
  const sps = parameters.find((p) => nalType("H264", p[0]) === 7);
  return sps ? `avc1.${sps.subarray(1, 4).toString("hex")}` : "avc1.640028";
}

/** Puts RTP packets back together into pictures: onPicture({ key, data, time }). */
function createDepacketizer({ codec, parameters: described }, onPicture) {
  let parameters = [...described];
  let nals = [];
  let fragment = null;
  let time = 0;
  let expected = -1;
  let damaged = false; // a packet of this picture is missing
  let needKey = true; // the others only say what changed since the one before

  const add = (nal) => {
    if (nal.length) nals.push(nal);
  };

  const finish = () => {
    if (damaged) needKey = true;
    else if (nals.length) {
      const types = nals.map((n) => nalType(codec, n[0]));
      const own = nals.filter((_, i) => isParameter(codec, types[i]));
      if (own.length) parameters = own;
      const key = types.some((t) => isKey(codec, t));
      const all = key && !own.length ? [...parameters, ...nals] : nals;
      if (key) needKey = false;
      if (types.some((t) => !isParameter(codec, t))) {
        if (!needKey) onPicture({ key, time, data: Buffer.concat(all.flatMap((n) => [START, n])) });
      } else return; // parameters alone: they belong to the picture that follows
    }
    nals = [];
    fragment = null;
    damaged = false;
  };

  return (packet) => {
    if (packet.length < 12 || packet[0] >> 6 !== 2) return;
    let from = 12 + (packet[0] & 0x0f) * 4;
    if (packet[0] & 0x10) from += 4 + packet.readUInt16BE(from + 2) * 4;
    const until = packet[0] & 0x20 ? packet.length - packet[packet.length - 1] : packet.length;
    const sequence = packet.readUInt16BE(2);
    const stamp = packet.readUInt32BE(4);
    if (stamp !== time) {
      if (nals.length) finish();
      time = stamp;
    }
    if (expected >= 0 && sequence !== expected) damaged = true;
    expected = (sequence + 1) & 0xffff;

    const body = packet.subarray(from, until);
    if (body.length < 3) return;
    const type = nalType(codec, body[0]);
    const head = codec === "H264" ? 1 : 2;
    const together = codec === "H264" ? 24 : 48;
    const split = codec === "H264" ? 28 : 49;

    if (type === together) {
      for (let at = head; at + 2 <= body.length; ) {
        const size = body.readUInt16BE(at);
        add(body.subarray(at + 2, at + 2 + size));
        at += 2 + size;
      }
    } else if (type === split) {
      const info = body[head];
      const real = info & (codec === "H264" ? 0x1f : 0x3f);
      if (info & 0x80) {
        const header =
          codec === "H264" ? Buffer.from([(body[0] & 0xe0) | real]) : Buffer.from([(body[0] & 0x81) | (real << 1), body[1]]);
        fragment = [header];
      }
      if (fragment) {
        fragment.push(body.subarray(head + 1));
        if (info & 0x40) {
          add(Buffer.concat(fragment));
          fragment = null;
        }
      }
    } else add(body);

    if (packet[1] & 0x80) finish(); // the marker: last packet of the picture
  };
}

/** One RTSP connection: request() and the video packets that arrive in between. */
function connect(host, port, onPacket, onClose) {
  const socket = net.connect({ host, port });
  socket.setNoDelay(true);
  let buffer = Buffer.alloc(0);
  let cseq = 0;
  const waiting = new Map();

  const read = () => {
    for (;;) {
      if (buffer.length < 4) return;
      if (buffer[0] === 0x24) {
        const size = buffer.readUInt16BE(2);
        if (buffer.length < 4 + size) return;
        if (buffer[1] === 0) onPacket(buffer.subarray(4, 4 + size));
        buffer = buffer.subarray(4 + size);
        continue;
      }
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      const lines = buffer.subarray(0, end).toString("utf8").split("\r\n");
      const headers = {};
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(":");
        const name = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (name === "www-authenticate") (headers[name] ||= []).push(value);
        else headers[name] = value;
      }
      const size = Number(headers["content-length"]) || 0;
      if (buffer.length < end + 4 + size) return;
      const body = buffer.subarray(end + 4, end + 4 + size).toString("utf8");
      buffer = buffer.subarray(end + 4 + size);
      const status = Number((lines[0].match(/^RTSP\/\d\.\d (\d+)/) || [])[1]);
      const answer = waiting.get(Number(headers.cseq));
      waiting.delete(Number(headers.cseq));
      answer?.resolve({ status, headers, body });
    }
  };

  const close = (code = "CLOSED") => {
    socket.destroy();
    for (const w of waiting.values()) w.reject(new CameraError(code));
    waiting.clear();
  };
  const opened = new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", () => reject(new CameraError("NO_ANSWER")));
  });
  opened.catch(() => {});
  socket.on("data", (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    if (buffer.length > MAX_BUFFER) return close("NO_VIDEO");
    read();
  });
  socket.on("error", () => close("NO_ANSWER"));
  socket.on("close", () => {
    close();
    onClose();
  });

  async function request(method, uri, headers = {}) {
    await within(opened, TIMEOUT_MS);
    const id = ++cseq;
    const answer = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
    const lines = Object.entries({ CSeq: id, "User-Agent": "MadrasahERP", ...headers }).map(([k, v]) => `${k}: ${v}\r\n`);
    socket.write(`${method} ${uri} RTSP/1.0\r\n${lines.join("")}\r\n`);
    return within(answer, TIMEOUT_MS);
  }
  return { request, close };
}

function within(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CameraError("NO_ANSWER")), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Imou (Dahua) address of a camera's picture. */
const videoAddress = (host, port, channel, quality) =>
  `rtsp://${host}:${port}/cam/realmonitor?channel=${Number(channel) + 1}&subtype=${quality === "sd" ? 1 : 0}`;

/** Asks without a password; the refusal says which camera it is ("Login to <serial>"). Null = not a camera. */
async function identify(host, port = 554) {
  const connection = connect(host, port, () => {}, () => {});
  try {
    const answer = await connection.request("DESCRIBE", videoAddress(host, port, 0, "sd"), { Accept: "application/sdp" });
    return answer.status === 401 ? parseChallenge(answer.headers["www-authenticate"])?.realm ?? null : null;
  } catch {
    return null;
  } finally {
    connection.close();
  }
}

/**
 * Starts watching. Resolves once the camera has agreed, with { codec, close }.
 * onPicture gets every picture; onEnd is called if the camera goes away.
 */
async function watch({ host, port = 554, channel = 0, quality = "hd", password, user = "admin" }, onPicture, onEnd) {
  let depacketize = null;
  let closed = false;
  let keepAlive;
  const connection = connect(host, port, (packet) => depacketize?.(packet), () => {
    clearInterval(keepAlive);
    if (!closed) onEnd?.();
  });
  const close = () => {
    closed = true;
    clearInterval(keepAlive);
    connection.close();
  };
  try {
    const address = videoAddress(host, port, channel, quality);
    let challenge = null;
    // One attempt with the code, never more: cameras lock after several wrong ones.
    const ask = async (method, uri, headers = {}) => {
      const withLogin = () => (challenge ? { ...headers, Authorization: digestHeader(challenge, method, uri, user, password) } : headers);
      let answer = await connection.request(method, uri, withLogin());
      if (answer.status === 401) {
        const fresh = parseChallenge(answer.headers["www-authenticate"]);
        const expired = challenge && fresh && /stale="?true/i.test(String(answer.headers["www-authenticate"]));
        if (!fresh || (challenge && !expired)) throw new CameraError("WRONG_CODE");
        challenge = fresh;
        answer = await connection.request(method, uri, withLogin());
        if (answer.status === 401) throw new CameraError("WRONG_CODE");
      }
      if (answer.status !== 200) throw new CameraError("NO_VIDEO");
      return answer;
    };

    const described = await ask("DESCRIBE", address, { Accept: "application/sdp" });
    const video = parseSdp(described.body);
    if (!video) throw new CameraError("NO_VIDEO");
    const base = described.headers["content-base"] || address;
    const track = /^rtsp:/i.test(video.control) ? video.control : `${base.replace(/\/$/, "")}/${video.control}`;
    const setup = await ask("SETUP", track, { Transport: "RTP/AVP/TCP;unicast;interleaved=0-1" });
    const session = (setup.headers.session || "").split(";")[0];

    depacketize = createDepacketizer(video, onPicture);
    await ask("PLAY", base, { Session: session, Range: "npt=0.000-" });
    keepAlive = setInterval(() => void ask("GET_PARAMETER", base, { Session: session }).catch(() => {}), KEEP_ALIVE_MS);
    return { codec: codecName(video.codec, video.parameters), close };
  } catch (e) {
    close();
    throw e;
  }
}

module.exports = { watch, identify, parseSdp, parseChallenge, digestHeader, createDepacketizer, codecName, CameraError };
