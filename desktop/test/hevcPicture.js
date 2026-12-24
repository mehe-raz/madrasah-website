/**
 * An H.265 key picture for the tests, uncompressed (PCM blocks of 32 x 32), so
 * that no encoder is needed.
 */
function bits() {
  const out = [];
  let left = 0;
  const u = (n, v) => {
    for (let i = n - 1; i >= 0; i--) {
      if (!left) {
        out.push(0);
        left = 8;
      }
      out[out.length - 1] |= ((v >>> i) & 1) << --left;
    }
  };
  const ue = (...values) => {
    for (const v of values) {
      const n = 31 - Math.clz32(v + 1);
      u(n, 0);
      u(n + 1, v + 1);
    }
  };
  /** The closing 1, and zeros up to a whole byte. */
  const end = () => {
    u(1, 1);
    left = 0;
  };
  /** What follows starts at a whole byte. */
  const align = () => (left = 0);
  return { out, u, ue, end, align };
}

function nal(type, body) {
  const out = [type << 1, 1];
  let zeros = 0;
  for (const b of body) {
    if (zeros >= 2 && b <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(b);
    zeros = b ? 0 : zeros + 1;
  }
  return Buffer.from(out);
}

// The standard's table 9-52, the row for each state of a context.
const LPS =
  "128,176,208,240,128,167,197,227,128,158,187,216,123,150,178,205,116,142,169,195,111,135,160,185,105,128,152,175,100,122,144,166,95,116,137,158,90,110,130,150,85,104,123,142,81,99,117,135,77,94,111,128,73,89,105,122,69,85,100,116,66,80,95,110,62,76,90,104,59,72,86,99,56,69,81,94,53,65,77,89,51,62,73,85,48,59,69,80,46,56,66,76,43,53,63,72,41,50,59,69,39,48,56,65,37,45,54,62,35,43,51,59,33,41,48,56,32,39,46,53,30,37,43,50,29,35,41,48,27,33,39,45,26,31,37,43,24,30,35,41,23,28,33,39,22,27,32,37,21,26,30,35,20,24,29,33,19,23,27,31,18,22,26,30,17,21,25,28,16,20,23,27,15,19,22,25,14,18,21,24,14,17,20,23,13,16,19,22,12,15,18,21,12,14,17,20,11,14,16,19,11,13,15,18,10,12,15,17,10,12,14,16,9,11,13,15,9,11,12,14,8,10,12,14,8,9,11,13,7,9,11,12,7,9,10,12,7,8,10,11,6,8,9,11,6,7,9,10,6,7,8,9"
    .split(",")
    .map(Number);

/** The standard's arithmetic coder (9.3.4), as far as PCM blocks need it. */
function arithmetic({ u }) {
  let low, range, first, outstanding;
  const start = () => ([low, range, first, outstanding] = [0, 510, true, 0]);
  const put = (b) => {
    if (first) first = false;
    else u(1, b);
    for (; outstanding; outstanding--) u(1, 1 - b);
  };
  const renormalise = () => {
    for (; range < 256; range *= 2, low *= 2) {
      if (low < 256) put(0);
      else if (low >= 512) {
        low -= 512;
        put(1);
      } else {
        low -= 256;
        outstanding++;
      }
    }
  };
  start();
  return {
    start,
    /** The likelier value of a context in this state. */
    likely(state) {
      range -= LPS[state * 4 + ((range >> 6) & 3)];
      renormalise();
    },
    /** A 1 also writes out all that is left. */
    terminate(b) {
      range -= 2;
      if (b) {
        low += range;
        range = 2;
      }
      renormalise();
      if (b) {
        put((low >> 9) & 1);
        u(2, ((low >> 7) & 3) | 1);
      }
    },
  };
}

const profile = ({ u }) => {
  u(8, 1); // Main
  u(32, 0x60000000);
  u(4, 0b1001);
  u(32, 0);
  u(12, 0);
  u(8, 153);
};

/** [VPS, SPS, PPS, picture] of a canvas' RGBA pixels; both sides multiples of 32. */
function hevcPicture(rgba, width, height) {
  const vps = bits();
  vps.u(4, 0);
  vps.u(2, 3);
  vps.u(6, 0);
  vps.u(3, 0);
  vps.u(1, 1);
  vps.u(16, 0xffff);
  profile(vps);
  vps.u(1, 1);
  vps.ue(0, 0, 0);
  vps.u(6, 0);
  vps.ue(0);
  vps.u(2, 0);
  vps.end();

  const sps = bits();
  sps.u(7, 0);
  sps.u(1, 1);
  profile(sps);
  sps.ue(0, 1, width, height);
  sps.u(1, 0);
  sps.ue(0, 0, 4);
  sps.u(1, 1);
  sps.ue(0, 0, 0);
  sps.ue(2, 0, 0, 3, 0, 0); // blocks of 32, transforms of 4 to 32
  sps.u(3, 0);
  sps.u(1, 1); // PCM: 8 bits, blocks of 32
  sps.u(8, 0x77);
  sps.ue(2, 0);
  sps.u(1, 1);
  sps.ue(0);
  sps.u(5, 0);
  sps.end();

  const pps = bits();
  pps.ue(0, 0);
  pps.u(7, 0);
  pps.ue(0, 0, 0);
  pps.u(3, 0);
  pps.ue(0, 0);
  pps.u(7, 0);
  pps.u(3, 0b101); // no smoothing between blocks
  pps.u(2, 0);
  pps.ue(0);
  pps.u(2, 0);
  pps.end();

  const s = bits();
  s.u(2, 0b10);
  s.ue(0, 2, 0);
  s.end();
  const coder = arithmetic(s);
  const luma = (x, y) => {
    const i = (y * width + x) * 4;
    return Math.round(16 + 0.1826 * rgba[i] + 0.6142 * rgba[i + 1] + 0.062 * rgba[i + 2]);
  };
  const chroma = (x, y, r, g, b) => {
    const i = (y * width + x) * 4;
    return Math.round(128 + r * rgba[i] + g * rgba[i + 1] + b * rgba[i + 2]);
  };
  let state = 0;
  for (let y = 0; y < height; y += 32)
    for (let x = 0; x < width; x += 32) {
      coder.likely(state); // one undivided block
      state = Math.min(state + 1, 62);
      coder.terminate(1); // PCM
      s.align();
      for (let j = 0; j < 32; j++) for (let i = 0; i < 32; i++) s.out.push(luma(x + i, y + j));
      for (const k of [[-0.1006, -0.3386, 0.4392], [0.4392, -0.3989, -0.0403]]) for (let j = 0; j < 32; j += 2) for (let i = 0; i < 32; i += 2) s.out.push(chroma(x + i, y + j, ...k));
      coder.start();
      coder.terminate(y + 32 >= height && x + 32 >= width ? 1 : 0);
    }
  return [nal(32, vps.out), nal(33, sps.out), nal(34, pps.out), nal(19, s.out)];
}

module.exports = { hevcPicture };
