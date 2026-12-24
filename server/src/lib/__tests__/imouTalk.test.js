import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "node:module";
import http from "node:http";
import crypto from "node:crypto";

const require = createRequire(import.meta.url);
const imou = require("../imouCloud.js");
const { speak, hush, _kits } = require("../imouTalk.js");
const { wav } = require("../alarmTones.js");

const SDP = "v=0\r\nm=audio 0 RTP/AVP 8\r\na=control:trackID=5\r\na=rtpmap:8 PCMA/16000\r\na=sendonly\r\n";

/** Imou's side: a WebSocket that answers and keeps what it is sent. */
function talkServer(reply) {
  const got = { paths: [], asked: [], frames: [] };
  const server = http.createServer();
  server.on("upgrade", (req, socket) => {
    got.paths.push(req.url);
    socket.on("error", () => {});
    const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (data) => {
      const body = Buffer.from(data, "latin1");
      const head = body.length < 126 ? Buffer.from([0x82, body.length]) : Buffer.from([0x82, 126, body.length >> 8, body.length & 255]);
      socket.write(Buffer.concat([head, body]));
    };
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 6) return;
        const long = (buffer[1] & 127) === 126;
        const size = long ? buffer.readUInt16BE(2) : buffer[1] & 127;
        const at = long ? 4 : 2;
        if (buffer.length < at + 4 + size) return;
        const mask = buffer.subarray(at, at + 4);
        const body = Buffer.from(buffer.subarray(at + 4, at + 4 + size).map((b, i) => b ^ mask[i % 4]));
        const closing = (buffer[0] & 15) === 8;
        buffer = buffer.subarray(at + 4 + size);
        if (closing) return socket.end();
        if (body[0] === 0x24) got.frames.push(body);
        else {
          got.asked.push(body.toString("latin1"));
          const answer = reply(body.toString("latin1"), got);
          if (answer) send(answer);
          send("$\x0c\0\0\0\x03abc"); // what the camera hears comes in between
        }
      }
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ got, server, host: `127.0.0.1:${server.address().port}` })));
}

