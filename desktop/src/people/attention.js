/**
 * Where was a child's head during reading time, and when did they sit down
 * after being called? Pure rules, desktop/test/classes.test.js.
 *
 * It measures where the head points, compared with how this child sits while
 * reading. It cannot know what somebody thinks. When in doubt it says nothing,
 * or leaves it to a teacher (`sure: false`).
 *
 * A look at a seat: { id, present, face: { yaw, pitch, width } | null, crop }.
 * yaw: + is towards the right of the picture, 0.35 is about 30 degrees.
 */
const TURNED = 0.35; // unless the room has its own limit (`turned`)
const FAR = 0.1; // that much more is clearly turned
const RAISED = 0.2;
const FACE_MIN = 24; // pixels; smaller ones say nothing about the direction
const FACE_GOOD = 40;
const JOIN_MS = 6000; // a short look back does not end it
const LOST_MS = 15_000; // no pictures from the camera
const STEP_MAX = 10_000; // one look stands for this long at most
const LOOKS_MIN = 4;
const USUAL_MIN = 40; // looks before "how they sit while reading" is known by itself
const USUAL_MAX = 300;
const READING_MS = 60_000; // "everybody is reading now": the last minute
const TOGETHER = { share: 0.6, seats: 4 }; // that many turned at once: they look at the teacher
const BEFORE_MS = 5000; // of the clip
const FRAMES_MAX = 40;
const SEATED = { looks: 3, ms: 30_000 }; // somebody walking past does not sit

const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const usualOf = (faces) => ({ yaw: middle(faces.map((f) => f.yaw)), pitch: middle(faces.map((f) => f.pitch)) });

/** "book", "away", "up", "gone" or "unclear" */
function stateOf(look, usual, turned = TURNED) {
  if (!look.present) return "gone";
  if (!look.face || look.face.width < FACE_MIN || !usual) return "unclear";
  if (Math.abs(look.face.yaw - usual.yaw) >= turned) return "away";
  return look.face.pitch < usual.pitch - RAISED ? "up" : "book";
}

/**
 * One lesson. room: { kind: "study" | "wake", seats: [{ id, box, usual }], minSeconds, lateMinutes }
 * sat: who sat already, before the program was started again: { seat id: time }.
 * add() and end() return what is finished:
 * { seat, kind: "away" | "talk" | "up" | "gone" | "late", from, to, sure, with, never, frames }
 */
