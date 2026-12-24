/**
 * Runs in a hidden window without internet: takes the cameras' video, finds the
 * people in it and turns each into numbers. Knows no names and stores nothing.
 */
import * as ort from "./ort/ort.wasm.min.mjs";
import { createHevcReader } from "./hevc.mjs";
import { frontal, headOf, planes, readFaces, readPeople, sharpness, straighten, unit } from "./vision.mjs";

const { onVideo, onAsk, answer, readModel, seen, report } = window.engine;

const LONG_SIDE = 1280; // larger finds smaller faces, but takes longer
const SMALLEST_FACE = 36; // pixels; below this a face is nobody's in particular
const FACES_AT_ONCE = 12;
const BODIES_AT_ONCE = 2; // the slow model: the others get their turn in the next pictures
const SEAT_SIDE = 416; // a seat is looked at on its own, enlarged
const SEAT_LARGER = 3;
const PAUSE_MS = 250; // leaves the computer free for other work
const MAX_WAITING = 30;
const DAMAGED_MAX = 5; // pictures in a row that could not be read

ort.env.wasm.wasmPaths = new URL("./ort/", import.meta.url).href;
ort.env.wasm.numThreads = window.crossOriginIsolated ? 2 : 1;
ort.env.logLevel = "error";

const models = {};
const canvas = (w, h) => new OffscreenCanvas(w, h);
const pen = (c) => c.getContext("2d", { willReadFrequently: true });

async function run(name, data, dims) {
  const model = models[name];
  return model.run({ [model.inputNames[0]]: new ort.Tensor("float32", data, dims) });
}

async function findFaces(picture, width, height) {
  const scale = Math.min(1, LONG_SIDE / Math.max(width, height));
  // The model wants sides that 32 divides; the rest stays black.
  const w = Math.ceil((width * scale) / 32) * 32;
  const h = Math.ceil((height * scale) / 32) * 32;
  const c = canvas(w, h);
  pen(c).drawImage(picture, 0, 0, width * scale, height * scale);
  const out = await run("face", planes(pen(c).getImageData(0, 0, w, h).data, { bgr: true }), [1, 3, h, w]);
  return readFaces(out, w).map((f) => ({
    score: f.score,
    box: grow(f.box, 1 / scale),
    points: f.points.map(([x, y]) => [x / scale, y / scale]),
  }));
}

const grow = (b, k, dx = 0, dy = 0) => ({ x: (b.x - dx) * k, y: (b.y - dy) * k, w: b.w * k, h: b.h * k });

async function findPeople(picture, width, height) {
  const scale = 416 / Math.max(width, height);
  const dx = Math.round((416 - width * scale) / 2);
  const dy = Math.round((416 - height * scale) / 2);
  const c = canvas(416, 416);
  pen(c).fillRect(0, 0, 416, 416);
  pen(c).drawImage(picture, dx, dy, width * scale, height * scale);
  const input = planes(pen(c).getImageData(0, 0, 416, 416).data, { mean: [103.53, 116.28, 123.675], std: [57.375, 57.12, 58.395] });
  const out = await run("person", input, [1, 3, 416, 416]);
  return readPeople(Object.values(out)).map((p) => ({ score: p.score, box: grow(p.box, 1 / scale, dx, dy) }));
}

async function faceNumbers(picture, points) {
  const c = canvas(112, 112);
  pen(c).setTransform(...straighten(points));
  pen(c).drawImage(picture, 0, 0);
  const { data } = pen(c).getImageData(0, 0, 112, 112);
  const out = await run("faceNumbers", planes(data), [1, 3, 112, 112]);
  return { numbers: unit(Object.values(out)[0].data), sharp: sharpness(data, 112) };
}

async function bodyNumbers(picture, { x, y, w, h }) {
  const c = canvas(128, 256);
  pen(c).drawImage(picture, x, y, w, h, 0, 0, 128, 256);
  const [mean, std] = [[0.485, 0.456, 0.406], [0.229, 0.224, 0.225]].map((list) => list.map((v) => v * 255));
  const out = await run("bodyNumbers", planes(pen(c).getImageData(0, 0, 128, 256).data, { mean, std }), [1, 3, 256, 128]);
  return unit(Object.values(out)[0].data);
}

/** A part of the picture as a small JPEG. */
async function cut(picture, { x, y, w, h }, longest) {
  const k = Math.min(1, longest / Math.max(w, h));
  const c = canvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  pen(c).drawImage(picture, x, y, w, h, 0, 0, c.width, c.height);
  return new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.85 })).arrayBuffer());
}

