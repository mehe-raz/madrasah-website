/**
 * People nobody has named yet: "person 1", "person 2"... Pure rules,
 * desktop/test/people.test.js. A mistake that splits one person in two is easily
 * put right by the teacher; two people in one number is worse, so when in doubt
 * somebody gets a new number.
 */
const { bestLike } = require("./match");

const LOOKS_FIRST = 3; // a face seen once may be a picture on the wall or a mistake
const SAME = 0.5;
const LEAD = 0.08;
const ASK_SAME = 0.4; // "perhaps the same person?"
const FACE_MIN = 48; // pixels
const SCORE_MIN = 0.8;
const FACES_MAX = 10; // per number
const NEW_SIDE = 0.88; // more alike than this: the same side once more
const STILL_THEM = 0.25; // less: the camera followed somebody else

/** How alike are two sets of faces? The mean of the best three. */
function alike(a, b) {
  if (!a.length || !b.length) return 0;
  const top = a.map((n) => bestLike(b, n)).sort((x, y) => y - x).slice(0, 3);
  return top.reduce((sum, v) => sum + v, 0) / top.length;
}

/**
 * Whose number is this? groups: [{ id, faces: [numbers] }]; `busy` are the
 * numbers of others in the same picture. The group's id, "new", or null: wait.
 */
function chooseGroup(looks, groups, busy) {
  if (looks.length < LOOKS_FIRST) return null;
  const all = groups.map((g) => ({ id: g.id, fit: alike(looks, g.faces) })).sort((a, b) => b.fit - a.fit);
  const [first, second] = all.filter((g) => !busy.has(g.id));
  return first && first.fit >= SAME && first.fit - (second?.fit ?? 0) >= LEAD ? first.id : "new";
}

const isGoodFace = (face) => Boolean(face?.numbers) && face.box.w >= FACE_MIN && face.score >= SCORE_MIN;

/** Does this face show a side that the number has not got yet? */
function isNewSide(faces, numbers) {
  if (!faces.length) return true;
  const fit = bestLike(faces, numbers);
  return faces.length < FACES_MAX && fit < NEW_SIDE && fit >= STILL_THEM;
}

module.exports = { alike, chooseGroup, isGoodFace, isNewSide, ASK_SAME };
