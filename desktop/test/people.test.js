const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { decide, createTracks, learnHeight, stance, like } = require("../src/people/match");
const { createPeopleStore } = require("../src/people/store");
const { createRecognition } = require("../src/people");
const { createDesk } = require("../src/people/desk");
const { createStore } = require("../src/localCameras");
const { fakeCamera, fakeAnswer } = require("./fakeCamera");

/** Three numbers of length 1: `a` like the first person, `b` like the second. */
const face = (a, b) => [a, b, Math.sqrt(1 - a * a - b * b)];
const look = (...ab) => ({ numbers: face(...ab) });
const person = (id, a, b, more) => ({ id, name: id, faces: [face(a, b)], bodies: [], heightCm: null, ...more });
const A = person("A", 1, 0);
const B = person("B", 0, 1);
const locked = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from("L" + s), decryptString: (b) => b.toString().slice(1) };
const newFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), "people-"));

test("names only a clear match", () => {
  const seen = (looks, more) => ({ looks, body: null, height: null, ...more });
  assert.equal(decide(seen([look(0.7, 0.1), look(0.6, 0.1)]), [A, B]).level, "sure");
  assert.equal(decide(seen([look(0.7, 0.1)]), [A, B]).level, "maybe", "one look is not enough");
  assert.equal(decide(seen([look(0.4, 0.1), look(0.4, 0.1)]), [A, B]).level, "maybe");
  assert.equal(decide(seen([look(0.3, 0.1), look(0.3, 0.1)]), [A, B]), null, "a stranger");
  assert.equal(decide(seen([look(0.6, 0.58), look(0.6, 0.58)]), [A, B]), null, "fits two people");
  assert.equal(decide(seen([look(0.9, 0)]), []), null);
});

test("clothes and height help, but never name a stranger", () => {
  const dressed = [person("A", 1, 0, { bodies: [face(1, 0)], heightCm: 170 }), B];
  const looks = [look(0.48, 0.1), look(0.48, 0.1)];
  assert.equal(decide({ looks, body: null, height: null }, dressed).level, "maybe");
  assert.equal(decide({ looks, body: face(0.9, 0), height: 169 }, dressed).level, "sure");
  assert.equal(decide({ looks: [look(0.52, 0), look(0.52, 0)], body: null, height: 140 }, dressed).level, "maybe", "much too small");
  assert.equal(decide({ looks: [look(0.1, 0.1)], body: face(0.95, 0), height: 170 }, dressed), null, "same clothes, another face");
  assert.deepEqual([decide({ looks: [], body: face(0.95, 0), height: null }, dressed)].map((d) => [d.id, d.level, d.by])[0], ["A", "maybe", "body"]);
  const uniform = [person("A", 1, 0, { bodies: [face(0.99, 0)] }), person("B", 0, 1, { bodies: [face(0.98, 0)] })];
  assert.equal(decide({ looks: [], body: face(0.95, 0), height: null }, uniform), null, "everybody wears the same");
});

test("keeps a name while the head is down, and gives it to one person only", () => {
  const tracks = createTracks();
  const at = (x, numbers) => ({ box: { x, y: 0, w: 100, h: 200 }, face: numbers && { numbers, box: { w: 60 }, front: 1, score: 0.9 } });
  tracks.see([at(0, face(0.8, 0))], [A, B], 0);
  assert.equal(tracks.see([at(5, face(0.8, 0))], [A, B], 1000)[0].who.level, "sure");
  assert.equal(tracks.see([at(10)], [A, B], 2000)[0].who.id, "A", "face not seen this time");
  assert.equal(tracks.see([at(10)], [A, B], 20_000)[0].who, null, "somebody else, much later");

  const two = createTracks();
  two.see([at(0, face(0.8, 0)), at(500, face(0.6, 0))], [A, B], 0);
  assert.deepEqual(two.see([at(0, face(0.8, 0)), at(500, face(0.6, 0))], [A, B], 500).map((r) => r.who?.id), ["A", undefined]);
});

