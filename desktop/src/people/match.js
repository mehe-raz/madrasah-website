/**
 * Who is it? Pure rules, desktop/test/people.test.js.
 * The face decides. Clothes, build and height only make a face match a little
 * stronger or weaker; without a face they are never more than "maybe".
 * The limits are a start for the trial, not proven for this madrasah: the page
 * shows how many answers the teachers found right.
 */
const FACE_SAME = 0.363; // OpenCV's own limit for "the same person"
const SURE = { total: 0.5, lead: 0.1, looks: 2 };
const MAYBE = { total: FACE_SAME, lead: 0.05 };
const BODY = { same: 0.7, alone: 0.8, lead: 0.08 }; // clothes: only of the same day
const HEIGHT = { near: 4, far: 12 }; // centimetres

const SAME_FACE = 0.5; // of someone who moved on between two pictures; surer than FACE_SAME, as nothing else speaks for it
const FORGET_MS = 8000; // someone who left the picture
const LOOKS_KEPT = 8;

const like = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const bestLike = (list, numbers) => list.reduce((best, n) => Math.max(best, like(n, numbers)), -1);

function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w <= 0 || h <= 0 ? 0 : (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

/**
 * How well does everybody fit someone seen as `looks` (faces, the best first),
 * `body` and `height`? Best first.
 * people: [{ id, faces: [numbers], bodies: [today's numbers], heightCm }]
 */
function compare({ looks, body, height }, people) {
  return people
    .map((person) => {
      let face = null;
      if (looks.length && person.faces.length) {
        const each = looks.map((l) => bestLike(person.faces, l.numbers)).sort((a, b) => b - a);
        const top = each.slice(0, 3);
        face = top.reduce((sum, v) => sum + v, 0) / top.length;
      }
      const clothes = body && person.bodies.length ? bestLike(person.bodies, body) : null;
      const off = height && person.heightCm ? Math.abs(height - person.heightCm) : null;
      let extra = 0;
      if (clothes !== null && clothes >= BODY.same) extra += 0.04;
      if (off !== null && off <= HEIGHT.near) extra += 0.02;
      if (off !== null && off >= HEIGHT.far) extra -= 0.06;
      return { id: person.id, face, clothes, heightOff: off, total: face === null ? null : face + extra };
    })
    .sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
}

/** "sure", "maybe" or null. `strict` moves the limits, for the whole madrasah. */
function levelOf({ face, total, lead, looks }, strict = 0) {
  if (face < FACE_SAME + strict) return null;
  if (total >= SURE.total + strict && lead >= SURE.lead && looks >= SURE.looks) return "sure";
  return total >= MAYBE.total + strict && lead >= MAYBE.lead ? "maybe" : null;
}

/** { id, level: "sure" | "maybe", by: "face" | "body", ... } or null: nobody we know. */
function decide(seen, people, strict = 0) {
  const all = compare(seen, people);
  const [first, second] = all;
  if (first && first.total !== null && first.face >= FACE_SAME + strict) {
    const why = { looks: seen.looks.length, lead: first.total - (second?.total ?? 0), second: second?.face > 0 ? { id: second.id, face: second.face } : null };
    const level = levelOf({ ...first, ...why }, strict);
    return level && { ...first, ...why, level, by: "face" }; // null: two people fit equally well, no guess
  }
  // A clear face that fits nobody is a stranger, whatever the clothes.
  if (seen.looks.length) return null;
  const dressed = all.filter((p) => p.clothes !== null).sort((a, b) => b.clothes - a.clothes);
  if (dressed[0]?.clothes >= BODY.alone && dressed[0].clothes - (dressed[1]?.clothes ?? 0) >= BODY.lead) {
    return { ...dressed[0], level: "maybe", by: "body", looks: 0, lead: null, second: null };
  }
  return null;
}

/** Follows people from picture to picture, so that one good look is enough. */
function createTracks() {
  let tracks = [];
  let nextId = 0;

  return {
    /** Adds one picture; the people in it, each with a `who` (see decide) or null. */
    see(found, people, now, heightOf = () => null, strict = 0) {
      tracks = tracks.filter((t) => now - t.at < FORGET_MS);
      const pairs = [];
      for (const f of found) {
        for (const t of tracks) {
          const fit = overlap(f.box, t.box);
          // Pictures can be seconds apart: someone walking is somewhere else by then, but has the same face.
          const walked = fit < 0.3 && f.face?.numbers && t.looks.length && bestLike(t.looks.map((l) => l.numbers), f.face.numbers) >= SAME_FACE;
          pairs.push({ f, t, fit: walked ? 0.3 : fit });
        }
      }
      const owner = new Map();
      const taken = new Set();
      for (const { f, t, fit } of pairs.sort((a, b) => b.fit - a.fit)) {
        if (fit < 0.3 || owner.has(f) || taken.has(t)) continue;
        // Two crossing each other: a face that is clearly another one starts anew.
        if (f.face?.numbers && t.looks.length && bestLike(t.looks.map((l) => l.numbers), f.face.numbers) < 0.2) continue;
        owner.set(f, t);
        taken.add(t);
      }
      for (const f of found) {
        let t = owner.get(f);
        if (!t) {
          t = { id: ++nextId, looks: [], body: null, height: null, crop: null };
          tracks.push(t);
          owner.set(f, t);
        }
        t.box = f.box;
        t.at = now;
        if (f.body) t.body = f.body;
        t.height = heightOf(f) ?? t.height;
        if (f.face?.numbers) {
          const worth = f.face.box.w * f.face.front * f.face.score;
          t.looks = [...t.looks, { numbers: f.face.numbers, worth, crop: f.face.crop, width: Math.round(f.face.box.w), sharp: f.face.sharp ?? null }].sort((a, b) => b.worth - a.worth).slice(0, LOOKS_KEPT);
        } else if (f.crop) t.crop = f.crop;
      }
      // Nobody can be in two places: the better match keeps the name.
      // Only those in this picture: who walked away must not hold on to a name.
      const named = new Set();
      const result = [...owner.values()]
        .map((t) => ({ t, who: decide(t, people, strict) }))
        .sort((a, b) => (b.who?.total ?? b.who?.clothes ?? -1) - (a.who?.total ?? a.who?.clothes ?? -1));
      for (const r of result) {
        if (r.who && named.has(r.who.id)) r.who = null;
        if (r.who) named.add(r.who.id);
      }
      return found.map((f) => {
        const { t, who } = result.find((r) => r.t === owner.get(f));
        return { ...f, track: t, who };
      });
    },
  };
}

/**
 * A fixed camera shows a standing person of 170 cm larger near the lower edge
 * than far away. From confirmed people of known height it learns how much.
 * samples: [{ foot, tall, cm }], foot and tall as parts of the picture's height.
 */
function learnHeight(samples) {
  if (samples.length < 6 || new Set(samples.map((s) => s.cm)).size < 2) return null;
  const n = samples.length;
  const ys = samples.map((s) => s.tall / s.cm);
  const mx = samples.reduce((sum, s) => sum + s.foot, 0) / n;
  const my = ys.reduce((sum, y) => sum + y, 0) / n;
  const spread = samples.reduce((sum, s) => sum + (s.foot - mx) ** 2, 0);
  const slope = spread < 1e-4 ? 0 : samples.reduce((sum, s, i) => sum + (s.foot - mx) * (ys[i] - my), 0) / spread;
  const perCm = (foot) => my + slope * (foot - mx);
  const errors = samples.map((s) => Math.abs(s.tall / perCm(s.foot) - s.cm));
  if (errors.some((e) => !(e < 200)) || errors.reduce((sum, e) => sum + e, 0) / n > 6) return null; // the camera was turned, or they sat
  return ({ foot, tall }) => {
    const cm = tall / perCm(foot);
    return cm > 60 && cm < 230 ? Math.round(cm) : null;
  };
}

/** Where a standing, wholly visible person stands and how tall they look; else null. */
function stance({ box, seated }, pictureHeight) {
  const foot = (box.y + box.h) / pictureHeight;
  if (seated || foot > 0.98 || box.y < pictureHeight * 0.01) return null;
  return { foot, tall: box.h / pictureHeight };
}

module.exports = { FACE_SAME, levelOf, like, bestLike, compare, decide, createTracks, learnHeight, stance };
