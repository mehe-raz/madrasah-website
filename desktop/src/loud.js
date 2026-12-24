/**
 * Makes a sound as loud as a camera's small loudspeaker can play it. A recording
 * whose highest peak is at the top is still quiet on the whole: speech is mostly
 * far below its peaks. So the soft parts are raised, the peaks rounded off, and
 * the deep tones, which such a speaker cannot play anyway, leave their room.
 * The server has a copy (server/src/lib/loud.js), made by `npm run sync:roles`.
 */
const RATE = 16000;
const LEVEL = 0.5; // what every part is brought to before the rounding
const MOST = 30; // times; more would only raise the noise of the room
const SILENCE = 0.004; // below this nobody speaks
const TOP = 0.95;

/** One filter (Audio EQ Cookbook): "highpass", or "peaking" with a gain in dB. */
function filter(samples, type, frequency, q, gain = 0) {
  const w = (2 * Math.PI * frequency) / RATE;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const A = 10 ** (gain / 40);
  const [b0, b1, b2, a0, a1, a2] =
    type === "highpass"
      ? [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha]
      : [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  return samples.map((x) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    return y;
  });
}

/** 16-bit samples in, 16-bit samples out, of the same length. */
function louder(samples) {
  let sound = Float64Array.from(samples, (v) => v / 32768);
  sound = filter(sound, "highpass", 300, 0.7);
  sound = filter(sound, "peaking", 2500, 0.8, 6); // where small speakers and ears are best
  // How loud it is around each moment: rises at once, falls slowly, seen 5 ms ahead.
  const ahead = RATE / 200;
  const fall = Math.exp(-1 / (RATE * 0.08));
  let around = 0;
  const loudness = sound.map((_, i) => (around = Math.max(Math.abs(sound[i + ahead] ?? 0), around * fall)));
  let gain = 1;
  let peak = 0;
  const out = sound.map((v, i) => {
    const wanted = loudness[i] < SILENCE ? 1 : Math.min(MOST, (2 * LEVEL) / loudness[i]);
    gain += (wanted - gain) * (wanted < gain ? 0.05 : 0.002);
    const y = Math.tanh(1.8 * v * gain);
    peak = Math.max(peak, Math.abs(y));
    return y;
  });
  return Int16Array.from(out, (v) => Math.round((v / (peak || 1)) * TOP * 32767));
}

/** One sample as the telephone's G.711 has it: PCMA or PCMU. */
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

module.exports = { louder, toG711 };