test("someone walking keeps their looks although the pictures are seconds apart", () => {
  const tracks = createTracks();
  const at = (x, numbers) => ({ box: { x, y: 0, w: 100, h: 200 }, face: { numbers, box: { w: 60 }, front: 1, score: 0.9 } });
  tracks.see([at(0, face(0.8, 0))], [A, B], 0);
  assert.equal(tracks.see([at(900, face(0.8, 0))], [A, B], 3000)[0].who.level, "sure");
  assert.equal(tracks.see([at(0, face(0, 0.8))], [A, B], 6000)[0].who.level, "maybe", "another face starts anew");
});

test("learns how tall people look, unless the camera was turned", () => {
  const tall = (cm, foot) => ({ cm, foot, tall: cm * (0.002 + 0.002 * foot) });
  const samples = [tall(170, 0.6), tall(150, 0.9), tall(170, 0.8), tall(150, 0.7), tall(160, 0.95), tall(160, 0.65)];
  assert.equal(learnHeight(samples)(tall(165, 0.75)), 165);
  assert.equal(learnHeight(samples.slice(0, 3)), null, "too few");
  assert.equal(learnHeight([...samples, { cm: 170, foot: 0.6, tall: 0.9 }, { cm: 150, foot: 0.9, tall: 0.1 }]), null);
  assert.equal(stance({ box: { x: 0, y: 100, w: 90, h: 400 }, seated: true }, 720), null);
  assert.equal(stance({ box: { x: 0, y: 330, w: 90, h: 390 } }, 720), null, "feet outside the picture");
});

const student = { kind: "student", refId: 7, name: "Test", group: "Class 1", heightCm: 150, permission: true };
const found = (personId, more) => ({ personId, camera: { id: 1, name: "Gate" }, level: "sure", by: "face", face: 0.6, total: 0.6, crop: Buffer.from("crop"), numbers: face(0.9, 0), body: null, stance: null, ...more });

test("keeps people locked, only with permission, and forgets them wholly", () => {
  const folder = newFolder();
  const store = createPeopleStore(folder, locked);
  assert.throws(() => store.save({ ...student, permission: false }, "Admin"), /NO_PERMISSION/);
  const id = store.save(student, "Admin");
  assert.throws(() => store.save(student, "Admin"), /ALREADY_THERE/);
  const photo = store.addPhoto(id, { photo: Buffer.from("jpeg"), face: face(1, 0), body: face(0, 1) });
  assert.equal(store.photo(id, photo).toString(), "jpeg");
  assert.equal(JSON.stringify(store.list()).includes("numbers"), false, "the page gets no numbers");

  const again = createPeopleStore(folder, locked);
  assert.equal(again.known()[0].faces.length, 1);
  again.wait(found(id));
  again.remove(id);
  assert.deepEqual([again.list(), again.waiting(), fs.readdirSync(folder)], [[], [], ["people.bin"]]);
  assert.throws(() => createPeopleStore(newFolder(), { ...locked, isEncryptionAvailable: () => false }).save(student, "Admin"), /NO_LOCK/);

  fs.writeFileSync(path.join(folder, "people.bin"), "Lbroken");
  assert.throws(() => createPeopleStore(folder, locked).save(student, "Admin"), "an unreadable file is not overwritten");
  assert.equal(fs.readFileSync(path.join(folder, "people.bin"), "utf8"), "Lbroken");
});

test("learns only what a teacher confirmed", () => {
  let time = Date.parse("2026-12-24T06:00:00");
  const store = createPeopleStore(newFolder(), locked, () => time);
  const [a, b] = [store.save(student, "Admin"), store.save({ ...student, refId: 8 }, "Admin")];
  store.wait(found(a, { total: 0.6 }));
  assert.equal(store.wait(found(a, { total: 0.5 })), false, "a worse look changes nothing");
  store.wait(found(a, { total: 0.7 }));
  assert.equal(store.waiting().length, 1);
  assert.equal(JSON.stringify(store.waiting()).includes("numbers"), false);
  assert.equal(store.known()[0].faces.length, 0);
  store.answer(store.waiting()[0].id, a);
  assert.equal(store.known()[0].faces.length, 1);

  store.wait(found(a));
  store.answer(store.waiting()[0].id, b); // it was the other one
  store.wait(found(a, { level: "maybe" }));
  store.answer(store.waiting()[0].id, null); // nobody we know
  assert.deepEqual(store.known().map((p) => p.faces.length), [1, 1]);
  assert.deepEqual(store.score(), { sure: [1, 1], maybe: [0, 1] });

  for (let i = 0; i < 15; i++) {
    store.wait(found(a, { numbers: face(1 - i / 20, 0) }));
    store.answer(store.waiting()[0].id, a);
  }
  assert.equal(store.known()[0].faces.length, 10);
  store.wait(found(a));
  store.wears(a, face(1, 0));
  assert.equal(store.known()[0].bodies.length, 1);
  time += 8 * 86_400_000;
  assert.equal(store.waiting().length, 0, "nobody looked for a week");
  assert.equal(store.known()[0].bodies.length, 0, "yesterday's clothes");
});

