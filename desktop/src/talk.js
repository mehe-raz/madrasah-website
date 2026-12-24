/**
 * Speaks through a camera's own loudspeaker, over this network: what the Imou
 * app does while its talk button is on ("visualtalk", port 8086). For cameras
 * that take no ringtones of our own (docs/CAMERA_GUIDE.md).
 * There is no official description of it; it was worked out by others:
 * github.com/home-assistant-plugins/imou-life, docs/frigate-talkback.md
 */
const net = require("net");
const crypto = require("crypto");
const { createAac, RATE, BLOCK } = require("./aac");
const { CameraError, parseChallenge } = require("./rtsp");

const PORT = 8086;
const TIMEOUT_MS = 6000;
const AHEAD_MS = 200; // sent before its time, so that a busy moment here is not heard
const AFTER_MS = 600; // the camera plays what it still has
const RATE_CODE = { 8000: 2, 16000: 4 };

const md5 = (text) => crypto.createHash("md5").update(text).digest("hex");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const OFFER = [
  "v=0", "o=- 0 0 IN IP4 127.0.0.1", "s=Talk", "c=IN IP4 0.0.0.0", "t=0 0",
  "m=video 0 RTP/AVP 96", "a=control:trackID=31",
  "m=audio 0 RTP/AVP 8 96", "a=rtpmap:8 PCMA/8000", "a=rtpmap:96 MPEG4-GENERIC/16000/1", "a=control:trackID=5", "a=sendrecv", "",
].join("\r\n");

/** Which sound the camera wants to be sent, by its own description. */
function wantedSound(description) {
  const parts = description.split(/\r?\n(?=m=)/).filter((p) => p.startsWith("m=audio"));
  const part = parts.find((p) => /a=sendonly/.test(p)) ?? parts.find((p) => /trackID=5\b/.test(p)) ?? "";
  const [, name, rate] = part.match(/a=rtpmap:\d+ ([\w-]+)\/(\d+)/) || [];
  // As the app does: G.711 cameras too get 16,000 a second unless they say 8,000.
  if (/^PCM[AU]$/i.test(name)) return { kind: name.toUpperCase(), rate: Number(rate) === 8000 ? 8000 : 16000 };
  return { kind: "AAC", rate: RATE };
}

function toG711(sample, kind) {
  const negative = sample < 0;
  if (kind === "PCMU") {
    const v = Math.min(Math.abs(sample), 32635) + 132;
    const e = Math.floor(Math.log2(v)) - 7;
    return ~((negative ? 0x80 : 0) | (e << 4) | ((v >> (e + 3)) & 15)) & 0xff;
  }
  const v = Math.min(negative ? ~sample : sample, 32767);
  const e = v < 256 ? 0 : Math.floor(Math.log2(v)) - 7;
  return ((e << 4) | ((v >> (e ? e + 3 : 4)) & 15)) ^ (negative ? 0x55 : 0xd5);
}

/** The maker's envelope for one piece of sound, inside the connection's own. */
function envelope(sound, number, rate, startedAt, ms) {
  const size = sound.length + 36;
  const head = Buffer.alloc(28);
  head.write("DHAV", 0);
  head[4] = 0xf0;
  head.writeUInt32LE(number, 8);
  head.writeUInt32LE(size, 12);
  head.writeUInt32LE(Math.floor(startedAt / 1000), 16);
  head.writeUInt16LE((startedAt + ms) & 0xffff, 20);
  head[22] = 4;
  head[23] = head.subarray(0, 23).reduce((a, b) => a + b, 0) & 0xff;
  head.set([0x83, 0x01, 0x1a, RATE_CODE[rate]], 24);
  const tail = Buffer.from("dhav\0\0\0\0");
  tail.writeUInt32LE(size, 4);
  const outer = Buffer.from([0x24, 10, 0, 0, 0, 0]); // 10: track 5
  outer.writeUInt32BE(size, 2);
  return Buffer.concat([outer, head, sound, tail]);
}

/** Its requests look like HTTP, but sound and pictures come in between. */
function connect(host, port) {
  const socket = net.connect({ host, port });
  socket.setNoDelay(true);
  let buffer = Buffer.alloc(0);
  let waiting = null;
  let ended = null;
  const end = (code) => {
    ended ??= new CameraError(code);
    socket.destroy();
    waiting?.reject(ended);
    waiting = null;
  };
  socket.on("error", () => end("NO_ANSWER"));
  socket.on("close", () => end("CLOSED"));
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer[0] === 0x24) {
        if (buffer.length < 6) return;
        const size = 6 + buffer.readUInt32BE(2);
        if (size > 8_000_000) return end("CLOSED");
        if (buffer.length < size) return;
        buffer = buffer.subarray(size); // what the camera sees and hears: not needed
        continue;
      }
      const stop = buffer.indexOf("\r\n\r\n");
      if (stop < 0) return;
      const head = buffer.toString("latin1", 0, stop);
      const header = (name) => (head.match(new RegExp(`^${name}:[ \\t]*(.*)$`, "im")) || [])[1]?.trim();
      const size = stop + 4 + (Number(header("private-length")) || Number(header("content-length")) || 0);
      if (buffer.length < size) return;
      const answer = { status: Number((head.match(/^HTTP\/\d\.\d (\d+)/) || [])[1]), header, body: buffer.toString("latin1", stop + 4, size) };
      buffer = buffer.subarray(size);
      waiting?.resolve(answer);
      waiting = null;
    }
  });
  return {
    async ask(text) {
      if (ended) throw ended;
      const timer = setTimeout(() => end("NO_ANSWER"), TIMEOUT_MS);
      try {
        return await new Promise((resolve, reject) => {
          waiting = { resolve, reject };
          socket.write(text);
        });
      } finally {
        clearTimeout(timer);
      }
    },
    send(bytes) {
      if (ended) throw ended;
      socket.write(bytes);
    },
    close: () => end("CLOSED"),
  };
}

