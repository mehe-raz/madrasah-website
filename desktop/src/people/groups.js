/**
 * People nobody has named yet: "person 1", "person 2"... Pure rules,
 * desktop/test/people.test.js. A mistake that splits one person in two is easily
 * put right by the teacher; two people in one number is worse, so when in doubt
 * somebody gets a new number.
 *
 * A kept face: { numbers, quality }.
 */
const { bestLike, like } = require("./match");

const LOOKS_FIRST = 3; // a face seen once may be a picture on the wall or a mistake
const SAME = 0.5;
const LEAD = 0.08;
const ASK_SAME = 0.4; // "perhaps the same person?"
const FACE_MIN = 48; // pixels
const SCORE_MIN = 0.8;
const FACES_MAX = 10; // per number
const NEW_SIDE = 0.88; // more alike than this: the same side once more
const STILL_THEM = 0.25; // less: the camera followed somebody else
const BETTER = 1.25; // a picture this much sharper takes the other's place
const CLOTHES = { same: 0.85, face: 0.2, others: 2 };

/** How alike are two sets of faces? The mean of the best three. */
function alike(a, b) {
  if (!a.length || !b.length) return 0;
  const top = a.map((n) => bestLike(b, n)).sort((x, y) => y - x).slice(0, 3);
  return top.reduce((sum, v) => sum + v, 0) / top.length;
}

/**
 * Whose number is this? groups: [{ id, faces: [numbers] }]; `busy` are the
 * numbers of others in the same picture. Null: wait. Else { id, fit, to, second }:
 * the group's id or "new", and how well the nearest and the next one fitted.
 */
function chooseGroup(looks, groups, busy) {
  if (looks.length < LOOKS_FIRST) return null;
  const all = groups.map((g) => ({ id: g.id, fit: alike(looks, g.faces) })).sort((a, b) => b.fit - a.fit);
  const [first, second] = all.filter((g) => !busy.has(g.id));
  const same = first && first.fit >= SAME && first.fit - (second?.fit ?? 0) >= LEAD;
  return { id: same ? first.id : "new", fit: first?.fit ?? null, to: first?.id ?? null, second: second?.fit ?? null };
}

const isGoodFace = (face) => Boolean(face?.numbers) && face.box.w >= FACE_MIN && face.score >= SCORE_MIN;

const qualityOf = (face) => (face.sharp ?? face.box?.w ?? 1) * (face.score ?? 1);

/**
 * Where does this face go? "add", the place of a kept one that it is better
 * than, or null: nothing new. When all places are taken, the worse of the two
 * most alike makes room for a side that was not there yet.
 */
function placeFor(faces, { numbers, quality }) {
  if (!faces.length) return "add";
  const fits = faces.map((f) => like(f.numbers, numbers));
  const fit = Math.max(...fits);
  const nearest = fits.indexOf(fit);
  if (fit < STILL_THEM) return null;
  if (fit >= NEW_SIDE) return quality > faces[nearest].quality * BETTER ? nearest : null;
  if (faces.length < FACES_MAX) return "add";
  let twins = { fit, i: null };
  for (let i = 0; i < faces.length; i++)
    for (let j = 0; j < i; j++) {
      const both = like(faces[i].numbers, faces[j].numbers);
      if (both > twins.fit) twins = { fit: both, i: faces[i].quality < faces[j].quality ? i : j };
    }
  return twins.i;
}

/**
 * Perhaps one person, by today's clothes and build? Only a question for the
 * teacher. groups: [{ day, bodies, beside: [ids seen in the same picture] }],
 * faceFits[i][j]. Where many wear the same, clothes say nothing.
 */
function sameClothes(groups, faceFits) {
  const pairs = groups.map(() => []);
  groups.forEach((a, i) => {
    for (let j = 0; j < i; j++) {
      const b = groups[j];
      if (a.day !== b.day || !a.bodies.length || !b.bodies.length) continue;
      if (Math.max(...a.bodies.map((n) => bestLike(b.bodies, n))) < CLOTHES.same) continue;
      pairs[i].push(j);
      pairs[j].push(i);
    }
  });
  return pairs.map((list, i) =>
    list.length > CLOTHES.others ? [] : list.filter((j) => pairs[j].length <= CLOTHES.others && !groups[i].beside.includes(groups[j].id) && !groups[j].beside.includes(groups[i].id) && faceFits[i][j] >= CLOTHES.face)
  );
}

module.exports = { alike, chooseGroup, isGoodFace, placeFor, qualityOf, sameClothes, ASK_SAME };