test("numbers for people without a name: when in doubt, a new one", () => {
  const { chooseGroup, placeFor, sameClothes } = require("../src/people/groups");
  const looks = [face(0.9, 0), face(0.9, 0.1), face(0.88, 0)];
  const groups = [{ id: "1", faces: [face(1, 0)] }, { id: "2", faces: [face(0, 1)] }];
  assert.equal(chooseGroup(looks.slice(0, 2), groups, new Set()), null, "seen too shortly");
  assert.equal(chooseGroup(looks, groups, new Set()).id, "1");
  assert.equal(chooseGroup(looks, groups, new Set(["1"])).id, "new", "person 1 is standing next to them");
  assert.equal(chooseGroup(looks, [...groups, { id: "3", faces: [face(0.98, 0)] }], new Set()).id, "new", "two fit");
  assert.equal(chooseGroup([face(0.4, 0), face(0.4, 0), face(0.4, 0)], groups, new Set()).id, "new");

  const kept = (a, b, quality) => ({ numbers: face(a, b), quality });
  assert.equal(placeFor([], kept(1, 0, 1)), "add");
  assert.equal(placeFor([kept(1, 0, 10)], kept(0.95, 0, 11)), null, "the same side again");
  assert.equal(placeFor([kept(0.6, 0, 10), kept(1, 0, 10)], kept(0.95, 0, 20)), 1, "a clearer picture of that side");
  assert.equal(placeFor([kept(1, 0, 10)], kept(0.6, 0, 1)), "add", "a new side");
  assert.equal(placeFor([kept(1, 0, 10)], kept(0.1, 0, 99)), null, "somebody else");
  const full = [kept(1, 0, 5), kept(0.99, 0, 3), ...Array.from({ length: 8 }, (_, i) => kept(Math.cos(i / 2 + 0.6), Math.sin(i / 2 + 0.6) * 0.9, 9))];
  assert.equal(placeFor(full, { numbers: [0.6, 0, -0.8], quality: 9 }), 1, "all places taken: the worse of two alike goes");

  // Clothes: only a question, and none where many wear the same.
  const dressed = (id, a, b, more) => ({ id, day: "d", bodies: [face(a, b)], beside: [], ...more });
  const fits = (n, v = 0.3) => Array.from({ length: n }, () => Array(n).fill(v));
  assert.deepEqual(sameClothes([dressed("1", 1, 0), dressed("2", 0.95, 0), dressed("3", 0, 1)], fits(3)), [[1], [0], []]);
  assert.deepEqual(sameClothes([dressed("1", 1, 0, { beside: ["2"] }), dressed("2", 1, 0)], fits(2)), [[], []], "both in one picture");
  assert.deepEqual(sameClothes([dressed("1", 1, 0), dressed("2", 1, 0)], fits(2, 0.05)), [[], []], "clearly another face");
  assert.deepEqual(sameClothes(["1", "2", "3", "4"].map((id) => dressed(id, 1, 0)), fits(4)), [[], [], [], []], "a uniform");
});