const holds = (b, [x, y]) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h / 2;
const around = (b, k) => ({ x: b.x - (b.w * (k - 1)) / 2, y: b.y - (b.h * (k - 1)) / 2, w: b.w * k, h: b.h * k });

/** Everybody in one picture. `turn` says whose bodies are looked at this time. */
async function analyse(picture, width, height, turn = 0) {
  const faces = await findFaces(picture, width, height);
  const bodies = await findPeople(picture, width, height);
  const people = bodies.map((b) => ({ ...b, seated: b.box.h < b.box.w * 2 }));

  faces.sort((a, b) => b.box.w - a.box.w);
  for (const [i, face] of faces.entries()) {
    const { box, points } = face;
    face.front = frontal(points);
    face.clear = box.w >= SMALLEST_FACE && i < FACES_AT_ONCE;
    if (face.clear) {
      Object.assign(face, await faceNumbers(picture, points));
      face.crop = await cut(picture, around(box, 1.6), 200);
    }
    const centre = [box.x + box.w / 2, box.y + box.h / 2];
    const owner = people.filter((p) => !p.face && holds(p.box, centre)).sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)[0];
    if (owner) owner.face = face;
    // Behind a desk or too near: only the head is seen.
    else people.push({ score: face.score, box: { x: box.x - box.w, y: box.y - box.h / 2, w: box.w * 3, h: box.h * 4 }, face, seated: true, headOnly: true });
  }

  const whole = people.filter((p) => !p.headOnly && p.box.h >= 80);
  for (let i = 0; i < Math.min(BODIES_AT_ONCE, whole.length); i++) {
    const p = whole[(turn * BODIES_AT_ONCE + i) % whole.length];
    p.body = await bodyNumbers(picture, p.box);
    if (!p.face?.crop) p.crop = await cut(picture, p.box, 240);
  }
  return people;
}

/** One place in the picture, from the camera's full size, as large as the models like it. */
function enlarge(picture, { x, y, w, h }, side, most) {
  const k = Math.min(most, side / Math.max(w, h));
  const c = canvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const p = pen(c);
  p.imageSmoothingQuality = "high";
  p.drawImage(picture, x, y, w, h, 0, 0, c.width, c.height);
  return { c, k };
}

/** A place given in parts of the picture (0 to 1), somewhat larger, but inside of it. */
function place(box, width, height, k = 1) {
  const b = around({ x: box.x * width, y: box.y * height, w: box.w * width, h: box.h * height }, k);
  const [x, y] = [Math.max(0, b.x), Math.max(0, b.y)];
  return { x, y, w: Math.min(width, b.x + b.w) - x, h: Math.min(height, b.y + b.h) - y };
}

/** Who sits there, and where does the head point (attention.js)? */
async function lookAtSeat(picture, width, height, { id, box }) {
  const { c, k } = enlarge(picture, place(box, width, height), SEAT_SIDE, SEAT_LARGER);
  const face = (await findFaces(c, c.width, c.height)).sort((a, b) => b.box.w - a.box.w)[0];
  const present = Boolean(face) || (await findPeople(c, c.width, c.height)).some((p) => p.box.h >= c.height * 0.35);
  return { id, present, face: face ? { ...headOf(face.points), width: Math.round(face.box.w / k) } : null, crop: await cut(picture, place(box, width, height, 1.3), 480) };
}

// ── The cameras' video ────────────────────────────────────────────────────────

const wishes = new Map(); // id -> { everybody: recognise people, seats: [{ id, box }] }
const cameras = new Map(); // id -> { decoder, frame, needKey, turn } or { reader, key, frame, damaged, turn }

function forget(id) {
  const camera = cameras.get(id);
  if (!camera) return;
  cameras.delete(id);
  camera.frame?.close();
  camera.reader?.close();
  if (camera.decoder && camera.decoder.state !== "closed") camera.decoder.close();
}

/** For H.265 this computer has no decoder of its own for. */
async function readSlowly(id) {
  const camera = { frame: null, key: null, damaged: 0, turn: 0 };
  cameras.set(id, camera);
  try {
    camera.reader = await createHevcReader();
    if (cameras.get(id) === camera) report(id, "READY");
    else camera.reader.close();
  } catch (err) {
    if (cameras.get(id) === camera) report(id, "CANNOT_DECODE", String(err?.message ?? err));
  }
}

