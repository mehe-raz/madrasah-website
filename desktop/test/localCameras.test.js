const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { identify, watch, digestHeader } = require("../src/rtsp");
const { createLocalCameras, createStore, neighbours, askSerial, pick } = require("../src/localCameras");
const { fakeCamera, fakeAnswer } = require("./fakeCamera");

const START = Buffer.from([0, 0, 0, 1]);
const joined = (nals) => Buffer.concat(nals.flatMap((n) => [START, n]));
const h264 = {
  sps: Buffer.from("674d001fe900", "hex"),
  pps: Buffer.from("68ce3880", "hex"),
  key: Buffer.concat([Buffer.from([0x65]), crypto.randomBytes(5000)]),
  next: Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(200)]),
};
const h265 = {
  vps: Buffer.from("40010c01", "hex"),
  sps: Buffer.from("42010101", "hex"),
  pps: Buffer.from("4401c172", "hex"),
  key: Buffer.concat([Buffer.from([19 << 1, 1]), crypto.randomBytes(5000)]),
  next: Buffer.concat([Buffer.from([1 << 1, 1]), crypto.randomBytes(200)]),
};

/** The first few pictures, then stops. */
async function see(options, count = 3) {
  const seen = [];
  let done;
  const enough = new Promise((r) => (done = r));
  const session = await watch(options, (p) => {
    seen.push(p);
    if (seen.length === count) done();
  });
  await enough;
  session.close();
  return { seen, codec: session.codec };
}

test("the login answer is the one in the standard (RFC 2617)", () => {
  const c = { realm: "testrealm@host.com", nonce: "dcd98b7102dd2f0e8b11d0f600bfb0c093", qop: "", opaque: "" };
  const ha = (t) => crypto.createHash("md5").update(t).digest("hex");
  const expected = ha(`${ha("Mufasa:testrealm@host.com:Circle Of Life")}:${c.nonce}:${ha("GET:/dir/index.html")}`);
  assert.match(digestHeader(c, "GET", "/dir/index.html", "Mufasa", "Circle Of Life"), new RegExp(`response="${expected}"`));
});

test("H.264: every picture arrives whole", async () => {
  const sprop = `sprop-parameter-sets=${h264.sps.toString("base64")},${h264.pps.toString("base64")}`;
  const camera = fakeCamera({ sprop, pictures: [[h264.key], [h264.next]], fps: 100 });
  const port = await camera.listen();
  const { seen, codec } = await see({ host: "127.0.0.1", port, password: "SAFE1234" });
  assert.equal(codec, "avc1.4d001f");
  assert.deepEqual(seen.map((p) => p.key), [true, false, true]);
  assert.ok(seen[0].data.equals(joined([h264.sps, h264.pps, h264.key])));
  assert.ok(seen[1].data.equals(joined([h264.next])));
  camera.server.close();
});

test("H.265: every picture arrives whole", async () => {
  const pictures = [[h265.vps, h265.sps, h265.pps, h265.key], [h265.next]];
  const camera = fakeCamera({ codec: "H265", pictures, fps: 100 });
  const port = await camera.listen();
  const { seen, codec } = await see({ host: "127.0.0.1", port, password: "SAFE1234", quality: "sd" });
  assert.match(codec, /^hev1/);
  assert.ok(seen[0].data.equals(joined(pictures[0])));
  assert.ok(seen[1].data.equals(joined(pictures[1])));
  assert.match(camera.log.at(-1).uri + camera.log[0].uri, /channel=1&subtype=1/);
  camera.server.close();
});

test("a wrong code is tried once only, and never sent readable", async () => {
  const camera = fakeCamera({ pictures: [[h264.key]] });
  const port = await camera.listen();
  await assert.rejects(watch({ host: "127.0.0.1", port, password: "nope" }, () => {}), { code: "WRONG_CODE" });
  assert.equal(camera.log.filter((l) => l.login).length, 1);
  camera.server.close();

  const basic = fakeCamera({ pictures: [[h264.key]], algorithm: "basic" });
  const basicPort = await basic.listen();
  await assert.rejects(watch({ host: "127.0.0.1", port: basicPort, password: "SAFE1234" }, () => {}));
  assert.equal(basic.log.filter((l) => l.login).length, 0);
  basic.server.close();
});

test("finds the right camera by its serial number", async () => {
  const camera = fakeCamera({ pictures: [[h264.key]] });
  const port = await camera.listen();
  assert.equal(await identify("127.0.0.1", port), "Login to SNRANGER2");
  camera.server.close();
  assert.equal(await identify("127.0.0.1", port), null);

  const two = [{ host: "a", realm: "Login to 6C01AAAAAAAAAAA" }, { host: "b", realm: "Login to 6C01BBBBBBBBBBB" }];
  assert.equal(pick(two, "6c01bbbbbbbbbbb"), "b");
  assert.equal(pick(two, "OTHER"), null);
  assert.equal(pick([two[0]], "OTHER"), null);
  assert.equal(pick([{ host: "c", realm: "RTSP Server" }], "OTHER"), "c");
});