test("a day of numbers, sorted by a teacher", () => {
  let time = Date.parse("2026-12-24T08:00:00");
  const folder = newFolder();
  const store = createPeopleStore(folder, locked, () => time);
  assert.equal(store.collecting(), null);
  store.setCollecting(true, "Admin");
  assert.equal(store.collecting().by, "Admin");
  const camera = { id: 1, name: "Class" };
  const side = (a, b, crop) => ({ numbers: face(a, b), crop: Buffer.from(crop) });
  const [one, two, three] = [store.newGroup(camera), store.newGroup(camera), store.newGroup(camera)];
  store.addSide(one, side(1, 0, "front"));
  store.addSide(one, side(0.99, 0, "again"));
  store.addSide(one, side(0.6, 0, "left"));
  store.addSide(two, side(0.7, 0.1, "right"));
  store.addSide(three, side(0, 1, "other"));
  let list = store.groups();
  assert.deepEqual(list.map((g) => [g.number, g.faces.length]), [[1, 2], [2, 1], [3, 1]]);
  assert.equal(JSON.stringify(list).includes("numbers"), false);
  assert.deepEqual(list[0].same.map((s) => s.number), [2]);
  assert.deepEqual(store.groupPhotos(one).map((p) => p.photo.toString()), ["front", "left"]);

  store.joinGroups(one, two);
  const faces = store.groups()[0].faces;
  assert.throws(() => store.nameGroup(one, "x", faces), /NO_PERSON/);
  const person = store.save({ kind: "other", refId: null, name: "Rahim", group: "", heightCm: null, permission: true }, "Teacher");
  store.nameGroup(one, person, [faces[0], faces[2]]); // the middle one was somebody else
  assert.equal(store.known()[0].faces.length, 2);
  assert.equal(store.photo(person, faces[2]).toString(), "right");
  assert.equal(fs.existsSync(path.join(folder, faces[1] + ".photo")), false, "the wrong picture is gone");
  assert.equal(store.addSide(one, side(1, 0, "late")), false, "named meanwhile");
  assert.equal(store.missed(), 0);

  // After a restart; a picture without an owner goes.
  store.removeGroup(three);
  const four = store.newGroup(camera);
  store.addSide(four, side(0.5, 0.1, "missed"));
  store.setCollecting(true, "Admin");
  fs.writeFileSync(path.join(folder, "orphan.photo"), "Lx");
  const again = createPeopleStore(folder, locked, () => time);
  assert.equal(again.groups()[0].number, 4);
  assert.equal(again.groups()[0].known.name, "Rahim");
  assert.equal(fs.existsSync(path.join(folder, "orphan.photo")), false);
  again.joinGroups(four, four);
  time += 1000;
  const five = again.newGroup(camera);
  again.addSide(five, side(0.5, 0.2, "missed too"));
  again.nameGroup(five, person, again.groups()[1].faces);
  assert.equal(again.missed(), 1, "known, and not recognised");

  time += 86_400_000;
  assert.equal(again.collecting(), null, "ends with the day");
  assert.equal(again.groups().length, 1);
  time += 86_400_000;
  assert.equal(again.groups().length, 0, "nobody named them for two days");
  assert.equal(fs.readdirSync(folder).filter((f) => f.endsWith(".photo")).length, 3, "only Rahim's");
});