/** The camera's newest picture stays in camera.frame; true if there is one. */
async function newest(id, camera) {
  if (camera.key && camera.reader) {
    const { key } = camera;
    camera.key = null;
    try {
      const frame = await camera.reader.read(key);
      if (cameras.get(id) !== camera) return frame.close(), false;
      camera.frame?.close();
      camera.frame = frame;
      camera.damaged = 0;
    } catch (err) {
      if (++camera.damaged === DAMAGED_MAX && cameras.get(id) === camera) report(id, "CANNOT_DECODE", String(err?.message ?? err));
    }
  }
  return Boolean(camera.frame);
}

onVideo(async (id, message) => {
  if (message.wishes) return void wishes.set(id, message.wishes);
  if (message.codec) {
    forget(id);
    const config = { codec: message.codec, optimizeForLatency: true };
    if (!(await VideoDecoder.isConfigSupported(config)).supported) return /^h[ev][cv]1/.test(message.codec) ? readSlowly(id) : report(id, "CANNOT_DECODE");
    const camera = { frame: null, needKey: true, turn: 0 };
    camera.decoder = new VideoDecoder({
      output: (frame) => {
        camera.frame?.close(); // only the newest is worth looking at
        camera.frame = frame;
      },
      error: () => report(id, "CANNOT_DECODE"),
    });
    camera.decoder.configure(config);
    cameras.set(id, camera);
    return report(id, "READY");
  }
  if (message.ended) return forget(id);
  const camera = cameras.get(id);
  if (!camera) return;
  if (!camera.decoder) {
    if (message.key) camera.key = message.data; // read when its turn comes
    return;
  }
  if (camera.decoder.state !== "configured") return;
  if (camera.decoder.decodeQueueSize > MAX_WAITING) camera.needKey = true;
  if (camera.needKey && !message.key) return;
  camera.needKey = false;
  camera.decoder.decode(new EncodedVideoChunk({ type: message.key ? "key" : "delta", timestamp: Math.round((message.time * 1000) / 90), data: message.data }));
});

async function look() {
  for (const [id, camera] of [...cameras]) {
    const start = performance.now();
    if (!(await newest(id, camera))) continue;
    const { frame } = camera;
    camera.frame = null;
    const [width, height] = [frame.displayWidth, frame.displayHeight];
    try {
      const { everybody = true, seats = [] } = wishes.get(id) ?? {};
      const people = everybody ? await analyse(frame, width, height, camera.turn++) : [];
      const looks = [];
      for (const seat of seats) looks.push(await lookAtSeat(frame, width, height, seat));
      const picture = await cut(frame, { x: 0, y: 0, w: width, h: height }, 960);
      seen(id, { width, height, people, seats: looks, picture, took: Math.round(performance.now() - start) });
    } finally {
      frame.close();
    }
  }
  setTimeout(look, PAUSE_MS);
}

// ── One photo ─────────────────────────────────────────────────────────────────

/** The camera's next picture in full size, or null. */
async function nextFrame(id) {
  for (let waited = 0; waited < 10_000; waited += 50) {
    const camera = cameras.get(id);
    if (camera && (await newest(id, camera))) return createImageBitmap(camera.frame);
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

let last = Promise.resolve();
onAsk((askId, from) => {
  last = last.then(async () => {
    try {
      if (from.zoom) {
        const part = await nextFrame(from.zoom);
        if (!part) return answer(askId, { error: "NO_PICTURE" });
        const { c } = enlarge(part, place(from.box, part.width, part.height), 1280, 6);
        part.close();
        return answer(askId, { photo: await cut(c, { x: 0, y: 0, w: c.width, h: c.height }, 1280) });
      }
      const photo = typeof from === "number" ? await nextFrame(from) : await createImageBitmap(new Blob([from]));
      if (!photo) return answer(askId, { error: "NO_PICTURE" });
      const { width, height } = photo;
      const people = await analyse(photo, width, height);
      // Saved again: smaller, and without what a phone writes into photos (place, time).
      answer(askId, { width, height, people, photo: await cut(photo, { x: 0, y: 0, w: width, h: height }, 1280) });
      photo.close();
    } catch {
      answer(askId, { error: "BAD_PHOTO" });
    }
  });
});

try {
  for (const name of ["face", "faceNumbers", "person", "bodyNumbers"]) {
    models[name] = await ort.InferenceSession.create(await readModel(name), { executionProviders: ["wasm"] });
  }
  report(null, "READY");
  void look();
} catch (err) {
  report(null, "ENGINE_FAILED", String(err?.message ?? err));
}
