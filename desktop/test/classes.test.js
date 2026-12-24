const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createLesson } = require("../src/people/attention");
const { createClasses } = require("../src/people/classes");
const { lessonOf } = require("../src/alarms");

const locked = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from("L" + s), decryptString: (b) => b.toString().slice(1) };
const box = (i) => ({ x: i * 0.2, y: 0.4, w: 0.15, h: 0.3 });
const seats = ["a", "b", "c", "d", "e"].map((id, i) => ({ id, box: box(i), usual: null }));
const book = { yaw: 0.05, pitch: 0.6, width: 90 };
const turned = (yaw) => ({ ...book, yaw });
const look = (id, face = book, present = true) => ({ id, present, face, crop: Buffer.from(id) });

/** One look a second; who(second) gives the faces that are not reading. */
function run(lesson, from, to, other = () => ({})) {
  const found = [];
  for (let s = from; s < to; s++) found.push(...lesson.add(seats.map(({ id }) => other(s)[id] ?? look(id)), s * 1000));
  return found;
}
const study = () => createLesson({ kind: "study", seats, minSeconds: 20, lateMinutes: 2 }, 0);
const brief = (e) => [e.seat, e.kind, e.from / 1000, e.to / 1000, e.sure];

test("finds only long and clear looking away", () => {
  const lesson = study();
  const found = run(lesson, 0, 300, (s) => ({
    a: s >= 100 && s < 140 && s !== 120 ? look("a", turned(0.9)) : undefined, // one short look back
    b: s >= 100 && s < 110 ? look("b", turned(-0.9)) : undefined, // a moment
    c: s >= 200 && s < 240 ? look("c", null) : undefined, // the face cannot be seen
  }));
  assert.deepEqual(found.map(brief), [["a", "away", 100, 139, true]]);
  assert.ok(found[0].frames.length > 20 && found[0].frames.length <= 40);
  assert.equal(found[0].frames[0].t, 95_000, "from a little before");
  const sums = lesson.sums();
  assert.ok(Math.abs(sums[0].seconds.away - 39) <= 1 && sums[2].seconds.unclear >= 40 && sums[2].seconds.away === 0);
});

test("what may have a good reason is left to the teacher", () => {
  const found = run(study(), 0, 400, (s) => ({
    a: s >= 100 && s < 130 ? look("a", { ...book, pitch: 0.2 }) : undefined, // remembering?
    b: s >= 150 && s < 200 ? look("b", null, false) : undefined, // at the teacher's?
    c: s >= 250 && s < 280 ? look("c", turned(0.8)) : undefined,
    d: s >= 250 && s < 280 ? look("d", turned(-0.8)) : undefined, // to each other
    e: s >= 300 && s < 330 ? look("e", { ...turned(0.9), width: 28 }) : undefined, // a small face
  }));
  assert.deepEqual(found.map((e) => [e.seat, e.kind, e.sure, e.with]), [["a", "up", false, null], ["b", "gone", false, null], ["c", "talk", false, "d"], ["d", "talk", false, "c"], ["e", "away", false, null]]);
});

test("everybody turned to the teacher, absent children and a class that ends are nobody's fault", () => {
  const all = Object.fromEntries(seats.map(({ id }) => [id, look(id, turned(0.8))]));
  const none = Object.fromEntries(seats.map(({ id }) => [id, look(id, null, false)]));
  assert.deepEqual(run(study(), 0, 400, (s) => (s >= 100 && s < 160 ? all : s >= 250 ? none : {})), []);
  assert.deepEqual(run(study(), 0, 200, () => ({ e: look("e", null, false) })), []);
  // The camera was away: two short ones do not become a long one.
  const lesson = study();
  const away = { a: look("a", turned(0.9)) };
  assert.deepEqual([...run(lesson, 0, 105, (s) => (s >= 100 ? away : {})), ...run(lesson, 150, 200, (s) => (s < 155 ? away : {}))], []);
});

test("somebody who always sits turned is measured by their own way", () => {
  const lesson = study();
  const own = (s) => ({ a: look("a", turned(s >= 100 && s < 130 ? 0.05 : 0.7)) });
  assert.deepEqual(run(lesson, 0, 160, own).map(brief), [["a", "away", 100, 129, true]]);
  const told = study();
  run(told, 0, 10, () => ({ a: look("a", turned(0.7)) }));
  assert.equal(Object.keys(told.reading(10_000)).length, 5);
  assert.equal(run(told, 10, 60, () => ({ a: look("a", turned(0.7)) })).length, 0);
  assert.equal(told.states()[0].state, "book");
});