test("the book of decisions: why, and what kind of mistake", () => {
  const { whyWrongName, whyMissed, whySplit, whyMixed, tryLimits } = require("../src/people/why");
  const name = { level: "sure", by: "face", face: 0.6, total: 0.6, lead: 0.3, looks: 4, width: 90, sharp: 10 };
  assert.equal(whyWrongName({ ...name, by: "body" }, null, []), "CLOTHES");
  assert.equal(whyWrongName({ ...name, width: 40 }, null, []), "SMALL_FACE");
  assert.equal(whyWrongName({ ...name, face: 0.47, total: 0.51 }, null, []), "CLOTHES", "only sure because of the clothes");
  assert.equal(whyWrongName(name, { face: 0.5, photos: 5 }, []), "LOOK_ALIKE");
  assert.equal(whyWrongName(name, { face: 0.2, photos: 5 }, []), "NO_SIDE");
  assert.equal(whyWrongName(name, null, []), "TOO_LOOSE");
  assert.equal(whyWrongName({ ...name, face: 0.96, total: 0.96 }, null, []), "LOOK_ALIKE", "no limit would help");
  const usual = Array.from({ length: 10 }, () => ({ right: true, sharp: 30 }));
  assert.equal(whyWrongName(name, null, usual), "SMALL_FACE", "far less sharp than usual");
  assert.equal(whyMissed({ face: 0.33, lead: 0.2, first: true }, []), "TOO_STRICT");
  assert.equal(whyMissed({ face: 0.4, lead: 0.01, first: true }, []), "LOOK_ALIKE");
  assert.equal(whyMissed({ face: 0.1, lead: 0.1, first: true }, []), "NO_SIDE");
  assert.equal(whySplit({ fit: 0.45 }, []), "CAREFUL");
  assert.equal(whyMixed([{ fit: 0.3 }]), "FOLLOWED");

  const said = (face, right) => ({ kind: "name", by: "face", face, total: face, lead: 0.3, looks: 3, right });
  const log = [said(0.7, true), said(0.4, false), said(0.52, false), { ...said(0.34, false), kind: "missed", first: true }];
  const { enough, steps } = tryLimits(log);
  assert.equal(enough, false);
  assert.deepEqual(steps.map((s) => [s.strict, s.right, s.wrong, s.sureWrong, s.unnamed]), [[-0.05, 2, 2, 1, 0], [0, 1, 2, 1, 1], [0.05, 1, 1, 0, 2], [0.1, 1, 1, 0, 2]]);
});

test("the book is filled by the answers, forgets, and moves the limits", () => {
  let time = Date.parse("2026-12-24T08:00:00");
  const folder = newFolder();
  const store = createPeopleStore(folder, locked, () => time);
  const [a, b] = [store.save({ ...student, name: "Ali" }, "Admin"), store.save({ ...student, refId: 8, name: "Bilal" }, "Admin")];
  store.addPhoto(b, { photo: Buffer.from("p"), face: face(0.85, 0) });
  const more = { lead: 0.2, looks: 3, width: 90, sharp: 10, second: { id: b, face: 0.4 } };
  store.wait(found(a, { ...more, face: 0.6 }));
  assert.deepEqual(store.waiting()[0].second, { name: "Bilal", face: 0.4 });
  store.answer(store.waiting()[0].id, b);
  let book = store.log();
  assert.deepEqual([book.entries[0].who, book.entries[0].real, book.entries[0].right, book.entries[0].cause], ["Ali", "Bilal", false, "LOOK_ALIKE"]);
  assert.equal(JSON.stringify(book).includes("crop"), false);
  assert.throws(() => store.setStrict(0.05), /FEW_ANSWERS/);

  // One person with two numbers, and a picture of somebody else.
  const camera = { id: 2, name: "Class" };
  const side = (x, y) => ({ numbers: face(x, y), crop: Buffer.from("c") });
  time += 1000;
  const one = store.newGroup(camera);
  store.addSide(one, side(0.1, 0.9));
  time += 1000;
  const two = store.newGroup(camera, { why: { id: "new", fit: 0.45, to: one, second: null }, near: [{ id: b, face: 0.34, total: 0.34, lead: 0.2, looks: 3 }], width: 90 });
  store.addSide(two, side(0.6, 0.3));
  assert.equal(store.groups()[1].why.number, 1);
  store.joinGroups(two, one);
  store.groups();
  const [f1, f2] = store.groups()[0].faces;
  store.nameGroup(two, b, [f1], [f2]);
  book = store.log();
  assert.deepEqual(book.entries.map((e) => [e.kind, e.cause]), [["number", "LOOK_ALIKE"], ["missed", "NO_SIDE"], ["split", "CAREFUL"], ["name", "LOOK_ALIKE"]]);
  assert.deepEqual(book.causes[0], { cause: "LOOK_ALIKE", count: 2 });
  assert.deepEqual(book.cameras.map((c) => c.wrong), [3, 1]);

  for (let i = 0; i < 20; i++) {
    store.wait(found(a, more));
    store.answer(store.waiting()[0].id, a);
  }
  store.setStrict(0.1);
  assert.equal(createPeopleStore(folder, locked, () => time).strict(), 0.1);
  assert.throws(() => store.setStrict(-1), /BAD_REQUEST/);

  store.remove(b);
  assert.equal(JSON.stringify(store.log()).includes("Bilal"), false, "somebody deleted is not in the book either");
  time += 31 * 86_400_000;
  store.forgetOld();
  assert.equal(store.log().total, 0);
});

