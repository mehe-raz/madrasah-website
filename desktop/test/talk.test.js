const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { speak, wantedSound } = require("../src/talk");
const { toG711 } = require("../src/loud");
const { createLocalCameras, createStore } = require("../src/localCameras");
const { fakeTalk } = require("./fakeTalk");
const { fakeAnswer } = require("./fakeCamera");

const tone = Buffer.concat([Buffer.alloc(44), Buffer.from(Int16Array.from({ length: 8000 }, (_, i) => 12000 * Math.sin(i / 5)).buffer)]); // half a second
const camera = async (options, work) => {
  const fake = fakeTalk(options);
  const port = await fake.listen();
  try {
    return await work({ host: "127.0.0.1", port, password: "SAFE1234", wav: tone }, fake.got);
  } finally {
    fake.server.close();
  }
};

test("speaks the way the Imou app does, at the speed of speech, and says when it is over", () =>
  camera({}, async (to, got) => {
    const started = Date.now();
    await (await speak({ ...to, seconds: 1 })).done;
    assert.ok(Date.now() - started > 1400, "not before the camera has played it all");
    assert.deepEqual(got.asked, ["31", "31 right", "6 right", "64 talk right"]);
    assert.equal(got.sounds.length, Math.ceil(16000 / 1024), "half a second, twice");
    for (const [i, sound] of got.sounds.entries()) {
      const head = got.headers[i];
      assert.equal(sound.readUInt16BE(0), 0xfff1);
      assert.equal(((sound[3] & 3) << 11) | (sound[4] << 3) | (sound[5] >> 5), sound.length);
      assert.equal(head.toString("latin1", 0, 6), "$\nDHAV");
      assert.equal(head.readUInt32LE(2 + 8), i);
      assert.equal(head.readUInt32LE(2 + 12), sound.length + 36);
      assert.equal(head[2 + 23], head.subarray(2, 25).reduce((a, b) => a + b, 0) & 0xff);
      assert.deepEqual([...head.subarray(26, 34)], [0x83, 1, 0x1a, 4, ...Buffer.from("dhav")]);
    }
    assert.ok(got.times.at(-1) - got.times[0] > 600);
  }));

test("sends the older kind of sound to a camera that wants that", async () => {
  await camera({ sound: "PCMA/8000" }, async (to, got) => {
    await (await speak(to)).done;
    assert.equal(got.sounds.length, 13);
    assert.ok(got.sounds.every((s) => s.length === 320));
    assert.equal(got.headers[0][2 + 27], 2);
  });
  assert.deepEqual([0, -1, 32767, -32768, 1000].map((v) => toG711(v, "PCMA")), [0xd5, 0x55, 0xaa, 0x2a, 0xfa]);
  assert.deepEqual([0, 32767, -32768].map((v) => toG711(v, "PCMU")), [0xff, 0x80, 0x00]);
  assert.deepEqual(wantedSound(""), { kind: "AAC", rate: 16000 });
});

test("tries a login once, says what is wrong, and can be stopped", async () => {
  await camera({ code: "OTHER" }, async (to, got) => {
    await assert.rejects(speak(to), { code: "REFUSED" });
    assert.deepEqual(got.asked, ["31", "31 wrong"]);
  });
  await camera({ talk: false }, (to) => assert.rejects(speak(to), { code: "NO_TALK" }));
  await camera({ hangUpAfter: 3 }, async (to) => assert.rejects((await speak(to)).done, { code: "CLOSED" }));
  await camera({}, async (to, got) => {
    const talk = await speak({ ...to, seconds: 60 });
    setTimeout(talk.stop, 200);
    await talk.done;
    assert.ok(got.sounds.length < 10);
  });
});

test("uses the code kept on this computer, and finds a camera that moved", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "talk-")), "codes.bin");
  const store = createStore(file, { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() });
  const answers = fakeAnswer("SNRANGER2");
  const askPort = await answers.listen();
  await camera({}, async ({ port, wav }, got) => {
    const cameras = createLocalCameras({ store, askPort, hosts: ["127.0.0.1"], talkPort: port });
    const request = { deviceId: "SNRANGER2", channel: 0, wav, seconds: 1 };
    assert.equal(await cameras.say(request), "NO_CODE");
    store.set("SNRANGER2", { code: "SAFE1234" });
    assert.equal(await cameras.say(request), "");
    cameras.sayNothing();
    store.set("SNRANGER2", { code: "BAD" });
    assert.equal(await cameras.say(request), "REFUSED");
    assert.equal(store.get("SNRANGER2").refused, undefined, "watching goes on with this code");
    store.set("SNRANGER2", { refused: true });
    assert.equal(await cameras.say(request), "WRONG_CODE");
    assert.equal(got.asked.filter((a) => a.endsWith("wrong")).length, 1);
  });
  answers.socket.close();
});
