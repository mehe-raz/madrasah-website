/**
 * Speaks through a camera's own loudspeaker over the internet, by way of Imou:
 * what the talk button of Imou's own web player does, so neither a computer nor
 * a phone near the camera is needed (docs/CAMERA_GUIDE.md).
 * The key is a KitToken (documented: getKitToken); the messages after it are not
 * described anywhere and follow Imou's web player 1.5.0.
 */
const imou = require("./imouCloud");
const { louder, toG711 } = require("./loud");

const TIMEOUT_MS = 8000;
const RATE = 16000; // of our sounds
const PIECE = 640; // bytes: 80 ms at 8,000 a second
const PIECE_MS = 80;
const AHEAD_MS = 300; // sent before its time, so that a slow moment of the internet is not heard
const AFTER_MS = 1000; // the camera plays what it still has
const ALIVE_MS = 20_000;
const KIT_MS = 60 * 60 * 1000; // lasts 2 hours; Imou asks to keep it for one

const FAILED = {
  BUSY: "ক্যামেরায় এখন অন্য কেউ কথা বলছে। একটু পরে আবার চেষ্টা করুন",
  NO_TALK: "Imou এই ক্যামেরায় আওয়াজ পাঠাতে দেয়নি",
  NO_ANSWER: "ক্যামেরা সাড়া দেয়নি, একটু পরে আবার চেষ্টা করুন",
  CLOSED: "ক্যামেরার সঙ্গে সংযোগ মাঝপথে কেটে গেছে",
};
const failure = (code, detail) => new imou.ImouError(code, FAILED[code] + (detail ? ` (${detail})` : ""));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const OFFER = [
  "v=0", "o=- 2208989105 2208989105 IN IP4 0.0.0.0", "s=Media Server", "c=IN IP4 0.0.0.0", "t=0 0",
  "a=control:*", "a=packetization-supported:DH", "a=rtppayload-supported:DH", "a=range:npt=now-",
  "m=audio 0 RTP/AVP 8", "a=control:trackID=5", "a=rtpmap:8 PCMA/16000", "a=sendonly",
  "m=video 0 RTP/AVP 96", "a=control:trackID=7", "a=framerate:15.000000", "a=rtpmap:96 H264/90000", "a=fmtp", "a=sendonly", "",
].join("\r\n");

const kits = new Map(); // camera -> { token, until }

/** Where this camera's talk can be reached for the next moments. A secret, like the video's address. */
async function talkAddress(account, deviceId, channelId) {
  const id = `${account.appId}/${deviceId}/${channelId}`;
  for (let fresh = false; ; fresh = true) {
    if (fresh || !(kits.get(id)?.until > Date.now())) {
      const { kitToken } = await imou.call(account, "getKitToken", { deviceId, channelId, type: "0" });
      kits.set(id, { token: kitToken, until: Date.now() + KIT_MS });
    }
    try {
      return await imou.post(account, "getEncryptKitStreamUrl", {
        kitToken: kits.get(id).token, deviceId, channelId, streamId: 1, businessType: "rtspTalk", talkType: "0", rtsvEnable: true, nvrLinkFlag: true,
      });
    } catch (e) {
      if (e.code === "OP1038") throw failure("BUSY");
      if (e.code === "DV1026") throw failure("NO_TALK", e.code);
      if (e.code !== "OP1023" || fresh) throw e; // OP1023: the key is no longer valid
    }
  }
}

