// The sounds of the camera alarms (docs/CAMERA_GUIDE.md): a few made here, and
// the institution's own (table alarm_sounds). All are WAV, 16-bit, one channel.
const db = require("../db");

const RATE = 16000;
const MAX_SECONDS = 20;
const MAX_SOUNDS = 10;

function wav(samples, rate = RATE) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(out.length - 8, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32000), 44 + i * 2));
  return out;
}

const make = (seconds, at) => wav(Array.from({ length: Math.round(seconds * RATE) }, (_, i) => at(i / RATE)));
const wave = (hz, t) => Math.sin(2 * Math.PI * hz * t);
/** One struck note: loud at once, fading away. */
const strike = (hz, t, fade, parts) => (t < 0 ? 0 : parts.reduce((sum, [times, loud]) => sum + loud * wave(hz * times, t) * Math.exp(-t * fade * Math.sqrt(times)), 0));

const TONES = {
  // A hand bell, struck fast.
  bell: () => make(3, (t) => 0.55 * [0, 1, 2, 3, 4, 5, 6, 7].reduce((sum, n) => sum + strike(880, t - n * 0.25, 7, [[1, 0.5], [2.76, 0.4], [5.4, 0.25]]), 0) * Math.min(1, (3 - t) * 4)),
  // Three soft notes.
  chime: () => make(4, (t) => 0.6 * [[0, 659], [0.6, 523], [1.2, 392]].reduce((sum, [at, hz]) => sum + strike(hz, t - at, 1.6, [[1, 0.6], [2, 0.2], [3, 0.08]]), 0) * Math.min(1, (4 - t) * 3)),
  // An alarm clock.
  beep: () => make(2, (t) => (t % 1 < 0.6 && t % 0.2 < 0.12 ? 0.6 * wave(1760, t) : 0)),
  // What a computer plays for "siren"; a camera has its own.
  siren: () => make(4, (t) => 0.8 * Math.sin(2 * Math.PI * (900 * t - (300 * Math.cos(Math.PI * t)) / Math.PI))),
};
const made = new Map();

/** Checks a recording sent by the page. Returns its length in seconds, or null. */
function lengthOf(bytes) {
  if (bytes.length < 46 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 16) !== "WAVEfmt ") return null;
  const plain = bytes.readUInt32LE(16) === 16 && bytes.readUInt16LE(20) === 1 && bytes.readUInt16LE(22) === 1 && bytes.readUInt32LE(24) === RATE && bytes.readUInt16LE(34) === 16;
  if (!plain || bytes.toString("latin1", 36, 40) !== "data") return null;
  const seconds = (bytes.length - 44) / 2 / RATE;
  return seconds <= MAX_SECONDS + 0.1 ? seconds : null;
}

/** "bell", or "s12" for the institution's own number 12; "" is the siren. Null if it is gone. */
async function soundFile(key) {
  const name = key || "siren";
  if (Object.hasOwn(TONES, name)) {
    if (!made.has(name)) made.set(name, TONES[name]());
    return made.get(name);
  }
  const row = await db.get("SELECT data FROM alarm_sounds WHERE id = $1", [Number(name.slice(1))]);
  return row ? Buffer.from(row.data, "base64") : null;
}

module.exports = { TONES, MAX_SOUNDS, lengthOf, soundFile, wav };
