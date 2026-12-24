/** A camera's talk door for the tests (src/talk.js): asks for the login, says what sound it wants and keeps what it is sent. */
const net = require("net");
const crypto = require("crypto");

function fakeTalk({ serial = "SNRANGER2", code = "SAFE1234", sound = "MPEG4-GENERIC/16000", talk = true, hangUpAfter = Infinity }) {
  const realm = `Login to ${serial}`;
  const got = { asked: [], sounds: [], headers: [], times: [], closed: 0 };
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let noise;
    socket.on("error", () => {});
    socket.on("close", () => (clearInterval(noise), got.closed++));
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer[0] === 0x24) {
          if (buffer.length < 6 || buffer.length < 6 + buffer.readUInt32BE(2)) return;
          const frame = buffer.subarray(6, 6 + buffer.readUInt32BE(2));
          got.headers.push(Buffer.concat([buffer.subarray(0, 2), frame.subarray(0, 28), frame.subarray(-8)]));
          got.sounds.push(Buffer.from(frame.subarray(28, -8)));
          got.times.push(Date.now());
          buffer = buffer.subarray(6 + frame.length);
          if (got.sounds.length >= hangUpAfter) return socket.destroy();
          continue;
        }
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = buffer.toString("latin1", 0, end);
        const size = end + 4 + Number((head.match(/Private-Length: (\d+)/) || [0, 0])[1]);
        if (buffer.length < size) return;
        buffer = buffer.subarray(size);
        const get = (name) => (head.match(new RegExp(`${name}="([^"]*)"`)) || [])[1];
        const key = crypto.createHash("md5").update(`admin:${realm}:${code}`).digest("hex").toUpperCase();
        const right = get("PasswordDigest") === crypto.createHash("sha1").update(get("Nonce") + get("Created") + key).digest("base64");
        got.asked.push(`${(head.match(/trackID=(\d+)/) || [])[1]}${/talktype=talk/.test(head) ? " talk" : ""}${get("PasswordDigest") ? (right ? " right" : " wrong") : ""}`);
        if (!right) {
          socket.write(`HTTP/1.1 401 Unauthorized\r\nCseq: 0\r\nWWW-Authenticate: Digest realm="${realm}",nonce="77"\r\n\r\n`);
        } else if (/trackID=31/.test(head)) {
          const text = `v=0\r\nm=video 0 RTP/AVP 96\r\na=control:trackID=31\r\nm=audio 0 RTP/AVP 97\r\na=control:trackID=6\r\na=rtpmap:97 MPEG4-GENERIC/8000\r\na=recvonly\r\nm=audio 0 RTP/AVP 8\r\na=control:trackID=5\r\na=rtpmap:8 ${sound}\r\na=sendonly\r\n`;
          socket.write(`HTTP/1.1 200 OK\r\nPrivate-Type: application/sdp\r\nPrivate-Length: ${text.length}\r\n\r\n${text}`);
        } else if (/talktype=talk/.test(head) && !talk) socket.write("HTTP/1.1 500 Internal Server Error\r\n\r\n");
        else {
          socket.write("HTTP/1.1 200 OK\r\nCseq: 1\r\n\r\n");
          // The camera goes on sending what it hears, in pieces that fit nothing.
          noise ??= setInterval(() => {
            socket.write(Buffer.from([0x24, 12, 0, 0, 0, 40, 1, 2, 3]));
            socket.write(Buffer.alloc(37));
          }, 15);
        }
      }
    });
  });
  return { server, got, listen: (port = 0) => new Promise((r) => server.listen(port, "127.0.0.1", () => r(server.address().port))) };
}

module.exports = { fakeTalk };
