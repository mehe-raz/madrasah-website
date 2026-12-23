/**
 * What is kept about people: on this computer only, locked with the Windows
 * account. Only of people somebody enrolled with a written permission.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { bestLike } = require("./match");
const { alike, isNewSide, ASK_SAME } = require("./groups");

const PHOTOS_MAX = 15; // per person
const CONFIRMED_MAX = 10; // faces a teacher said were right, per person
const WAIT_DAYS = 7; // an answer nobody checked
const SAMPLES_MAX = 40;
const DAY_MS = 86_400_000;
const UNNAMED_MS = 2 * DAY_MS; // someone nobody gave a name
const GROUPS_MAX = 200;
const SAVE_MS = 5000;

const dayOf = (time) => new Date(time).toLocaleDateString("en-CA"); // 2026-12-24, this computer's day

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
      data = { people: [], waiting: [], heights: {}, cameras: [], score: { sure: [0, 0], maybe: [0, 0] }, collect: null, groups: [], nextNumber: 1, missed: 0 };
      // A file that cannot be read stops everything, so that it is not overwritten.
      if (fs.existsSync(file)) data = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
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
    wait({ personId, camera, level, by, face, clothes, heightOff, total, crop, numbers, body, stance }) {
      const at = now();
      const same = read().waiting.find((w) => w.personId === personId && w.camera.id === camera.id);
      if (same && (same.total ?? 0) >= (total ?? 0)) return false;
      const entry = { id: same?.id ?? crypto.randomUUID(), at, personId, camera, level, by, face, clothes, heightOff, total, crop: Buffer.from(crop).toString("base64"), numbers, body, stance };
      data.waiting = [...data.waiting.filter((w) => w !== same), entry];
      save();
      return true;
    },

    /** For the page: no numbers. Old ones are forgotten. */
    waiting() {
      const old = read().waiting.length;
      data.waiting = data.waiting.filter((w) => now() - w.at < WAIT_DAYS * DAY_MS);
      if (data.waiting.length !== old) save();
      return data.waiting.map(({ numbers: _n, body: _b, stance: _s, ...entry }) => ({ ...entry, name: find(entry.personId)?.name })).sort((a, b) => b.at - a.at);
    },

    /** A teacher's answer: who it really was, or null for "none of them". The picture goes. */
    answer(id, personId) {
      const entry = read().waiting.find((w) => w.id === id);
      if (!entry) return null;
      const person = personId ? need(personId) : null;
      data.score[entry.level][entry.personId === personId ? 0 : 1]++;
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

    /** Somebody new; null when there are too many already. */
    newGroup(camera) {
      if (read().groups.length >= GROUPS_MAX) return null;
      const group = { id: crypto.randomUUID(), number: data.nextNumber++, camera, firstAt: now(), lastAt: now(), faces: [] };
      data.groups.push(group);
      saveSoon();
      return group.id;
    },

    /** Keeps this face if it shows a new side. False when the number is gone. */
    addSide(groupId, { numbers, crop }) {
      const group = read().groups.find((g) => g.id === groupId);
      if (!group) return false;
      group.lastAt = now();
      if (isNewSide(group.faces.map((f) => f.numbers), numbers)) {
        const id = crypto.randomUUID();
        write(photoFile(id), Buffer.from(crop).toString("base64"));
        group.faces.push({ id, numbers });
      }
      saveSoon();
      return true;
    },

    /** Deletes those nobody named in time. */
    forgetOld() {
      const old = read().groups.filter((g) => now() - g.lastAt >= UNNAMED_MS);
      old.forEach(dropGroup);
      if (old.length) save();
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
      return data.groups
        .map(({ faces, ...group }, i) => {
          const known = people.map((p) => ({ id: p.id, name: p.name, fit: alike(sets[i], p.faces) })).sort((a, b) => b.fit - a.fit)[0];
          return {
            ...group,
            faces: faces.map((f) => f.id),
            same: data.groups.map((g, j) => ({ id: g.id, number: g.number, fit: fits[i][j] ?? 0 })).filter((g) => g.fit >= ASK_SAME).sort((a, b) => b.fit - a.fit).slice(0, 3),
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
      group.faces.push(...other.faces);
      group.firstAt = Math.min(group.firstAt, other.firstAt);
      group.lastAt = Math.max(group.lastAt, other.lastAt);
      data.groups = data.groups.filter((g) => g !== other);
      save();
    },

    removeGroup(id) {
      dropGroup(needGroup(id));
      save();
    },

    /** The number becomes this person, with the faces the teacher found right. */
    nameGroup(id, personId, right) {
      const group = needGroup(id);
      const person = need(personId);
      const good = group.faces.filter((f) => right.includes(f.id));
      if (!good.length) throw new Error("NO_PHOTO");
      // Known already when they came, and still not recognised.
      if (Date.parse(person.permission.at) < group.firstAt && person.photos.some((p) => p.numbers)) data.missed++;
      const added = good.slice(0, Math.max(0, PHOTOS_MAX - person.photos.length));
      person.photos.push(...added);
      erase(group.faces.filter((f) => !added.includes(f)));
      data.groups = data.groups.filter((g) => g !== group);
      save();
    },
  };
}

module.exports = { createPeopleStore };