describe("speaking through a camera over the internet", () => {
  const account = { appId: "a", appSecret: "s", region: "fk" };
  const sound = wav(Array.from({ length: 8000 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 1000 * i) / 16000)));
  let side;
  let sent;
  let address;
  beforeEach(() => {
    imou._tokens.clear();
    _kits.clear();
    sent = [];
    vi.stubGlobal("fetch", async (url, init) => {
      const name = url.split("/openapi/")[1];
      const { params } = JSON.parse(init.body);
      sent.push([name, params]);
      const data = { accessToken: { accessToken: "At", expireTime: 259000 }, getKitToken: { kitToken: "Kt_1" } }[name];
      return { json: async () => ({ result: data ? { code: "0", data } : address() }) };
    });
  });
  afterEach(() => {
    side?.server.close();
    vi.unstubAllGlobals();
  });
  const start = async (reply, streamType) => {
    side = await talkServer(reply);
    address = () => ({ code: "0", data: { url: `rtsp://${side.host}/token?tid=9&encrypt=3`, streamType } });
  };

  it("asks, gets leave and sends the sound at the speed of speech", async () => {
    await start((q) => `HTTP/1.1 200 OK\r\nCseq: 1\r\nPrivate-Type: application/sdp\r\n\r\n${q.includes("talktype") ? "" : SDP}`, "rtsv");
    const from = Date.now();
    const { done } = await speak(account, "SN", "0", sound, 1, { secure: false });
    await done;
    await vi.waitFor(() => expect(side.got.asked).toHaveLength(3));
    expect(Date.now() - from).toBeGreaterThan(1000);
    expect(sent.map(([name]) => name)).toEqual(["accessToken", "getKitToken", "getEncryptKitStreamUrl"]);
    expect(sent[2][1]).toMatchObject({ kitToken: "Kt_1", deviceId: "SN", businessType: "rtspTalk", talkType: "0" });
    expect(side.got.paths).toEqual(["/httpprivateoverwebsocket"]);
    expect(side.got.asked.map((q) => q.split("\r\n")[0])).toEqual([
      "GET /live/talk.xav?channel=1&subtype=1&encrypt=3&level=1&method=0?sourceId=token?tid=9&encrypt=3 HTTP/1.1",
      "GET /live/talk.xav?channel=1&subtype=1&encrypt=3&level=1&method=0&talktype=talk?sourceId=token?tid=9&encrypt=3 HTTP/1.1",
      "GET /live/talk.xav?channel=1&subtype=1&encrypt=3&level=1&method=3?sourceId=token?tid=9&encrypt=3 HTTP/1.1",
    ]);
    // Half a second, played twice: 13 pieces of 80 ms.
    expect(side.got.frames).toHaveLength(13);
    const frame = side.got.frames[0];
    expect(frame.readUInt32BE(2)).toBe(frame.length - 6);
    expect(frame.toString("latin1", 6, 10) + frame.toString("latin1", frame.length - 8, frame.length - 4)).toBe("DHAVdhav");
    expect(frame.readUInt32LE(18)).toBe(688);
    expect([...frame.subarray(30, 34)]).toEqual([0x83, 1, 14, 2]);
    // The key is kept: the next time it is not asked for again.
    const again = await speak(account, "SN", "0", sound, 60, { secure: false });
    expect(sent.slice(3).map(([name]) => name)).toEqual(["getEncryptKitStreamUrl"]);
    hush(account, "SN", "0");
    await again.done;
  });

  it("knows the older way too, and follows to another address", async () => {
    let moved = false;
    await start((q) => {
      if (q.startsWith("OPTIONS") && !moved) return (moved = true), `RTSP/1.0 302 Moved\r\nCSeq: 1\r\nLocation: rtsp://${side.host}/other\r\n\r\n`;
      return `RTSP/1.0 200 OK\r\nCSeq: 1\r\nSession: 77;timeout=60\r\n\r\n${q.startsWith("DESCRIBE") ? SDP : ""}`;
    }, "rtsp");
    await (await speak(account, "SN", "0", sound, 0.3, { secure: false })).done;
    await vi.waitFor(() => expect(side.got.asked).toHaveLength(6));
    expect(side.got.asked.map((q) => q.split(" RTSP")[0].replace(side.host, "x"))).toEqual([
      "OPTIONS rtsp://x/token?tid=9&encrypt=3", "OPTIONS rtsp://x/other", "DESCRIBE rtsp://x/other", "SETUP rtsp://x/other/trackID=5", "PLAY rtsp://x/other", "TEARDOWN rtsp://x/other",
    ]);
    expect(side.got.asked[4]).toContain("Session: 77\r\n");
    expect(side.got.frames.length).toBeGreaterThan(5);
  });

  it("says why it could not", async () => {
    const trying = () => speak(account, "SN", "0", sound, 1, { secure: false });
    await start(() => "OffLine: TalkBusyLine", "rtsv");
    await expect(trying()).rejects.toMatchObject({ code: "BUSY", status: 502 });
    side.server.close();
    await start(() => "HTTP/1.1 500 Internal Server Error\r\n\r\n", "rtsv");
    await expect(trying()).rejects.toMatchObject({ code: "NO_TALK" });
    address = () => ({ code: "OP1038" });
    await expect(trying()).rejects.toMatchObject({ code: "BUSY" });
    // A key that ran out is asked for once more, not for ever.
    sent = [];
    address = () => ({ code: "OP1023" });
    await expect(trying()).rejects.toMatchObject({ code: "OP1023" });
    expect(sent.map(([name]) => name)).toEqual(["getEncryptKitStreamUrl", "getKitToken", "getEncryptKitStreamUrl"]);
    address = () => ({ code: "0", data: { url: "rtsp://127.0.0.1:1/x", streamType: "rtsv" } });
    await expect(trying()).rejects.toMatchObject({ code: "NO_ANSWER" });
  });
});
