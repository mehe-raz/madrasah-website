/**
 * The book of decisions: why the program said a name or gave a number, and what
 * kind of mistake it was once a person put it right. Pure rules,
 * desktop/test/people.test.js. Entries hold measurements only: no pictures and
 * no numbers of a face.
 *
 * { at, kind: "name" | "missed" | "split" | "number", camera, right, cause, ... }
 *   name    it said somebody's name, a teacher answered
 *   missed  somebody known came and got a number instead of their name
 *   split   one person had two numbers
 *   number  the pictures under one number, when it got its name
 */
const { FACE_SAME, levelOf } = require("./match");

const SMALL = 64; // pixels
const NEAR = 0.15; // two people this close to each other look alike to it
const JUST = 0.08; // it missed the limit by this little
const FEW = 3; // photos
const SAFE = 0.65; // a match above every limit there is
const BLURRED = 0.5; // of what the right answers usually had
const STEPS = [-0.05, 0, 0.05, 0.1]; // looser ... stricter
const ANSWERS_MIN = 20; // before the limits may be changed

/** How sharp the faces of the right answers were; null while there are too few. */
function usualSharpness(log) {
  const all = log.filter((e) => e.right && e.sharp).map((e) => e.sharp).sort((a, b) => a - b);
  return all.length < 10 ? null : all[all.length >> 1];
}

const badPicture = (m, log) => {
  const usual = usualSharpness(log);
  return Boolean((m.width && m.width < SMALL) || (usual && m.sharp && m.sharp < usual * BLURRED));
};

/**
 * Why was a name wrong? m: the measurements; `real`: { face, photos } of who it
 * was, null for somebody not enrolled.
 */
function whyWrongName(m, real, log, strict = 0) {
  if (m.by === "body") return "CLOTHES";
  if (badPicture(m, log)) return "SMALL_FACE";
  const { level } = m;
  if (m.total > m.face && levelOf({ ...m, total: m.face, lead: m.lead - (m.total - m.face) }, strict) !== level) return "CLOTHES";
  if (real && real.face !== null && m.face - real.face < NEAR) return "LOOK_ALIKE";
  if (real && (real.photos < FEW || (real.face ?? 0) < FACE_SAME)) return "NO_SIDE";
  return m.face > SAFE ? "LOOK_ALIKE" : "TOO_LOOSE"; // no limit would have helped
}

/** Why was somebody known not named? m.face: how well they fitted, m.first: they fitted best. */
function whyMissed(m, log, strict = 0) {
  if (m.face === null) return "NO_SIDE";
  if (badPicture(m, log)) return "SMALL_FACE";
  if (m.face >= FACE_SAME + strict - JUST) return m.first && m.lead >= 0.05 ? "TOO_STRICT" : "LOOK_ALIKE";
  return "NO_SIDE";
}

/** Why did one person get a second number? m.fit: how well it fitted the first one. */
function whySplit(m, log) {
  if (badPicture(m, log)) return "SMALL_FACE";
  return m.fit >= FACE_SAME ? "CAREFUL" : "NO_SIDE";
}

/** Why was a wrong picture under a number? The likeliest reason of all of them. */
function whyMixed(faces) {
  const passed = faces.filter((f) => f.fit !== null && f.fit < 0.4).length;
  return passed * 2 >= faces.length ? "FOLLOWED" : "LOOK_ALIKE";
}

/** What the answers so far would have been with other limits. Only faces: clothes alone have no such limit. */
function tryLimits(log) {
  const names = log.filter((e) => (e.kind === "name" && e.by === "face") || (e.kind === "missed" && e.face !== null));
  return {
    answers: names.length,
    enough: names.length >= ANSWERS_MIN,
    steps: STEPS.map((strict) => {
      const sum = { strict, right: 0, wrong: 0, sureWrong: 0, unnamed: 0 };
      for (const e of names) {
        const level = levelOf(e, strict);
        const good = e.kind === "name" ? e.right : e.first;
        if (!level) sum.unnamed++;
        else if (good) sum.right++;
        else {
          sum.wrong++;
          if (level === "sure") sum.sureWrong++;
        }
      }
      return sum;
    }),
  };
}

/** The mistakes counted, the most frequent first; and each camera's answers. */
function summary(log) {
  const causes = {};
  const cameras = {};
  for (const e of log) {
    const c = (cameras[e.camera.id] ??= { id: e.camera.id, name: e.camera.name, right: 0, wrong: 0 });
    c.name = e.camera.name;
    c[e.right ? "right" : "wrong"]++;
    if (!e.right) causes[e.cause] = (causes[e.cause] ?? 0) + 1;
  }
  return {
    causes: Object.entries(causes).map(([cause, count]) => ({ cause, count })).sort((a, b) => b.count - a.count),
    cameras: Object.values(cameras).sort((a, b) => b.wrong - a.wrong),
  };
}

module.exports = { whyWrongName, whyMissed, whySplit, whyMixed, tryLimits, summary, STEPS };
