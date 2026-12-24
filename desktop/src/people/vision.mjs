/**
 * What the models' answers mean, in numbers only (desktop/test/people.test.js).
 * Follows OpenCV's face_detect.cpp / face_recognize.cpp and opencv_zoo's nanodet.py.
 */

const overlap = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
};

/** Of boxes on the same thing, keeps the best. */
export function best(found, limit) {
  const kept = [];
  for (const f of found.sort((a, b) => b.score - a.score)) {
    if (kept.every((k) => overlap(k.box, f.box) < limit)) kept.push(f);
  }
  return kept;
}

const clamp01 = (v) => Math.min(Math.max(v, 0), 1);

/** YuNet: `out` has cls_8, obj_8, bbox_8, kps_8 and the same for 16 and 32. */
export function readFaces(out, width, minScore = 0.7) {
  const found = [];
  for (const stride of [8, 16, 32]) {
    const cls = out[`cls_${stride}`].data;
    const obj = out[`obj_${stride}`].data;
    const bbox = out[`bbox_${stride}`].data;
    const kps = out[`kps_${stride}`].data;
    const cols = width / stride;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(clamp01(cls[i]) * clamp01(obj[i]));
      if (score < minScore) continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const w = Math.exp(bbox[i * 4 + 2]) * stride;
      const h = Math.exp(bbox[i * 4 + 3]) * stride;
      const points = [];
      for (let p = 0; p < 5; p++) points.push([(kps[i * 10 + p * 2] + col) * stride, (kps[i * 10 + p * 2 + 1] + row) * stride]);
      found.push({
        score,
        box: { x: (col + bbox[i * 4]) * stride - w / 2, y: (row + bbox[i * 4 + 1]) * stride - h / 2, w, h },
        points, // the person's right eye, left eye, nose, right and left end of the mouth
      });
    }
  }
  return best(found, 0.3);
}

/** NanoDet on a 416 x 416 picture; only people (class 0) are kept. */
export function readPeople(tensors, minScore = 0.4) {
  const found = [];
  const scores = tensors.filter((t) => t.dims.at(-1) === 80);
  const edges = tensors.filter((t) => t.dims.at(-1) === 32);
  for (const cls of scores) {
    const count = cls.dims.at(-2);
    const dist = edges.find((t) => t.dims.at(-2) === count);
    const cols = Math.sqrt(count);
    const stride = [8, 16, 32, 64].find((s) => Math.floor(416 / s) === cols || Math.ceil(416 / s) === cols);
    for (let i = 0; i < count; i++) {
      const score = cls.data[i * 80];
      if (score < minScore) continue;
      const side = [0, 1, 2, 3].map((s) => {
        let sum = 0;
        let total = 0;
        for (let k = 0; k < 8; k++) {
          const e = Math.exp(dist.data[i * 32 + s * 8 + k]);
          sum += e;
          total += e * k;
        }
        return (total / sum) * stride;
      });
      const cx = (i % cols) * stride + 0.5 * (stride - 1);
      const cy = Math.floor(i / cols) * stride + 0.5 * (stride - 1);
      const x = Math.max(cx - side[0], 0);
      const y = Math.max(cy - side[1], 0);
      found.push({ score, box: { x, y, w: Math.min(cx + side[2], 416) - x, h: Math.min(cy + side[3], 416) - y } });
    }
  }
  return best(found, 0.6);
}

// Where SFace expects eyes, nose and mouth in its 112 x 112 picture.
const FACE_POINTS = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

/** Turn, size and move that bring a face there: a canvas setTransform(). */
export function straighten(points) {
  const mean = (list, i) => list.reduce((sum, p) => sum + p[i], 0) / list.length;
  const [mx, my, tx, ty] = [mean(points, 0), mean(points, 1), mean(FACE_POINTS, 0), mean(FACE_POINTS, 1)];
  let size = 0;
  let a = 0;
  let b = 0;
  points.forEach(([px, py], i) => {
    const [x, y, u, v] = [px - mx, py - my, FACE_POINTS[i][0] - tx, FACE_POINTS[i][1] - ty];
    size += x * x + y * y;
    a += x * u + y * v;
    b += x * v - y * u;
  });
  a /= size;
  b /= size;
  return [a, b, -b, a, tx - (a * mx - b * my), ty - (b * mx + a * my)];
}

/** 0 = from the side, 1 = straight into the camera. */
export function frontal([right, left, nose]) {
  const toRight = Math.hypot(nose[0] - right[0], nose[1] - right[1]);
  const toLeft = Math.hypot(nose[0] - left[0], nose[1] - left[1]);
  return Math.min(toRight, toLeft) / Math.max(toRight, toLeft, 1e-6);
}

/**
 * Where the head points, from the same five points: yaw + is towards the right
 * of the picture (about 0.6 times the tangent of the angle), pitch is where the
 * nose is between the eyes (0) and the mouth (1), smaller when the head is raised.
 * Only the difference to how the same person usually sits means something.
 */
export function headOf([right, left, nose, mouthRight, mouthLeft]) {
  const eye = [left[0] - right[0], left[1] - right[1]];
  const apart = Math.max(Math.hypot(...eye), 1e-6);
  const [ux, uy] = eye.map((v) => v / apart);
  const from = [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2];
  const along = ([x, y]) => (x - from[0]) * ux + (y - from[1]) * uy;
  const down = ([x, y]) => (y - from[1]) * ux - (x - from[0]) * uy;
  const mouth = down([(mouthRight[0] + mouthLeft[0]) / 2, (mouthRight[1] + mouthLeft[1]) / 2]);
  return { yaw: along(nose) / apart, pitch: down(nose) / Math.max(mouth, 1e-6) };
}

/** How much fine detail a square picture has: small and blurred ones have little. */
export function sharpness(rgba, side) {
  const grey = (x, y) => {
    const i = (y * side + x) * 4;
    return (rgba[i] + rgba[i + 1] * 2 + rgba[i + 2]) / 4;
  };
  let sum = 0;
  // Not the corners: that is the wall behind.
  const [from, to] = [Math.round(side * 0.2), Math.round(side * 0.8)];
  for (let y = from; y < to; y++) for (let x = from; x < to; x++) sum += Math.abs(4 * grey(x, y) - grey(x - 1, y) - grey(x + 1, y) - grey(x, y - 1) - grey(x, y + 1));
  return sum / (to - from) ** 2;
}

/** RGBA to the models' order: all of one colour, then the next. */
export function planes(rgba, { bgr = false, mean = [0, 0, 0], std = [1, 1, 1] } = {}) {
  const n = rgba.length / 4;
  const out = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) {
    const from = bgr ? 2 - c : c;
    for (let i = 0; i < n; i++) out[c * n + i] = (rgba[i * 4 + from] - mean[c]) / std[c];
  }
  return out;
}

/** Length 1, so that comparing two lists is one multiplication. */
export function unit(list) {
  const length = Math.hypot(...list) || 1;
  return Array.from(list, (v) => Math.round((v / length) * 1e5) / 1e5);
}