const wake = (sat) => createLesson({ kind: "wake", seats, minSeconds: 20, lateMinutes: 2 }, 0, sat);

test("who came to their seat how long after the call", () => {
  const lesson = wake();
  const came = { a: 60, b: 300, c: 700, d: Infinity, e: 90 };
  const absent = (s) => Object.fromEntries(seats.filter(({ id }) => s < came[id] && !(id === "d" && s === 200)).map(({ id }) => [id, look(id, null, false)])); // d's seat: somebody walks past
  const found = [...run(lesson, 0, 900, absent), ...lesson.end(900_000)];
  assert.deepEqual(found.map((e) => [e.seat, e.to / 1000, e.never, e.sure]), [["b", 300, false, true], ["c", 700, false, true], ["d", 900, true, false]]);
  assert.deepEqual(lesson.sums().map((s) => s.satAfter), [60, 300, 700, null, 90]);

  // The camera came on late: they may have sat there for long.
  const late = wake();
  assert.deepEqual(run(late, 400, 410).map((e) => e.sure), [false, false, false, false, false]);
  assert.ok(late.sums().every((s) => s.unsure));
  assert.deepEqual(run(wake({ a: 1, b: 1, c: 1, d: 1, e: 1 }), 400, 410), [], "counted before a restart");
  const holiday = wake();
  run(holiday, 0, 900, () => Object.fromEntries(seats.map(({ id }) => [id, look(id, null, false)])));
  assert.deepEqual(holiday.end(900_000), [], "nobody came at all");
});

test("an alarm says what is collected, wherever it rings", () => {
  const at = (iso) => Date.parse(iso + "+06:00");
  const alarm = { id: 4, name: "ফজর", atTime: "04:30", days: "4", playOn: "cloud", active: true, collect: "both", collectMinutes: 45, collectCameraId: 3, skipHolidays: true };
  const lesson = lessonOf(alarm, [], at("2026-12-24T10:00")); // a Thursday
  assert.deepEqual([lesson.title, lesson.kinds, lesson.cameraId, lesson.start, lesson.end], ["04:30 ফজর", ["wake", "study"], 3, at("2026-12-24T04:30"), at("2026-12-24T05:15")]);
  assert.equal(lessonOf(alarm, [], at("2026-12-25T10:00")), null);
  assert.equal(lessonOf(alarm, ["2026-12-24"], at("2026-12-24T10:00")), null);
  for (const no of [{ collect: "" }, { collectCameraId: 0 }, { active: false }, { pauseFrom: "2026-12-24" }]) assert.equal(lessonOf({ ...alarm, ...no }, [], at("2026-12-24T10:00")), null);
});