test("from the camera's video to the teacher's answer", async () => {
  const key = Buffer.concat([Buffer.from([0x65]), Buffer.alloc(3000, 7)]);
  const camera = fakeCamera({ serial: "SNPEOPLE", code: "L2SECRET", params: [Buffer.from("674d001fe900", "hex"), Buffer.from("68ce3880", "hex")], pictures: [[key]], realm: "Login to 6F5D0123456789AB" });
  const port = await camera.listen();
  const answers = fakeAnswer("SNPEOPLE");
  const askPort = await answers.listen();
  const folder = newFolder();
  const people = createPeopleStore(folder, locked);
  const cameraStore = createStore(path.join(folder, "codes.bin"), locked);

  // Stands in for the hidden window.
  let events;
  let got;
  const video = new Promise((r) => (got = r));
  const codecs = [];
  const anybody = (numbers) => ({ box: { x: 0, y: 0, w: 100, h: 200 }, face: { box: { x: 20, y: 0, w: 60, h: 60 }, numbers, clear: true, front: 1, score: 0.9, crop: Buffer.from("crop") } });
  let photo = { photo: Buffer.from("p"), people: [anybody(face(1, 0))] };
  const startEngine = async (on) => {
    events = on;
    setTimeout(() => on.onState(null, "READY"), 5);
    return { video: (id, m) => (m.codec ? codecs.push(m.codec) : m.data && got([id, m])), ask: async () => photo, stop() {} };
  };
  const recognition = createRecognition({ people, cameraStore, startEngine, cameraOptions: { port, askPort, hosts: ["127.0.0.1"] } });
  const cam = { id: 3, name: "Door", deviceId: "SNPEOPLE", channel: "0" };

  await recognition.watch([cam]);
  while (recognition.status().cameras[0].state !== "NO_CODE") await new Promise((r) => setTimeout(r, 10));
  await recognition.watch([]);
  cameraStore.set("SNPEOPLE", { code: "L2SECRET" });
  await recognition.watch([cam]);
  const [id, picture] = await video;
  assert.equal(id, 3);
  assert.ok(picture.key && picture.data.length > 3000);
  assert.match(codecs[0], /^avc1/);
  assert.deepEqual(people.cameras(), [cam], "goes on after a restart");

  const a = people.save(student, "Admin");
  const b = people.save({ ...student, refId: 8, name: "Other" }, "Admin");
  assert.equal((await recognition.enroll(a, Buffer.from("x"))).face, true);
  assert.deepEqual((await recognition.enroll(b, Buffer.from("x"))).warning, { code: "LIKE_ANOTHER", name: "Test" });
  photo = { ...photo, people: [anybody(face(1, 0)), anybody(face(0, 1))] };
  assert.deepEqual(await recognition.enroll(a, 3), { error: "MANY_FACES" });
  people.remove(b);

  const see = (numbers) => events.onSeen(3, { width: 640, height: 360, picture: Buffer.from("p"), took: 5, people: [anybody(numbers)] });
  see(face(0, 1));
  see(face(0, 1));
  assert.equal(recognition.look(3).people[0].who, null);
  assert.equal(people.waiting().length, 0, "nothing is kept about a stranger");
  assert.equal(fs.readFileSync(path.join(folder, "people.bin"), "utf8").includes("crop"), false);

  see(face(0.9, 0));
  see(face(0.9, 0));
  assert.deepEqual(recognition.look(3).people[0].who.name, "Test");
  recognition.answer(people.waiting()[0].id, a);
  see(face(0.95, 0));
  assert.equal(people.waiting().length, 0, "just answered: not asked again");
  assert.equal(like(people.known()[0].faces[1], face(1, 0)) > 0.8, true);

  // An admin collects: strangers get numbers, known people do not.
  people.setCollecting(true, "Admin");
  for (let i = 0; i < 3; i++) see(face(0.1, 0.9));
  for (let i = 0; i < 3; i++) see(face(0.95, 0));
  assert.deepEqual(people.groups().map((g) => [g.number, g.faces.length]), [[1, 1]]);
  assert.deepEqual([people.groups()[0].why.width, people.log().entries[0].looks], [60, 2]);
  people.setCollecting(false);
  assert.deepEqual([recognition.status().groups, recognition.status().collecting], [1, null]);

  recognition.stop();
  answers.socket.close();
  camera.server.close();
});

