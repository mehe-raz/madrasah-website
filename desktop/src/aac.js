/**
 * Makes AAC of speech: one channel, 16,000 samples a second, the only kind many
 * Imou cameras play (talk.js). Windows' own encoder starts at 44,100.
 * The smallest set of the standard (ISO 14496-3, AAC-LC): long blocks, one
 * loudness step for the whole block and one code table.
 */
const RATE = 16000;
const BLOCK = 1024;
const MAX_BITS = 3000; // a block of 64 ms: about 47 kbit/s
const BANDS = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80, 88, 100, 112, 124, 136, 148, 160, 172, 184, 196, 212, 228, 244, 260, 280, 300, 320, 344, 368,
  396, 424, 456, 492, 532, 572, 616, 664, 716, 772, 832, 896, 960, 1024,
];

// Code table 11 of the standard, for pairs of values 0-16: three hex digits each, and how many bits of them count.
const CODES =
  "00000601903d09c0c61a73903c23df7e67f3ffb7ecffaffe38e0050010080140370420920af1911a51b539e3c03a23cd7d60ae017007009018039040" +
  "08e0a30b81991ac1c13b13963be3ca09d03c01501601a03b0440910a50be1961ae1b93a13913a53d509409a03603803a04108c09b0b00c319e1ab1bc" +
  "39f38f3a93cf0930bf03e03f04304509e0a70b91941a21ba1c33a63a73bb3d409f1a008f08d0900980a60b60c419f1af1bf3993bf3b43c93e70a81b6" +
  "0ab0a40aa0b20c20c51981a41b838c3a43c43c63dd3e80ad3af1920bd0bc18e19719a1a31b138d3983b73d33d13db7dd0b43de1a919b19c1a11aa1ad" +
  "1b338b3b23b83ce3e13e07d27e50b77e31bb1a81a61b01b21b739b39a3ba3b53d67d73e47d87ea0ba7e83a01bd1b438a1c43923aa3b03bc3d77d47dc" +
  "7db7d57f00c17fb3c83a339539d3ac3ae3c53d83e23e67e47e77e07e97f71907f23931be1c03943973ad3c33c13d27da7d97df7eb7f47fa1957f83bd" +
  "39c3ab3a83b33b93d03e33e57e27de7ed7f17f97fc193ffd3dc3b63c73cc3cb3d93da7d37e17ee7ef7f57f6ffcfff19d1c20b50a10960970950990a0" +
  "0a20ac0a90b10b30bb0c018f004";
const LENGTHS =
  "4567889aaabbcbcca54567788999aaaab8655677888999aaaa8766677888999aaaa8877778888999aaaa8877778889999aaaa898888888999aaaaa89" +
  "888888999aaaaaa8a98899999aaaaaab8a9999999aaaaaabb8b999999aaaaababb8ba99a9aaaaabbbbb8baaaaaaaaaabbbbb9ba99aaaaaabbbbbb9ba" +
  "aaaaaaaabbbbbb9caaaaaaabbbbbbcc998888888888888895";
const codeOf = (i) => parseInt(CODES.slice(i * 3, i * 3 + 3), 16);
const TABLE = Array.from(LENGTHS, (l, i) => ({ code: codeOf(i), bits: parseInt(l, 16) }));

const COS = Float64Array.from({ length: 8192 }, (_, i) => Math.cos((2 * Math.PI * i) / 8192));
const WINDOW = Float64Array.from({ length: 2 * BLOCK }, (_, n) => Math.sin((Math.PI / (2 * BLOCK)) * (n + 0.5)));

function mdct(samples) {
  const shaped = samples.map((v, n) => v * WINDOW[n]);
  const out = new Float64Array(BLOCK);
  for (let k = 0; k < BLOCK; k++) {
    const step = 2 * (2 * k + 1);
    let at = (2 * k + 1) * (BLOCK + 1);
    let sum = 0;
    for (let n = 0; n < 2 * BLOCK; n++, at += step) sum += shaped[n] * COS[at & 8191];
    out[k] = 2 * sum;
  }
  return out;
}

function quantize(spectrum, step) {
  const scale = 2 ** ((-3 / 16) * (step - 100));
  return Int32Array.from(spectrum, (v) => Math.sign(v) * Math.floor(Math.abs(v) ** 0.75 * scale + 0.4054));
}