test("a camera that hides its serial number at the login is found by asking", async () => {
  // Real Imou cameras (IPC-K2E) say 16 made-up characters there.
  const hidden = [{ host: "a", realm: "Login to 6F5D0123456789AB" }, { host: "b", realm: "Login to 8D8D0123456789AB" }];
  assert.equal(pick(hidden, "6C01TESTCAMERA1"), null);
  assert.equal(pick([hidden[0]], "6C01TESTCAMERA1"), "a");

  const answer = fakeAnswer("6C01TESTCAMERA1");
  const port = await answer.listen();
  assert.equal(await askSerial("6c01testcamera1", { hosts: ["127.0.0.1"], port }), "127.0.0.1");
  assert.equal(await askSerial("6C01OTHERSERIAL", { hosts: ["127.0.0.1"], port }), null);
  answer.socket.close();
});

test("looks only at the home network", () => {
  const near = neighbours({
    wifi: [{ family: "IPv4", internal: false, address: "192.168.0.7" }, { family: "IPv6", internal: false, address: "fe80::1" }],
    lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    public: [{ family: "IPv4", internal: false, address: "103.4.5.6" }],
  });
  assert.equal(near.length, 253);
  assert.ok(near.every((a) => a.startsWith("192.168.0.") && a !== "192.168.0.7"));
});

test("from finding to watching, with the code kept encrypted", async () => {
  const camera = fakeCamera({ serial: "6C01TESTCAMERA1", pictures: [[h264.sps, h264.pps, h264.key]], fps: 50 });
  const port = await camera.listen();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cam-")), "codes.bin");
  const flip = (b) => Buffer.from(b.map((x) => x ^ 0x5a));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => flip(Buffer.from(s)),
    decryptString: (b) => flip(b).toString(),
  };
  const cameras = createLocalCameras({ store: createStore(file, safeStorage), port, askPort: port, hosts: ["127.0.0.1"] });
  assert.deepEqual(await cameras.find("6C01TESTCAMERA1"), { here: true, ready: false, saved: false });
  assert.deepEqual(await cameras.find("6C01OTHERSERIAL"), { here: false, ready: false, saved: false });

  cameras.saveCode("6C01TESTCAMERA1", "wrong");
  assert.deepEqual(await cameras.open({ deviceId: "6C01TESTCAMERA1", channel: 0, quality: "hd" }, () => {}), { error: "WRONG_CODE" });
  assert.deepEqual(await cameras.find("6C01TESTCAMERA1"), { here: true, ready: false, saved: true }, "asks for the code again");
  const tries = camera.log.filter((l) => l.login).length;
  assert.deepEqual(await cameras.open({ deviceId: "6C01TESTCAMERA1", channel: 0, quality: "hd" }, () => {}), { error: "WRONG_CODE" });
  assert.equal(camera.log.filter((l) => l.login).length, tries, "not sent to the camera again");
  cameras.retryCode("6C01TESTCAMERA1");
  assert.equal((await cameras.find("6C01TESTCAMERA1")).ready, true, "the code was kept");

  cameras.saveCode("6C01TESTCAMERA1", "SAFE1234");
  assert.ok(!fs.readFileSync(file).includes("SAFE1234"));
  const got = [];
  const opened = await cameras.open({ deviceId: "6C01TESTCAMERA1", channel: 0, quality: "hd" }, (id, m) => got.push([id, m]));
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(got.length > 2 && got[0][0] === opened.id && got[0][1].key);
  camera.server.close();
  cameras.closeAll();
});

test("a code outlives an update, a crash and a damaged file", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "codes-")), "camera-codes.bin");
  const lock = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from("L" + s), decryptString: (b) => b.toString().slice(1) };
  const store = createStore(file, lock);
  store.set("A", { code: "ONE" });
  store.set("A", { host: "192.168.0.5" });
  const written = fs.statSync(file).mtimeMs;
  store.set("A", { host: "192.168.0.5" });
  assert.equal(fs.statSync(file).mtimeMs, written, "nothing new, nothing written");
  fs.writeFileSync(file, ""); // the program was ended while writing
  const again = createStore(file, lock);
  assert.equal(again.get("A").code, "ONE");
  again.set("B", { host: "192.168.0.6" });
  assert.equal(createStore(file, lock).get("A").code, "ONE", "the other camera's code is still there");
});