/** Requests and answers over a WebSocket; what the camera itself sends is not needed. */
async function connect(address) {
  const socket = new WebSocket(address);
  socket.binaryType = "arraybuffer";
  let waiting = null;
  let ended = null;
  let opened = false;
  const end = (error) => {
    if (ended) return; // closing brings its own events
    ended = error;
    waiting?.reject(ended);
    waiting = null;
    socket.close();
  };
  const answer = (start) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => end(failure("NO_ANSWER")), TIMEOUT_MS);
      const settle = (fn) => (value) => (clearTimeout(timer), fn(value));
      waiting = { resolve: settle(resolve), reject: settle(reject) };
      if (ended) return waiting.reject(ended);
      start();
    });
  socket.onclose = socket.onerror = () => end(failure(opened ? "CLOSED" : "NO_ANSWER"));
  socket.onmessage = ({ data }) => {
    const text = typeof data === "string" ? data : Buffer.from(data).toString("latin1");
    if (text.startsWith("$")) return;
    const [, off] = text.match(/(?:OffLine: ?|Notify: )(\w+)/) || [];
    if (off) return end(off === "TalkBusyLine" ? failure("BUSY") : failure("CLOSED", off));
    const status = Number((text.match(/^(?:HTTP|RTSP)\/\d\.\d (\d+)/) || [])[1]);
    if (!status) return;
    const header = (name) => (text.match(new RegExp(`^${name}:[ \\t]*(.*?)\\r?$`, "im")) || [])[1];
    waiting?.resolve({ status, header, text });
    waiting = null;
  };
  await answer(() => (socket.onopen = () => ((opened = true), waiting?.resolve(), (waiting = null))));
  const send = (bytes) => {
    if (ended) throw ended;
    socket.send(bytes);
  };
  return { ask: (text) => answer(() => socket.send(Buffer.from(text, "latin1"))), send, close: () => end(failure("CLOSED")) };
}

const agreed = ({ status }) => {
  if (status === 401 || status >= 400) throw failure("NO_TALK", status);
};

/** The newer way. Returns what keeps the connection alive. */
async function open(link, url, channelId) {
  const { host, encrypt, source } = url;
  let count = 1;
  const request = (method, more, body) =>
    [
      `GET /live/talk.xav?channel=${Number(channelId) + 1}&subtype=1&encrypt=${encrypt}&level=1&method=${method}${more}${source ? `?sourceId=${source}` : ""} HTTP/1.1`,
      ...(body ? ["Accept-Sdp: Private"] : []),
      "Connection: keep-alive", `Cseq: ${count++}`, `Host: ${host.split(":")[0]}:8086`,
      ...(body ? ["User-Agent: Http Stream Client/1.0", "Range: npt=0.000000-", `Private-Length: ${body.length}`, "Private-Type: application/sdp"] : []),
      "", body,
    ].join("\r\n");
  for (const more of ["", "&talktype=talk"]) {
    const answer = await link.ask(request(0, more, OFFER));
    if (answer.status === 302) return answer;
    agreed(answer);
  }
  return { alive: () => request(2, "", ""), bye: () => request(3, "", "") };
}

/** The older way, for cameras for which Imou gives that. */
async function openRtsp(link, url) {
  let count = 1;
  let session = "";
  const request = (method, to = url.whole, more = []) => [`${method} ${to} RTSP/1.0`, `CSeq: ${count++}`, ...(session ? [`Session: ${session}`] : []), ...more, "", ""].join("\r\n");
  const ask = async (...what) => {
    const answer = await link.ask(request(...what));
    if (answer.status !== 302) agreed(answer);
    session ||= answer.header("Session")?.split(";")[0] ?? "";
    return answer;
  };
  const first = await ask("OPTIONS");
  if (first.status === 302) return first;
  const about = await ask("DESCRIBE", url.whole, ["Require: www.onvif.org/ver20/backchannel"]);
  if (about.status === 302) return about;
  for (const [, track] of about.text.matchAll(/a=control:trackID=(\d+)/g)) {
    await ask("SETUP", `${url.whole}/trackID=${track}`, [`Transport: DH/AVP/TCP;unicast;interleaved=${2 * track}-${2 * track + 1}`]);
  }
  await ask("PLAY");
  return { alive: () => request("GET_PARAMETER"), bye: () => request("TEARDOWN") };
}

