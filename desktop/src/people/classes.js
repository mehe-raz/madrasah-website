/**
 * Lessons and calls of the day (docs/CLASS_ATTENTION.md): when the cameras look
 * at which seats, what attention.js found there, and what a teacher said about
 * it. Locked on this computer like store.js, never sent anywhere.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { createLesson } = require("./attention");

const DAY_MS = 86_400_000;
const KEEP = { clip: 7, goodClip: 30, record: 90 }; // days
const CLIPS_MAX = 500e6; // bytes, all together: the disk may be nearly full
const EVENTS_MAX = 5000;

const dayOf = (time) => new Date(time).toLocaleDateString("en-CA"); // this computer's day
const keyOf = (who) => `${who.kind} ${who.refId ?? who.name}`;

function createClasses(folder, safeStorage, lessons, now = Date.now) {
  const file = path.join(folder, "classes.bin");
  const clipFile = (id) => path.join(folder, `${id}.clip`);
  const running = new Map(); // "alarm kind start" -> { room, kind, lesson, ... }
  let data = null;

  const write = (target, text) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("NO_LOCK");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(target + ".new", safeStorage.encryptString(text));
    fs.renameSync(target + ".new", target);
  };
  const read = () => {
    if (!data) {
      const empty = { rooms: [], events: [], days: [] };
      data = empty;
      // A file that cannot be read stops everything, so that it is not overwritten.
      if (fs.existsSync(file)) data = { ...empty, ...JSON.parse(safeStorage.decryptString(fs.readFileSync(file))) };
    }
    return data;
  };
  const save = () => write(file, JSON.stringify(data));
  const dropClip = (event) => {
    fs.rmSync(clipFile(event.id), { force: true });
    event.clip = 0;
  };
  const need = (list, id) => {
    const found = list.find((x) => x.id === id);
    if (!found) throw new Error("GONE");
    return found;
  };

  /** Today's record of a call, kept as soon as somebody sits, so that a restart does not count them as late again. */
  const satToday = (r, who) => data.days.find((d) => d.day === r.day && d.lesson === r.lessonId && d.kind === "wake" && d.key === keyOf(who));
  const whoOf = (r, seat) => r.room.seats.find((s) => s.id === seat).who;
  const record = (r, seat, more) => {
    const who = whoOf(r, seat);
    data.days.push({ day: r.day, key: keyOf(who), who, lesson: r.lessonId, title: r.title, kind: r.kind, ...more });
  };

  function keep(r, found) {
    for (const { frames, seat, with: other, ...event } of found) {
      const who = whoOf(r, seat);
      const entry = { id: crypto.randomUUID(), ...event, who, key: keyOf(who), with: other ? whoOf(r, other).name : null, title: r.title, camera: r.room.camera.name, answer: null, clip: 0 };
      if (frames.length) {
        const text = JSON.stringify(frames.map((f) => [f.t, Buffer.from(f.crop).toString("base64")]));
        write(clipFile(entry.id), text);
        entry.clip = text.length;
      }
      data.events.push(entry);
    }
    let size = 0;
    for (const e of [...data.events].reverse()) if (e.clip && (size += e.clip) > CLIPS_MAX) dropClip(e);
    if (data.events.length > EVENTS_MAX) data.events.splice(0, data.events.length - EVENTS_MAX).forEach(dropClip);
    if (found.length) save();
  }

  function finish(key) {
    const r = running.get(key);
    running.delete(key);
    // Broken off before the time: nobody has "not come" yet.
    if (r.kind === "study" || now() >= r.end) keep(r, r.lesson.end(now()));
    if (r.kind !== "study") return;
    for (const { seat, seconds } of r.lesson.sums()) if (Object.values(seconds).some(Boolean)) record(r, seat, { seconds });
    save();
  }
  const finishRoom = (cameraId) => {
    for (const [key, r] of [...running]) if (r.room.camera.id === cameraId) finish(key);
  };

  return {
    /**
     * Starts and ends lessons; the cameras wanted now: [{ camera, seats }].
     * lessons() are the site's alarms that collect something (alarms.js):
     * [{ id, title, kinds: ["wake", "study"], cameraId, start, end }].
     */
    due() {
      const on = lessons().filter((l) => now() >= l.start && now() < l.end);
      const wantedKeys = new Set(on.flatMap((l) => l.kinds.map((kind) => `${l.id} ${kind} ${l.start}`)));
      for (const [key, r] of [...running]) if (!wantedKeys.has(key) || !read().rooms.includes(r.room)) finish(key);
      for (const l of on) {
        const room = read().rooms.find((r) => r.camera.id === l.cameraId);
        if (!room) continue;
        for (const kind of l.kinds) {
          const key = `${l.id} ${kind} ${l.start}`;
          if (running.has(key)) continue;
          const r = { room, kind, lessonId: l.id, title: l.title, day: dayOf(l.start), end: l.end };
          const sat = Object.fromEntries(room.seats.map((s) => [s.id, satToday(r, s.who)]).filter(([, d]) => d).map(([id, d]) => [id, l.start + d.satAfter * 1000]));
          r.lesson = createLesson({ ...room, kind }, l.start, sat);
          running.set(key, r);
        }
      }
      const wanted = new Map();
      for (const { room } of running.values()) wanted.set(room.camera.id, { camera: room.camera, seats: room.seats.map(({ id, box }) => ({ id, box })) });
      return [...wanted.values()];
    },

    seen(cameraId, looks) {
      for (const r of [...running.values()]) {
        if (r.room.camera.id !== cameraId) continue;
        keep(r, r.lesson.add(looks, now()));
        if (r.kind !== "wake") continue;
        const fresh = r.lesson.sums().filter((s) => s.satAfter !== null && !satToday(r, whoOf(r, s.seat)));
        for (const { seat, satAfter, unsure } of fresh) record(r, seat, { satAfter, unsure });
        if (fresh.length) save();
      }
    },

    /** The program closes. */
    stop() {
      for (const key of [...running.keys()]) finish(key);
    },

    /** Who sits where in front of this camera. */
    saveRoom({ camera, seats, permission, minSeconds, lateMinutes, turned }, by) {
      if (!permission) throw new Error("NO_PERMISSION");
      const old = read().rooms.find((r) => r.camera.id === camera.id);
      finishRoom(camera.id);
      const room = {
        camera,
        minSeconds,
        lateMinutes,
        turned,
        permission: { by, at: new Date(now()).toISOString() },
        seats: seats.map((s) => {
          const before = old?.seats.find((o) => o.id === s.id);
          // Moved, or somebody else sits there: how they sit must be learned anew.
          const same = before && keyOf(before.who) === keyOf(s.who) && JSON.stringify(before.box) === JSON.stringify(s.box);
          return { id: before?.id ?? crypto.randomUUID(), box: s.box, who: s.who, usual: same ? before.usual : null };
        }),
      };
      data.rooms = [...data.rooms.filter((r) => r !== old), room];
      save();
    },

    removeRoom(cameraId) {
      finishRoom(cameraId);
      read().rooms = data.rooms.filter((r) => r.camera.id !== cameraId);
      save();
    },

    /** Everybody reads now: how each of them sits is the measure. How many were seen. */
    reading(cameraId) {
      const r = [...running.values()].find((x) => x.kind === "study" && x.room.camera.id === cameraId);
      if (!r) throw new Error("NOT_NOW");
      const found = r.lesson.reading(now());
      for (const seat of r.room.seats) if (found[seat.id]) seat.usual = found[seat.id];
      save();
      return Object.keys(found).length;
    },

    /** A teacher's answer. A wrong one keeps no picture. */
    judge(id, right, by) {
      const event = need(read().events, id);
      event.answer = { right, by, at: now() };
      if (!right) dropClip(event);
      save();
    },

    clip(id) {
      const event = need(read().events, id);
      return event.clip ? JSON.parse(safeStorage.decryptString(fs.readFileSync(clipFile(id)))).map(([t, crop]) => ({ t, photo: "data:image/jpeg;base64," + crop })) : [];
    },

    /** For the page. */
    overview() {
      const { rooms, events } = read();
      const score = {};
      for (const e of events) if (e.answer) (score[e.kind] ??= [0, 0])[e.answer.right ? 0 : 1]++;
      const people = new Map();
      for (const { key, who } of [...data.days, ...events]) people.set(key, { key, name: who.name, group: who.group });
      return {
        rooms: rooms.map((room) => ({
          ...room,
          seats: room.seats.map(({ usual: _u, ...seat }) => seat),
          now: [...running.values()].filter((r) => r.room === room).map((r) => ({ kind: r.kind, title: r.title, end: r.end, seats: r.lesson.states() })),
        })),
        // Doubts first: those count only after a yes.
        waiting: events.filter((e) => !e.answer).sort((a, b) => a.sure - b.sure || b.from - a.from).slice(0, 60),
        waitingCount: events.filter((e) => !e.answer).length,
        score,
        people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)),
      };
    },

    /** Everything about one child. */
    report(key) {
      const { events, days } = read();
      return { events: events.filter((e) => e.key === key && e.answer?.right !== false && (e.sure || e.answer)).sort((a, b) => b.from - a.from), days: days.filter((d) => d.key === key).reverse() };
    },

    /** The guardian changed their mind: nothing of this child stays. */
    forget(key) {
      for (const room of read().rooms) if (room.seats.some((s) => keyOf(s.who) === key)) finishRoom(room.camera.id);
      read().events.filter((e) => e.key === key).forEach(dropClip);
      data.events = data.events.filter((e) => e.key !== key);
      data.days = data.days.filter((d) => d.key !== key);
      data.rooms = data.rooms.map((r) => ({ ...r, seats: r.seats.filter((x) => keyOf(x.who) !== key) })).filter((r) => r.seats.length);
      save();
    },

    forgetOld() {
      const old = (t, days) => now() - t >= days * DAY_MS;
      let changed = false;
      for (const e of read().events) {
        if (!e.clip || !old(e.from, e.answer ? KEEP.goodClip : KEEP.clip)) continue;
        dropClip(e);
        changed = true;
      }
      const events = data.events.filter((e) => !old(e.from, KEEP.record));
      const days = data.days.filter((d) => !old(Date.parse(d.day), KEEP.record));
      changed ||= events.length !== data.events.length || days.length !== data.days.length;
      Object.assign(data, { events, days });
      if (changed) save();
      // Clips that belong to nothing, after a power cut.
      const kept = new Set(events.filter((e) => e.clip).map((e) => `${e.id}.clip`));
      if (fs.existsSync(folder)) for (const f of fs.readdirSync(folder)) if (/\.clip(\.new)?$/.test(f) && !kept.has(f)) fs.rmSync(path.join(folder, f), { force: true });
    },
  };
}

module.exports = { createClasses, keyOf };