function createLesson(room, start, sat = {}) {
  const seats = new Map(
    room.seats.map((s) => [
      s.id,
      { ...s, x: s.box.x + s.box.w / 2, faces: [], usual: s.usual ?? null, told: Boolean(s.usual), state: "unclear", at: null, run: null, recent: [], seconds: { book: 0, away: 0, up: 0, gone: 0, unclear: 0 }, sat: sat[s.id] ?? null, sitting: [], hole: false, everThere: false },
    ])
  );
  const turned = room.turned ?? TURNED;
  const wake = room.kind === "wake";

  /** Ends what a seat was doing; null if it was too short. */
  function close(seat) {
    const { run } = seat;
    seat.run = null;
    if (!run || run.to - run.from < room.minSeconds * 1000 || run.looks < LOOKS_MIN) return null;
    const share = run.looks / run.allThen;
    const partner = [...run.partners].sort((a, b) => b[1] - a[1])[0];
    const talk = run.kind === "away" && partner && partner[1] * 2 >= run.looks;
    return {
      seat: seat.id,
      kind: talk ? "talk" : run.kind,
      from: run.from,
      to: run.to,
      // Raised eyes may be remembering, an empty seat may be at the teacher's, and nobody hears the talking.
      sure: run.kind === "away" && !talk && share >= 0.8 && run.turned / run.looks >= turned + FAR && middle(run.widths) >= FACE_GOOD && (seat.told || seat.faces.length >= USUAL_MIN * 2),
      with: talk ? partner[0] : null,
      frames: run.frames,
    };
  }

  function study(looks, t) {
    const done = [];
    const now = looks.map((look) => {
      const seat = seats.get(look.id);
      if (look.face && look.face.width >= FACE_MIN) seat.faces = [...seat.faces, { ...look.face, t }].slice(-USUAL_MAX);
      const usual = seat.usual ?? (seat.faces.length >= USUAL_MIN ? usualOf(seat.faces) : null);
      if (look.present) seat.everThere = true;
      return { seat, look, usual, state: stateOf(look, usual, turned) };
    });
    const count = (state) => now.filter((n) => n.state === state).length;
    const faces = now.filter((n) => n.usual && n.look.face).length;
    if (faces >= TOGETHER.seats && count("away") >= faces * TOGETHER.share) for (const n of now) if (n.state === "away") n.state = "unclear";
    if (count("gone") * 2 > now.length) for (const n of now) if (n.state === "gone") n.state = "unclear"; // the lesson is over, or has not begun
    for (const n of now) if (n.state === "gone" && !n.seat.everThere) n.state = "unclear"; // absent today

    for (const { seat, look, usual, state } of now) {
      if (seat.at !== null) {
        if (t - seat.at > LOST_MS) done.push(close(seat));
        else seat.seconds[state] += Math.min(t - seat.at, STEP_MAX) / 1000;
      }
      seat.at = t;
      seat.state = state;
      const frame = look.crop && { t, crop: look.crop };
      if (frame) seat.recent = [...seat.recent.filter((f) => t - f.t <= BEFORE_MS), frame];

      if (seat.run && seat.run.kind !== state && t - seat.run.to > JOIN_MS) done.push(close(seat));
      const run = seat.run;
      if (!run && ["away", "up", "gone"].includes(state)) {
        seat.run = { kind: state, from: t, to: t, looks: 0, all: 0, allThen: 0, turned: 0, widths: [], partners: new Map(), frames: seat.recent.slice(0, -1) };
      }
      const cur = seat.run;
      if (!cur) continue;
      if (frame) {
        cur.frames.push(frame);
        // A long one: every second picture goes, so that the whole of it stays visible.
        if (cur.frames.length > FRAMES_MAX) cur.frames = cur.frames.filter((_, i) => i % 2 === 0);
      }
      cur.all++;
      if (state !== cur.kind) continue;
      cur.to = t;
      cur.looks++;
      cur.allThen = cur.all; // what comes after the last one is not part of it
      if (state !== "away") continue;
      const turn = look.face.yaw - usual.yaw;
      cur.turned += Math.abs(turn);
      cur.widths.push(look.face.width);
      // Somebody on that side who is turned to them.
      const facing = now
        .filter((o) => o.seat !== seat && o.state === "away" && Math.sign(o.look.face.yaw - o.usual.yaw) === -Math.sign(turn) && Math.sign(o.seat.x - seat.x) === Math.sign(turn))
        .sort((a, b) => Math.abs(a.seat.x - seat.x) - Math.abs(b.seat.x - seat.x))[0];
      if (facing) cur.partners.set(facing.seat.id, (cur.partners.get(facing.seat.id) ?? 0) + 1);
    }
    return done.filter(Boolean);
  }

  /** Called: who sits down when? */
  function wakeUp(looks, t) {
    const done = [];
    for (const look of looks) {
      const seat = seats.get(look.id);
      if (seat.sat !== null) continue;
      if (t - (seat.at ?? start) > 60_000) seat.hole = true; // the camera was away: perhaps they sat already
      seat.at = t;
      seat.state = look.present ? "book" : "gone";
      seat.sitting = look.present ? [...seat.sitting.filter((s) => t - s.t <= SEATED.ms), { t, crop: look.crop }] : [];
      if (seat.sitting.length < SEATED.looks) continue;
      seat.sat = seat.sitting[0].t;
      const frames = seat.sitting.filter((s) => s.crop);
      seat.sitting = [];
      if (seat.sat - start >= room.lateMinutes * 60_000) done.push({ seat: seat.id, kind: "late", from: start, to: seat.sat, sure: !seat.hole, with: null, never: false, frames });
    }
    return done;
  }

  return {
    /** What this camera shows now. */
    add(looks, t) {
      const known = looks.filter((l) => seats.has(l.id));
      return wake ? wakeUp(known, t) : study(known, t);
    },

    /** A teacher says: everybody reads now. { seat id: usual } of those whose face was seen. */
    reading(t) {
      const found = {};
      for (const seat of seats.values()) {
        const last = seat.faces.filter((f) => t - f.t <= READING_MS);
        if (last.length < LOOKS_MIN) continue;
        found[seat.id] = seat.usual = usualOf(last);
        seat.told = true;
      }
      return found;
    },

    /** The time is over. */
    end(t) {
      if (!wake) return [...seats.values()].map(close).filter(Boolean);
      const all = [...seats.values()];
      // Nobody came at all: no lesson today, or the camera saw nothing.
      if (!all.some((s) => s.sat !== null)) return [];
      return all
        .filter((s) => s.sat === null && s.at !== null && t - s.at <= 60_000)
        .map((s) => ({ seat: s.id, kind: "late", from: start, to: t, sure: false, with: null, never: true, frames: [] }));
    },

    /** Each seat's time so far. */
    sums: () => [...seats.values()].map((s) => ({ seat: s.id, seconds: Object.fromEntries(Object.entries(s.seconds).map(([k, v]) => [k, Math.round(v)])), satAfter: wake && s.sat !== null ? Math.round((s.sat - start) / 1000) : null, unsure: s.hole })),

    states: () => [...seats.values()].map((s) => ({ id: s.id, state: s.state, known: Boolean(s.usual) || s.faces.length >= USUAL_MIN, width: s.faces.at(-1)?.width ?? null, sat: s.sat })),
  };
}

module.exports = { createLesson, stateOf };
