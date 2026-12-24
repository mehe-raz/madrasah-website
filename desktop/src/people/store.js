/**
 * What is kept about people: on this computer only, locked with the Windows
 * account. Only of people somebody enrolled with a written permission.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { bestLike } = require("./match");
const { alike, placeFor, qualityOf, sameClothes, ASK_SAME } = require("./groups");
const { whyWrongName, whyMissed, whySplit, whyMixed, tryLimits, summary, STEPS } = require("./why");

const PHOTOS_MAX = 15; // per person
const CONFIRMED_MAX = 10; // faces a teacher said were right, per person
const WAIT_DAYS = 7; // an answer nobody checked
const SAMPLES_MAX = 40;
const DAY_MS = 86_400_000;
const UNNAMED_MS = 2 * DAY_MS; // someone nobody gave a name
const GROUPS_MAX = 200;
const SAVE_MS = 5000;
const LOG_DAYS = 30;
const LOG_MAX = 1000;
const LOG_SHOWN = 100;
const BODIES_MAX = 2; // per number

const dayOf = (time) => new Date(time).toLocaleDateString("en-CA"); // 2026-12-24, this computer's day

const short = (numbers) => Array.from(numbers, (v) => Math.round(v * 1e4) / 1e4); // the file is written often

function createPeopleStore(folder, safeStorage, now = Date.now) {
  const file = path.join(folder, "people.bin");
  const photoFile = (id) => path.join(folder, `${id}.photo`);
  let data = null;
  let saving = null;

  const write = (target, text) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("NO_LOCK"); // never unlocked on the disk
    fs.mkdirSync(folder, { recursive: true });
    // Whole or not at all, also when the power goes.
    fs.writeFileSync(target + ".new", safeStorage.encryptString(text));
    fs.renameSync(target + ".new", target);
  };
  const read = () => {
    if (!data) {
      const empty = { people: [], waiting: [], heights: {}, cameras: [], score: { sure: [0, 0], maybe: [0, 0] }, collect: null, groups: [], nextNumber: 1, missed: 0, log: [], strict: 0 };
      data = empty;
      // A file that cannot be read stops everything, so that it is not overwritten.
      if (fs.existsSync(file)) data = { ...empty, ...JSON.parse(safeStorage.decryptString(fs.readFileSync(file))) };
      // Pictures that belong to nobody, after a power cut.
      const kept = new Set([...data.people.flatMap((p) => p.photos), ...data.groups.flatMap((g) => g.faces)].map((x) => `${x.id}.photo`));
      if (fs.existsSync(folder)) for (const f of fs.readdirSync(folder)) if (/\.photo(\.new)?$/.test(f) && !kept.has(f)) fs.rmSync(path.join(folder, f), { force: true });
    }
    return data;
  };
  const save = () => {
    clearTimeout(saving);
    saving = null;
    write(file, JSON.stringify(data));
  };
  /** For what changes many times a minute. */
  const saveSoon = () => {
    saving ??= setTimeout(() => {
      saving = null;
      try {
        save();
      } catch (err) {
        console.error("[people]", err.message);
      }
    }, SAVE_MS);
  };
  const erase = (list) => list.forEach(({ id }) => fs.rmSync(photoFile(id), { force: true }));
  const needGroup = (id) => {
    const group = read().groups.find((g) => g.id === id);
    if (!group) throw new Error("NO_GROUP");
    return group;
  };
  const dropGroup = (group) => {
    erase(group.faces);
    data.groups = data.groups.filter((g) => g !== group);
  };
  const note = (entry) => (data.log = [...data.log, { at: now(), ...entry }].slice(-LOG_MAX));
  const find = (id) => read().people.find((p) => p.id === id);
  const need = (id) => {
    const person = find(id);
    if (!person) throw new Error("NO_PERSON");
    return person;
  };

  /** Clothes count only on the day they were seen. */
  const addBody = (person, numbers) => {
    const day = dayOf(now());
    const today = person.bodies.filter((b) => b.day === day);
    if (today.length < 6 && bestLike(today.map((b) => b.numbers), numbers) < 0.95) person.bodies = [...today, { day, numbers }];
  };

  return {
    /** For the page: no numbers. */
    list: () =>
      read().people.map(({ photos, confirmed, bodies: _bodies, ...person }) => ({
        ...person,
        photos: photos.map(({ id, numbers }) => ({ id, face: Boolean(numbers) })),
        confirmed: confirmed.length,
      })),

    /** For match.js. */
    known: () => {
      const day = dayOf(now());
      return read().people.map((p) => ({
        id: p.id,
        name: p.name,
        heightCm: p.heightCm,
        faces: [...p.photos.map((x) => x.numbers).filter(Boolean), ...p.confirmed],
        bodies: p.bodies.filter((b) => b.day === day).map((b) => b.numbers),
      }));
    },

    save({ id, kind, refId, name, group, heightCm, permission }, by) {
      if (!permission) throw new Error("NO_PERMISSION");
      const fields = { kind, refId, name, group, heightCm: heightCm || null };
      if (id) Object.assign(need(id), fields);
      else {
        // "other": a name somebody typed, not from the madrasah's lists.
        if (read().people.some((p) => p.kind === kind && (kind === "other" ? p.name === name : p.refId === refId))) throw new Error("ALREADY_THERE");
        id = crypto.randomUUID();
        data.people.push({ id, ...fields, permission: { by, at: new Date(now()).toISOString() }, photos: [], confirmed: [], bodies: [] });
      }
      save();
      return id;
    },

    remove(id) {
      const person = need(id);
      erase(person.photos);
      data.people = data.people.filter((p) => p !== person);
      data.waiting = data.waiting.filter((w) => w.personId !== id);
      data.log = data.log.filter((e) => e.who !== id && e.real !== id);
      for (const x of [...data.log, ...data.waiting]) if (x.second?.id === id) x.second = null;
      for (const g of data.groups) g.near = g.near?.filter((n) => n.id !== id);
      save();
    },

    addPhoto(personId, { photo, face, body }) {
      const person = need(personId);
      if (person.photos.length >= PHOTOS_MAX) throw new Error("TOO_MANY_PHOTOS");
      const id = crypto.randomUUID();
      write(photoFile(id), Buffer.from(photo).toString("base64"));
      person.photos.push({ id, numbers: face ?? null });
      if (body) addBody(person, body);
      save();
      return id;
    },

    photo(personId, id) {
      if (!need(personId).photos.some((p) => p.id === id)) return null;
      return Buffer.from(safeStorage.decryptString(fs.readFileSync(photoFile(id))), "base64");
    },

    removePhoto(personId, id) {
      const person = need(personId);
      if (!person.photos.some((p) => p.id === id)) return;
      person.photos = person.photos.filter((p) => p.id !== id);
      fs.rmSync(photoFile(id), { force: true });
      save();
    },

    /** Today's clothes of somebody whose face was sure. Kept in memory until the next save. */
    wears: (personId, numbers) => {
      const person = find(personId);
      if (person) addBody(person, numbers);
    },

    /** A recognised person, for a teacher to check: one per person and camera at a time. */
    wait({ personId, camera, level, by, face, clothes, heightOff, total, lead = null, looks = null, second = null, width = null, sharp = null, crop, numbers, body, stance }) {
      const at = now();
      const same = read().waiting.find((w) => w.personId === personId && w.camera.id === camera.id);
      // What it was surest of is what the teacher judges.
      const worth = (w) => (w.level === "sure" ? 10 : 0) + (w.total ?? 0);
      if (same && worth(same) >= worth({ level, total })) return false;
      const entry = { id: same?.id ?? crypto.randomUUID(), at, personId, camera, level, by, face, clothes, heightOff, total, lead, looks, second, width, sharp, crop: Buffer.from(crop).toString("base64"), numbers, body, stance };
      data.waiting = [...data.waiting.filter((w) => w !== same), entry];
      save();
      return true;
    },

    /** For the page: no numbers. Old ones are forgotten. */
    waiting() {
      const old = read().waiting.length;
      data.waiting = data.waiting.filter((w) => now() - w.at < WAIT_DAYS * DAY_MS);
      if (data.waiting.length !== old) save();
      return data.waiting.map(({ numbers: _n, body: _b, stance: _s, ...entry }) => ({ ...entry, name: find(entry.personId)?.name, second: this.named(entry.second) })).sort((a, b) => b.at - a.at);
    },

    /** { id, face } with the name, for the page. */
    named: (other) => (other && find(other.id) ? { name: find(other.id).name, face: other.face } : null),

    /** A teacher's answer: who it really was, or null for "none of them". The picture goes. */
    answer(id, personId) {
      const entry = read().waiting.find((w) => w.id === id);
      if (!entry) return null;
      const person = personId ? need(personId) : null;
      const right = entry.personId === personId;
      data.score[entry.level][right ? 0 : 1]++;
      const { camera, level, by, face, clothes, heightOff, total, lead, looks, second, width, sharp } = entry;
      const measured = { level, by, face, clothes, heightOff, total, lead, looks, second, width, sharp };
      let real = null;
      if (person && !right) {
        const faces = [...person.photos.map((p) => p.numbers).filter(Boolean), ...person.confirmed];
        real = { photos: faces.length, face: entry.numbers && faces.length ? bestLike(faces, entry.numbers) : null };
      }
      note({ kind: "name", camera, who: entry.personId, real: personId, realFace: real?.face ?? null, right, ...measured, cause: right ? null : whyWrongName(measured, real, data.log, data.strict) });
      if (person) {
        if (entry.numbers) {
          person.confirmed.push(entry.numbers);
          if (person.confirmed.length > CONFIRMED_MAX) {
            // Two nearly equal ones teach nothing new: one of them goes.
            const others = (i) => person.confirmed.filter((_, j) => j !== i);
            const near = person.confirmed.map((c, i) => bestLike(others(i), c));
            person.confirmed.splice(near.indexOf(Math.max(...near)), 1);
          }
        }
        if (entry.body && dayOf(entry.at) === dayOf(now())) addBody(person, entry.body);
        if (entry.stance && person.heightCm) {
          const list = (data.heights[entry.camera.id] ??= []);
          list.push({ ...entry.stance, cm: person.heightCm });
          if (list.length > SAMPLES_MAX) list.shift();
        }
      }
      data.waiting = data.waiting.filter((w) => w !== entry);
      save();
      return { name: person?.name ?? null };
    },

    cameras: () => read().cameras,
    setCameras(cameras) {
      read().cameras = cameras;
      save();
    },

    heights: (cameraId) => read().heights[cameraId] ?? [],
    /** Right and wrong answers so far. */
    score: () => read().score,
    missed: () => read().missed,

    // ── The book of decisions (why.js) ──

    /** Changes when the page has something new to show. */
    lastDecision: () => read().log.at(-1)?.at ?? 0,

    /** For the page: the last ones, the mistakes counted, and what other limits would have done. */
    log() {
      const name = (id) => (id ? find(id)?.name ?? null : null);
      return {
        entries: read().log.slice(-LOG_SHOWN).reverse().map(({ who, real, second, ...e }) => ({ ...e, who: name(who), real: name(real), second: this.named(second) })),
        total: data.log.length,
        ...summary(data.log),
        limits: { now: data.strict, ...tryLimits(data.log) },
      };
    },
    strict: () => read().strict,
    setStrict(strict) {
      if (!STEPS.includes(strict)) throw new Error("BAD_REQUEST");
      if (!tryLimits(read().log).enough) throw new Error("FEW_ANSWERS");
      data.strict = strict;
      save();
    },

    // ── People without a name yet ──

    /** What saveSoon() still had to write, when the program closes. */
    flush: () => saving && save(),

    /** Collecting ends by itself at midnight. */
    collecting() {
      const { collect } = read();
      return collect && collect.day === dayOf(now()) ? collect : null;
    },
    setCollecting(permission, by) {
      if (permission === false) read().collect = null;
      else read().collect = { by, at: new Date(now()).toISOString(), day: dayOf(now()) };
      save();
    },

    /** For groups.js. */
    groupFaces: () => read().groups.map((g) => ({ id: g.id, faces: g.faces.map((f) => f.numbers) })),

    /**
     * Somebody new; null when there are too many already. `why`: what
     * chooseGroup() found; `near`: who of the known people fitted best.
     */
    newGroup(camera, { why = null, near = [], width = null, sharp = null } = {}) {
      if (read().groups.length >= GROUPS_MAX) return null;
      const group = { id: crypto.randomUUID(), number: data.nextNumber++, camera, firstAt: now(), lastAt: now(), faces: [], bodies: [], beside: [], back: { times: 0, fit: null }, why: why && { fit: why.fit, second: why.second, to: why.to, number: data.groups.find((g) => g.id === why.to)?.number ?? null, width, sharp }, near };
      data.groups.push(group);
      saveSoon();
      return group.id;
    },

    /** Somebody came back and got their old number again. */
    cameBack(groupId, fit) {
      const { back } = needGroup(groupId);
      back.times++;
      back.fit = Math.min(back.fit ?? 1, fit);
    },

    /**
     * Keeps this face if it shows a new side or is a better picture of one.
     * `body`: clothes and build; `beside`: numbers in the same picture.
     * False when the number is gone.
     */
    addSide(groupId, face, { body = null, beside = [] } = {}) {
      const group = read().groups.find((g) => g.id === groupId);
      if (!group) return false;
      group.lastAt = now();
      for (const id of beside) if (id !== groupId && !group.beside.includes(id)) group.beside.push(id);
      if (body && group.bodies.length < BODIES_MAX && bestLike(group.bodies, body) < 0.9) group.bodies.push(short(body));
      const quality = qualityOf(face);
      const place = placeFor(group.faces, { numbers: face.numbers, quality });
      if (place !== null) {
        const id = crypto.randomUUID();
        write(photoFile(id), Buffer.from(face.crop).toString("base64"));
        const fit = group.faces.length ? bestLike(group.faces.map((f) => f.numbers), face.numbers) : null;
        const kept = { id, numbers: short(face.numbers), quality, fit };
        if (place === "add") group.faces.push(kept);
        else erase(group.faces.splice(place, 1, kept));
      }
      saveSoon();
      return true;
    },

    /** Deletes those nobody named in time. */
    forgetOld() {
      const old = read().groups.filter((g) => now() - g.lastAt >= UNNAMED_MS);
      old.forEach(dropGroup);
      const log = read().log.filter((e) => now() - e.at < LOG_DAYS * DAY_MS);
      const changed = old.length || log.length !== data.log.length;
      data.log = log;
      if (changed) save();
      this.waiting(); // the same for unanswered questions
    },

    groupCount: () => read().groups.filter((g) => g.faces.length).length,

    /** For the page: no numbers. */
    groups() {
      this.forgetOld();
      const people = data.people.map((p) => ({ id: p.id, name: p.name, faces: [...p.photos.map((x) => x.numbers).filter(Boolean), ...p.confirmed] }));
      const sets = data.groups.map((g) => g.faces.map((f) => f.numbers));
      const fits = sets.map(() => []);
      sets.forEach((set, i) => {
        for (let j = 0; j < i; j++) fits[i][j] = fits[j][i] = alike(set, sets[j]);
      });
      const dressed = sameClothes(data.groups.map((g) => ({ id: g.id, day: dayOf(g.lastAt), bodies: g.bodies, beside: g.beside })), fits);
      const beside = (i, j) => data.groups[i].beside.includes(data.groups[j].id) || data.groups[j].beside.includes(data.groups[i].id);
      return data.groups
        .map(({ faces, bodies: _b, beside: _s, near: _n, ...group }, i) => {
          const known = people.map((p) => ({ id: p.id, name: p.name, fit: alike(sets[i], p.faces) })).sort((a, b) => b.fit - a.fit)[0];
          return {
            ...group,
            faces: faces.map((f) => f.id),
            // Two in one picture are two people.
            same: data.groups
              .map((g, j) => ({ id: g.id, number: g.number, fit: fits[i][j] ?? 0, clothes: dressed[i].includes(j), two: i === j || beside(i, j) }))
              .filter((g) => !g.two && (g.fit >= ASK_SAME || g.clothes))
              .sort((a, b) => b.fit - a.fit)
              .slice(0, 3)
              .map(({ two: _two, ...g }) => g),
            known: known && known.fit >= ASK_SAME ? known : null,
          };
        })
        .filter((g) => g.faces.length)
        .sort((a, b) => a.number - b.number);
    },

    groupPhotos: (id) => needGroup(id).faces.map((f) => ({ id: f.id, photo: Buffer.from(safeStorage.decryptString(fs.readFileSync(photoFile(f.id))), "base64") })),

    /** The same person had two numbers. */
    joinGroups(id, otherId) {
      const [group, other] = [needGroup(id), needGroup(otherId)];
      if (group === other) return;
      const later = group.firstAt > other.firstAt ? group : other;
      const first = later === group ? other : group;
      const fit = later.why?.to === first.id ? later.why.fit : alike(later.faces.map((f) => f.numbers), first.faces.map((f) => f.numbers));
      const measured = { fit, width: later.why?.width ?? null, sharp: later.why?.sharp ?? null };
      note({ kind: "split", camera: later.camera, numbers: [first.number, later.number], right: false, ...measured, cause: whySplit(measured, data.log) });
      group.faces.push(...other.faces);
      group.bodies = [...group.bodies, ...other.bodies].slice(0, BODIES_MAX);
      group.beside = [...new Set([...group.beside, ...other.beside])].filter((x) => x !== id && x !== otherId);
      group.back = { times: group.back.times + other.back.times, fit: group.back.fit === null ? other.back.fit : Math.min(group.back.fit, other.back.fit ?? 1) };
      group.near = first.near;
      group.why = first.why;
      group.firstAt = Math.min(group.firstAt, other.firstAt);
      group.lastAt = Math.max(group.lastAt, other.lastAt);
      data.groups = data.groups.filter((g) => g !== other);
      save();
    },

    removeGroup(id) {
      dropGroup(needGroup(id));
      save();
    },

    /**
     * The number becomes this person, with the faces the teacher found right.
     * `wrong`: those left out; others came after the teacher looked.
     */
    nameGroup(id, personId, right, wrong = []) {
      const group = needGroup(id);
      const person = need(personId);
      const good = group.faces.filter((f) => right.includes(f.id));
      if (!good.length) throw new Error("NO_PHOTO");
      // Known already when they came, and still not recognised.
      if (Date.parse(person.permission.at) < group.firstAt && person.photos.some((p) => p.numbers)) {
        data.missed++;
        const best = group.near?.[0];
        const own = group.near?.find((n) => n.id === personId);
        const measured = { face: own?.face ?? null, total: own?.total ?? null, lead: best?.lead ?? null, looks: best?.looks ?? null, width: group.why?.width ?? null, sharp: group.why?.sharp ?? null, first: Boolean(own) && own === best };
        note({ kind: "missed", camera: group.camera, who: personId, right: false, ...measured, second: best && best !== own ? { id: best.id, face: best.face } : null, cause: whyMissed(measured, data.log, data.strict) });
      }
      const bad = group.faces.filter((f) => wrong.includes(f.id));
      note({ kind: "number", camera: group.camera, who: personId, number: group.number, right: !bad.length, pictures: good.length, left: bad.length, fit: bad.length ? Math.max(...bad.map((f) => f.fit ?? 0)) : null, cause: bad.length ? whyMixed(bad) : null });
      const added = good.slice(0, Math.max(0, PHOTOS_MAX - person.photos.length));
      person.photos.push(...added.map((f) => ({ id: f.id, numbers: f.numbers })));
      erase(group.faces.filter((f) => !added.includes(f)));
      data.groups = data.groups.filter((g) => g !== group);
      save();
    },
  };
}

module.exports = { createPeopleStore };