/** The maker's envelope for one piece of sound: G.711, 8,000 a second. */
function envelope(sound, number, now, ms) {
  const size = sound.length + 48;
  const out = Buffer.alloc(6 + size);
  out.set([0x24, 10]); // 10: track 5
  out.writeUInt32BE(size, 2);
  const head = out.subarray(6);
  head.write("DHAV");
  head.set([0xf0, 0, 1, 0], 4);
  head.writeUInt32LE(number, 8);
  head.writeUInt32LE(size, 12);
  const t = new Date(now + 6 * 60 * 60 * 1000); // Bangladesh
  head.writeUInt32LE((((t.getUTCFullYear() - 2000) << 26) | ((t.getUTCMonth() + 1) << 22) | (t.getUTCDate() << 17) | (t.getUTCHours() << 12) | (t.getUTCMinutes() << 6) | t.getUTCSeconds()) >>> 0, 16);
  head.writeUInt16LE(ms & 0xffff, 20);
  head[22] = 16;
  head[23] = head.subarray(0, 23).reduce((a, b) => a + b, 0) & 0xff;
  head.set([0x83, 1, 14, 2, 0x96, 1, 0, 0, 0x88], 24);
  let sum = 0;
  for (let i = 0; i < sound.length; i++) sum = (sum + (sound[i] << ((i % 4) * 8))) | 0;
  head.writeInt32LE(sum, 33);
  sound.copy(head, 40);
  head.write("dhav", 40 + sound.length);
  head.writeUInt32LE(size, 44 + sound.length);
  return out;
}

const parse = (whole) => {
  const [host, source = ""] = whole.replace("rtsp://", "").split("/");
  return { whole, host, source, encrypt: (whole.match(/[?&]encrypt=(\d+)/) || [])[1] ?? "3" };
};

const talking = new Map(); // camera -> the talk going on, so that "stop" finds it

/**
 * Resolves as soon as the camera listens, with { done }: the sound is repeated
 * for so many seconds, the last time to its end. wav: 16,000 a second, 16 bits,
 * one channel. secure: false only in tests.
 */
async function speak(account, deviceId, channelId, wav, seconds, { secure = true } = {}) {
  const id = `${account.appId}/${deviceId}/${channelId}`;
  hush(account, deviceId, channelId);
  const mine = { stopped: false };
  talking.set(id, mine);
  const data = Buffer.from(wav.subarray(44));
  const loud = louder(new Int16Array(data.buffer, data.byteOffset, data.length >> 1));
  const sound = Buffer.from(Array.from({ length: loud.length >> 1 }, (_, i) => toG711((loud[2 * i] + loud[2 * i + 1]) >> 1, "PCMA")));

  const { url: whole, streamType } = await talkAddress(account, deviceId, channelId);
  if (!/^rtsp:\/\//.test(whole || "")) throw failure("NO_TALK");
  let url = parse(whole);
  let link;
  let talk;
  try {
    for (let moves = 0; ; moves++) {
      const newer = streamType === "rtsv";
      link = await connect(`${secure ? "wss" : "ws"}://${url.host}${newer ? "/httpprivateoverwebsocket" : ""}`);
      talk = await (newer ? open(link, url, channelId) : openRtsp(link, url));
      if (talk.status !== 302) break;
      link.close();
      const next = talk.text.match(/rtsp:\/\/\S+/)?.[0];
      if (!next || moves === 2) throw failure("NO_TALK", 302);
      url = parse(next);
    }
  } catch (e) {
    link?.close();
    if (talking.get(id) === mine) talking.delete(id);
    throw e;
  }

  const run = async () => {
    const startedAt = Date.now();
    const length = Math.max(1, Math.round((seconds * RATE) / loud.length)) * sound.length;
    let aliveAt = startedAt;
    try {
      for (let at = 0, number = 245; at < length && !mine.stopped; at += PIECE, number++) {
        const part = Buffer.from(Array.from({ length: PIECE }, (_, i) => (at + i < length ? sound[(at + i) % sound.length] : 0xd5)));
        const ms = (at / PIECE) * PIECE_MS;
        link.send(envelope(part, number, startedAt + ms, ms));
        if (Date.now() - aliveAt > ALIVE_MS) {
          aliveAt = Date.now();
          link.send(Buffer.from(talk.alive(), "latin1"));
        }
        await wait(Math.max(0, startedAt + ms + PIECE_MS - AHEAD_MS - Date.now()));
      }
      if (!mine.stopped) await wait(AHEAD_MS + AFTER_MS);
      link.send(Buffer.from(talk.bye(), "latin1"));
    } finally {
      link.close();
      if (talking.get(id) === mine) talking.delete(id);
    }
  };
  return { done: run() };
}

/** "Stop" pressed by a person. */
function hush(account, deviceId, channelId) {
  const now = talking.get(`${account.appId}/${deviceId}/${channelId}`);
  if (now) now.stopped = true;
}

module.exports = { speak, hush, _kits: kits };