/** `Login to …` as in the RTSP login, but here it becomes a one-time word. */
function loginHeaders(challenge, user, password) {
  const nonce = crypto.randomBytes(16).toString("hex");
  const created = new Date().toISOString().slice(0, 19) + "Z";
  const key = md5(`${user}:${challenge.realm}:${password}`).toUpperCase();
  const word = crypto.createHash("sha1").update(nonce + created + key).digest("base64");
  return ['Authorization: WSSE profile="UsernameToken"', `WSSE: UsernameToken Username="${user}", PasswordDigest="${word}", Nonce="${nonce}", Created="${created}"`];
}

/** The samples of a WAV as the site makes them: 16,000 a second, 16 bits, one channel. */
function samplesOf(wav) {
  const data = Buffer.from(wav.subarray(44));
  return new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~1)));
}

/**
 * Resolves as soon as the camera listens, with { done, stop }. The sound is
 * repeated for so many seconds, the last time to its end. Fails with a
 * CameraError: NO_ANSWER, REFUSED (the login), NO_TALK or CLOSED.
 */
async function speak({ host, port = PORT, channel = 0, password, user = "admin", wav, seconds = 0 }) {
  const sound = samplesOf(wav);
  const connection = connect(host, port);
  let kind;
  try {
    let challenge = null;
    let count = 0;
    const play = async (track, more = "", offer = "") => {
      const lines = [
        `PLAY /live/visualtalk.xav?channel=${Number(channel) + 1}&subtype=0&encrypt=3&imagesize=18&audioType=1&trackID=${track}&method=0${more} HTTP/1.1`,
        `Host: ${host}:${port}`, "Connect-Type: P2P", "Connection: keep-alive", `Cseq: ${count++}`, "Speed: 1.000000", "User-Agent: Http Stream Client/1.0",
        ...(challenge ? loginHeaders(challenge, user, password) : []),
        ...(offer ? ["Accpet-Sdp: Private", "Private-Type: application/sdp", `Private-Length: ${offer.length}`] : []), // "Accpet": so the camera knows it
      ];
      return connection.ask(`${lines.join("\r\n")}\r\n\r\n${offer}`);
    };
    const agreed = async (...request) => {
      const answer = await play(...request);
      if (answer.status === 401) throw new CameraError("REFUSED");
      if (answer.status !== 200) throw new CameraError("NO_TALK");
      return answer;
    };
    // First without a login: the answer says how. Then once with it, never more, because cameras lock.
    const first = await play(31, "", OFFER);
    challenge = first.status === 401 ? parseChallenge(first.header("www-authenticate")) : null;
    if (!challenge) throw new CameraError("NO_TALK");
    count = 0;
    kind = wantedSound((await agreed(31, "", OFFER)).body);
    await agreed(6);
    await agreed(64, "&talktype=talk");
  } catch (e) {
    connection.close();
    throw e;
  }

  let stopped = false;
  const run = async () => {
    const startedAt = Date.now();
    const encode = kind.kind === "AAC" ? createAac() : null;
    const every = RATE / kind.rate;
    const size = encode ? BLOCK : 320 * every; // G.711: 20 or 40 ms
    const length = Math.max(1, Math.round((seconds * RATE) / sound.length)) * sound.length;
    try {
      for (let at = 0, number = 0; at < length && !stopped; at += size, number++) {
        const part = Int16Array.from({ length: size }, (_, i) => (at + i < length ? sound[(at + i) % sound.length] : 0));
        const bytes = encode?.(part) ?? Buffer.from(Array.from({ length: 320 }, (_, i) => toG711((part[i * every] + part[i * every + every - 1]) >> 1, kind.kind)));
        const ms = (at / RATE) * 1000;
        connection.send(envelope(bytes, number, kind.rate, startedAt, ms));
        await wait(Math.max(0, startedAt + ms + (size / RATE) * 1000 - AHEAD_MS - Date.now()));
      }
      if (!stopped) await wait(AHEAD_MS + AFTER_MS);
    } finally {
      connection.close();
    }
  };
  return { done: run(), stop: () => void (stopped = true) };
}

module.exports = { speak, wantedSound, toG711 };