test("keeps a child's times locked, asks about doubts, forgets", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "classes-"));
  const T0 = Date.parse("2026-12-24T04:30:00+06:00");
  let time = T0 - 1000;
  const lesson = { id: 4, title: "04:30", kinds: ["wake", "study"], cameraId: 3, start: T0, end: T0 + 900_000 };
  const open = () => createClasses(folder, locked, () => [lesson], () => time);
  let classes = open();
  const camera = { id: 3, name: "Hifz", deviceId: "SN", channel: "0" };
  const who = (i) => ({ kind: "student", refId: i, name: `S${i}`, group: "" });
  const room = { camera, minSeconds: 20, lateMinutes: 2, permission: true, seats: [0, 1, 2, 3, 4].map((i) => ({ box: box(i), who: who(i) })) };
  assert.throws(() => classes.saveRoom({ ...room, permission: false }, "Admin"), /NO_PERMISSION/);
  classes.saveRoom(room, "Admin");
  assert.deepEqual(classes.due(), [], "not yet");
  time = T0;
  const ids = classes.due()[0].seats.map((s) => s.id);
  const go = (from, to, other = () => ({})) => {
    for (let s = from; s < to; s++) {
      time = T0 + s * 1000;
      classes.seen(3, ids.map((id, i) => ({ ...(other(s)[i] ?? look("x")), id })));
    }
  };
  go(0, 200, (s) => (s < 150 ? { 0: look("x", null, false) } : {})); // the first comes after 150 seconds
  classes.stop(); // the program is closed and opened again
  classes = open();
  classes.due();
  go(210, 700, (s) => ({ 1: s >= 400 && s < 440 ? look("x", turned(0.9)) : undefined, 2: s >= 500 && s < 540 ? look("x", { ...book, pitch: 0.2 }) : undefined }));
  let view = classes.overview();
  assert.deepEqual(view.waiting.map((e) => [e.who.name, e.kind, e.sure, e.clip > 0]), [["S2", "up", false, true], ["S1", "away", true, true], ["S0", "late", true, true]]);
  assert.equal(JSON.stringify(view).includes("usual"), false);

  const report = (i) => classes.report(`student ${i}`);
  assert.equal(report(2).events.length, 0, "a doubt counts only after a yes");
  assert.deepEqual([report(1).events.length, report(0).days.find((d) => d.kind === "wake").satAfter], [1, 150]);
  const [doubt, sure] = view.waiting;
  assert.match(classes.clip(doubt.id)[0].photo, /^data:image\/jpeg;base64,/);
  classes.judge(doubt.id, true, "T");
  classes.judge(sure.id, false, "T");
  assert.deepEqual([report(2).events.length, report(1).events.length, classes.clip(sure.id)], [1, 0, []]);
  assert.deepEqual(classes.overview().score, { up: [1, 0], away: [0, 1] });

  time = lesson.end;
  assert.deepEqual(classes.due(), []);
  assert.ok(report(1).days.some((d) => d.seconds?.away >= 38 && d.seconds.book > 300));
  assert.equal(report(1).days.filter((d) => d.kind === "wake").length, 1, "once, also after a restart");

  assert.ok(fs.readFileSync(path.join(folder, "classes.bin")).toString().startsWith("L"));
  classes.forget("student 0");
  assert.equal(fs.readFileSync(path.join(folder, "classes.bin")).toString().includes("S0"), false);
  time += 31 * 86_400_000;
  classes.forgetOld();
  assert.equal(fs.readdirSync(folder).filter((f) => f.endsWith(".clip")).length, 0);
  assert.equal(report(2).events.length, 1, "the times stay longer than the pictures");
  time += 91 * 86_400_000;
  classes.forgetOld();
  assert.deepEqual(report(2), { events: [], days: [] });
});

test("where a head points, from five points of a face", async () => {
  const { headOf } = await import("../src/people/vision.mjs");
  // A head turned by `deg`, seen by a camera that is tilted by `tilt`.
  const face = (deg, tilt = 0) => {
    const [a, k] = [(deg * Math.PI) / 180, (tilt * Math.PI) / 180];
    const put = ([x, y, z]) => {
      const [u, v] = [x * Math.cos(a) + z * Math.sin(a), y];
      return [200 + 100 * (u * Math.cos(k) - v * Math.sin(k)), 200 + 100 * (u * Math.sin(k) + v * Math.cos(k))];
    };
    return [[-0.5, 0, 0], [0.5, 0, 0], [0, 0.55, 0.6], [-0.4, 1, 0], [0.4, 1, 0]].map(put);
  };
  assert.ok(Math.abs(headOf(face(0)).yaw) < 1e-9 && Math.abs(headOf(face(0)).pitch - 0.55) < 1e-9);
  assert.ok(headOf(face(30)).yaw > 0.33 && headOf(face(-30)).yaw < -0.33 && headOf(face(10)).yaw < 0.2);
  assert.ok(Math.abs(headOf(face(30, 20)).yaw - headOf(face(30)).yaw) < 1e-9, "the head may lean");
});

test("a room may have its own limit for turning", () => {
  const found = (turnedBy, limit) => run(createLesson({ kind: "study", seats, minSeconds: 20, lateMinutes: 2, turned: limit }, 0), 0, 200, (s) => ({ a: s >= 100 && s < 140 ? look("a", turned(0.05 + turnedBy)) : undefined })).map((e) => e.sure);
  assert.deepEqual([found(0.3, 0.25), found(0.3, 0.35), found(0.4, 0.25), found(0.4, 0.5)], [[false], [], [true], []]);
});
