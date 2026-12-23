/** A camera for the tests: RTSP with a digest login, sending the given pictures (arrays of NAL units) again and again. */
const dgram = require("dgram");
const net = require("net");
const crypto = require("crypto");

const md5 = (t) => crypto.createHash("md5").update(t).digest("hex");

function rtp(payload, sequence, time, marker) {
  const head = Buffer.alloc(12);
  head[0] = 0x80;
  head[1] = 96 | (marker ? 0x80 : 0);
  head.writeUInt16BE(sequence & 0xffff, 2);
  head.writeUInt32BE(time >>> 0, 4);
  const packet = Buffer.concat([head, payload]);
  const frame = Buffer.from([0x24, 0, 0, 0]);
  frame.writeUInt16BE(packet.length, 2);
  return Buffer.concat([frame, packet]);
}

/** Splits one NAL unit the way cameras do (FU-A / FU). */
function pieces(nal, codec, size = 1300) {
  if (nal.length <= size) return [nal];
  const h264 = codec === "H264";
  const head = h264 ? 1 : 2;
  const type = h264 ? nal[0] & 0x1f : (nal[0] >> 1) & 0x3f;
  const out = [];
  for (let at = head; at < nal.length; at += size) {
    const flags = (at === head ? 0x80 : 0) | (at + size >= nal.length ? 0x40 : 0);
    const start = h264 ? [(nal[0] & 0xe0) | 28, flags | type] : [(nal[0] & 0x81) | (49 << 1), nal[1], flags | type];
    out.push(Buffer.concat([Buffer.from(start), nal.subarray(at, at + size)]));
  }
  return out;
}

function fakeCamera({ serial = "SNRANGER2", code = "SAFE1234", codec = "H264", sprop = "", pictures, fps = 15, algorithm = "digest" }) {
  const log = [];
  const server = net.createServer((socket) => {
    let text = "";
    let timer;
    socket.on("error", () => {});
    socket.on("close", () => clearInterval(timer));
    socket.on("data", (chunk) => {
      text += chunk.toString("latin1");
      let end;
      while ((end = text.indexOf("\r\n\r\n")) >= 0) {
        const lines = text.slice(0, end).split("\r\n");
        text = text.slice(end + 4);
        const [method, uri] = lines[0].split(" ");
        const header = (n) => (lines.find((l) => l.toLowerCase().startsWith(n + ":")) || "").slice(n.length + 1).trim();
        const reply = (status, extra = [], body = "") =>
          socket.write(
            [`RTSP/1.0 ${status}`, `CSeq: ${header("cseq")}`, ...extra, ...(body ? [`Content-Length: ${Buffer.byteLength(body)}`] : []), "", ""].join("\r\n") + body
          );
        const login = header("authorization");
        const get = (n) => (login.match(new RegExp(`${n}="([^"]*)"`)) || [])[1];
        const right =
          login && get("response") === md5(`${md5(`admin:Login to ${serial}:${code}`)}:${get("nonce")}:${md5(`${method}:${get("uri")}`)}`);
        log.push({ method, uri, login: Boolean(login), right });
        if (method === "OPTIONS") {
          reply("200 OK", ["Public: OPTIONS, DESCRIBE, SETUP, PLAY"]);
        } else if (!right) {
          reply("401 Unauthorized", [
            algorithm === "basic" ? 'WWW-Authenticate: Basic realm="cam"' : `WWW-Authenticate: Digest realm="Login to ${serial}", nonce="abc123"`,
          ]);
        } else if (method === "DESCRIBE") {
          const sdp = `v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=Media\r\nt=0 0\r\nm=video 0 RTP/AVP 96\r\na=control:trackID=0\r\na=rtpmap:96 ${codec}/90000\r\na=fmtp:96 packetization-mode=1;${sprop}\r\na=recvonly\r\nm=audio 0 RTP/AVP 97\r\na=control:trackID=1\r\na=rtpmap:97 MPEG4-GENERIC/16000\r\n`;
          reply("200 OK", [`Content-Base: ${uri}/`, "Content-Type: application/sdp"], sdp);
        } else if (method === "SETUP") {
          reply("200 OK", ["Session: 77;timeout=60", "Transport: RTP/AVP/TCP;unicast;interleaved=0-1"]);
        } else if (method === "PLAY") {
          reply("200 OK", ["Session: 77"]);
          let n = 0;
          let sequence = 65530; // passes 65535 at once
          timer = setInterval(() => {
            const nals = pictures[n % pictures.length];
            const time = 1000 + n++ * Math.round(90000 / fps);
            const all = nals.flatMap((nal) => pieces(nal, codec));
            socket.write(Buffer.concat(all.map((p, i) => rtp(p, sequence++, time, i === all.length - 1))));
          }, 1000 / fps);
        } else reply("200 OK", ["Session: 77"]);
      }
    });
  });
  return { server, log, listen: (port = 0, host = "127.0.0.1") => new Promise((r) => server.listen(port, host, () => r(server.address().port))) };
}

/** Answers "who is there?" like an Imou camera. */
function fakeAnswer(serial, port = 0) {
  const socket = dgram.createSocket("udp4");
  socket.on("message", (question, from) => {
    if (!question.includes("DHDiscover.search")) return;
    const text = JSON.stringify({ method: "client.notifyDevInfo", params: { deviceInfo: { SerialNo: serial } } });
    socket.send(Buffer.concat([question.subarray(0, 32), Buffer.from(text)]), from.port, from.address);
  });
  return { socket, listen: () => new Promise((r) => socket.bind(port, "127.0.0.1", () => r(socket.address().port))) };
}

module.exports = { fakeCamera, fakeAnswer };