const escapeBits = (v) => 2 * Math.floor(Math.log2(v)) - 3; // for values from 16

function createWriter() {
  const bytes = [];
  let now = 0;
  let used = 0;
  return {
    put(value, bits) {
      for (let i = bits - 1; i >= 0; i--) {
        now = (now << 1) | ((value >> i) & 1);
        if (++used === 8) {
          bytes.push(now);
          now = used = 0;
        }
      }
    },
    end() {
      if (used) bytes.push(now << (8 - used));
      return Buffer.from(bytes);
    },
  };
}

const isSilent = (values, band) => values.subarray(BANDS[band], BANDS[band + 1]).every((v) => v === 0);

/** Bits of the sound itself; null if a value is too large to be written. */
function countBits(values) {
  let bits = 0;
  for (let i = 0; i < BLOCK; i += 2) {
    const a = Math.abs(values[i]);
    const b = Math.abs(values[i + 1]);
    if (a > 8191 || b > 8191) return null;
    bits += TABLE[Math.min(a, 16) * 17 + Math.min(b, 16)].bits + (a > 0) + (b > 0) + (a > 15 ? escapeBits(a) : 0) + (b > 15 ? escapeBits(b) : 0);
  }
  return bits;
}

/** One block in its ADTS envelope. */
function write(values, step) {
  const w = createWriter();
  const bands = BANDS.length - 1;
  w.put(0, 3 + 4); // one channel
  w.put(step, 8);
  w.put(0, 1 + 2 + 1); // long block, sine window
  w.put(bands, 6);
  w.put(0, 1);
  // Which bands are silent (table 0) and which are not (table 11).
  for (let band = 0; band < bands; ) {
    const silent = isSilent(values, band);
    let length = 1;
    while (band + length < bands && isSilent(values, band + length) === silent) length++;
    w.put(silent ? 0 : 11, 4);
    let rest = length;
    for (; rest >= 31; rest -= 31) w.put(31, 5);
    w.put(rest, 5);
    band += length;
  }
  for (let band = 0; band < bands; band++) if (!isSilent(values, band)) w.put(0, 1); // the same loudness step again
  w.put(0, 3);
  for (let band = 0; band < bands; band++) {
    if (isSilent(values, band)) continue;
    for (let i = BANDS[band]; i < BANDS[band + 1]; i += 2) {
      const pair = [values[i], values[i + 1]];
      const { code, bits } = TABLE[Math.min(Math.abs(pair[0]), 16) * 17 + Math.min(Math.abs(pair[1]), 16)];
      w.put(code, bits);
      for (const v of pair) if (v) w.put(v < 0 ? 1 : 0, 1);
      for (const v of pair.map(Math.abs)) {
        if (v < 16) continue;
        const n = Math.floor(Math.log2(v));
        w.put(2 ** (n - 3) - 2, n - 3); // n - 4 ones and a zero
        w.put(v - 2 ** n, n);
      }
    }
  }
  w.put(7, 3);
  const body = w.end();
  const size = body.length + 7;
  const head = Buffer.from([0xff, 0xf1, (1 << 6) | (8 << 2), (1 << 6) | (size >> 11), (size >> 3) & 0xff, ((size & 7) << 5) | 0x1f, 0xfc]);
  return Buffer.concat([head, body]);
}

/** Give it 1024 samples (16-bit numbers) at a time; each call returns one ADTS block, one block late. */
function createAac() {
  const last = new Float64Array(2 * BLOCK);
  return (samples) => {
    last.copyWithin(0, BLOCK);
    for (let i = 0; i < BLOCK; i++) last[BLOCK + i] = samples[i] ?? 0;
    const spectrum = mdct(last);
    // The finest step that still fits.
    let low = 60;
    let high = 255;
    while (low < high) {
      const middle = (low + high) >> 1;
      const bits = countBits(quantize(spectrum, middle));
      if (bits !== null && bits <= MAX_BITS) high = middle;
      else low = middle + 1;
    }
    return write(quantize(spectrum, low), low);
  };
}

module.exports = { createAac, RATE, BLOCK };