test("a teacher may only look and answer", async () => {
  const people = createPeopleStore(newFolder(), locked);
  const recognition = { status: () => ({}), watch: () => null };
  let role = "Teacher";
  let online = true;
  let time = 0;
  const askSite = async () => {
    if (!online) throw new Error("offline");
    return role ? { ok: true, json: async () => ({ user: { name: "N", role } }) } : { ok: false, status: 401 };
  };
  const desk = createDesk({ people, recognition, askSite, now: () => time });
  assert.ok((await desk("waiting", [])).ok);
  for (const [what, args] of [["list", []], ["save", [student]], ["watch", [[]]], ["collect", [true]], ["setStrict", [0.05]], ["remove", ["x"]]]) assert.deepEqual(await desk(what, args), { error: "NOT_ALLOWED" });

  role = "Admin";
  desk.newLogin();
  const { ok: id } = await desk("save", [student]);
  assert.equal((await desk("list", [])).ok[0].permission.by, "N");
  assert.deepEqual(await desk("save", [{ ...student, heightCm: 900 }]), { error: "BAD_REQUEST" });
  assert.deepEqual(await desk("photo", [id, "../../camera-codes"]), { ok: null });
  assert.deepEqual(await desk("constructor", []), { error: "UNKNOWN" });

  time += 61_000;
  online = false;
  assert.ok((await desk("list", [])).ok, "no internet");
  time += 61_000;
  online = true;
  role = null;
  assert.deepEqual(await desk("waiting", []), { error: "NOT_ALLOWED" });
});

test("reads the models' answers", async () => {
  const { straighten, readFaces, planes, unit, frontal, sharpness } = await import("../src/people/vision.mjs");
  // A face twice as large and moved comes to the expected place.
  const wanted = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
  const points = wanted.map(([x, y]) => [x * 2 + 30, y * 2 - 10]);
  const [a, b, c, d, e, f] = straighten(points);
  points.forEach(([x, y], i) => {
    assert.ok(Math.abs(a * x + c * y + e - wanted[i][0]) < 0.01);
    assert.ok(Math.abs(b * x + d * y + f - wanted[i][1]) < 0.01);
  });
  assert.ok(frontal([[0, 0], [10, 0], [5, 5]]) === 1 && frontal([[0, 0], [10, 0], [1, 5]]) < 0.6);

  const board = (size) => new Uint8ClampedArray(20 * 20 * 4).map((_, i) => (((((i >> 2) % 20) / size) | 0) % 2 ? 200 : 0));
  assert.ok(sharpness(board(1), 20) > sharpness(board(4), 20) && sharpness(board(20), 20) === 0);

  const empty = (s, k) => ({ data: new Float32Array((64 / s) ** 2 * k) });
  const out = {};
  for (const s of [8, 16, 32]) Object.assign(out, { [`cls_${s}`]: empty(s, 1), [`obj_${s}`]: empty(s, 1), [`bbox_${s}`]: empty(s, 4), [`kps_${s}`]: empty(s, 10) });
  for (const i of [9, 10]) out.cls_8.data[i] = out.obj_8.data[i] = i === 9 ? 0.9 : 0.8; // side by side
  out.bbox_8.data.set([0, 0, Math.log(4), Math.log(4)], 36);
  out.bbox_8.data.set([-1, 0, Math.log(4), Math.log(4)], 40); // the same face once more
  const faces = readFaces(out, 64);
  assert.equal(faces.length, 1);
  assert.deepEqual(Object.values(faces[0].box).map(Math.round), [-8, -8, 32, 32]);

  assert.deepEqual([...planes(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]), { bgr: true })], [3, 6, 2, 5, 1, 4]);
  assert.deepEqual(unit([3, 4]), [0.6, 0.8]);
});
