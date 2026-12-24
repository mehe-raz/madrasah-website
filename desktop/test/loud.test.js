const test = require("node:test");
const assert = require("node:assert/strict");
const { louder } = require("../src/loud");

const strength = (s) => Math.sqrt(s.reduce((a, v) => a + (v / 32768) ** 2, 0) / s.length);

test("near and far voices come out equally strong, silence stays silent", () => {
  // Words with pauses: the second one spoken eight times softer.
  const word = (i) => Math.sin((2 * Math.PI * 900 * i) / 16000) * Math.abs(Math.sin(i / 900));
  const sound = Int16Array.from({ length: 48000 }, (_, i) => (i < 16000 ? 24000 : i < 32000 ? 0 : 3000) * word(i));
  const out = louder(sound);
  assert.equal(out.length, sound.length);
  assert.ok(out.every((v) => Math.abs(v) <= 0.95 * 32767 + 1));
  const [near, pause, far] = [0, 1, 2].map((n) => strength(out.subarray(n * 16000 + 4000, (n + 1) * 16000)));
  assert.ok(near > 0.4 && far > 0.35, `${near} ${far}`);
  assert.ok(pause < 0.001);
  assert.ok(louder(new Int16Array(100)).every((v) => v === 0));
});
