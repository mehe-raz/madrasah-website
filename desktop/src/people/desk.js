/**
 * What the website's page may ask for, and who may ask: an Admin chooses
 * cameras and enrolls people, a Teacher may only look and check the answers.
 */
const ADMINS = ["Super Admin", "Admin"];
const TEACHERS = [...ADMINS, "Teacher"];
const ASK_AGAIN_MS = 60_000;
const PHOTO_BYTES = 15e6;

const isText = (v, max) => typeof v === "string" && v.length > 0 && v.length <= max;
const jpeg = (data) => (data ? "data:image/jpeg;base64," + Buffer.from(data).toString("base64") : null);

const isCamera = (c) => Number.isInteger(c?.id) && isText(c.name, 200) && /^[\w-]{1,64}$/.test(c.deviceId) && /^\d{1,3}$/.test(c.channel);

function isPerson(p) {
  return (
    (["student", "staff"].includes(p?.kind) ? Number.isInteger(p.refId) : p?.kind === "other" && p.refId === null) && isText(p.name, 200) && typeof p.group === "string" && p.group.length <= 200 &&
    (p.heightCm === null || (p.heightCm >= 60 && p.heightCm <= 230)) && (p.id === undefined || isText(p.id, 64))
  );
}

/** askSite(): the answer of the website's /api/auth/me. */
function createDesk({ people, recognition, askSite, now = Date.now }) {
  let who = null; // { name, role, at }

  async function whoIsIt() {
    if (who && now() - who.at < ASK_AGAIN_MS) return who;
    try {
      const answer = await askSite();
      if (answer.ok) {
        const { user } = await answer.json();
        who = { name: user.name, role: user.role, at: now() };
      } else if (answer.status === 401 || answer.status === 403) who = null;
    } catch {
      // No internet: whoever was logged in still is.
    }
    return who;
  }

  // name: [who may, is the question in order, the work]
  const always = () => true;
  const isId = (id) => isText(id, 64);
  const work = {
    status: [TEACHERS, always, () => ({ ...recognition.status(), people: people.list().length })],
    look: [TEACHERS, Number.isInteger, (id) => {
      const latest = recognition.look(id);
      return latest && { ...latest, picture: jpeg(latest.picture) };
    }],
    names: [TEACHERS, always, () => people.list().map(({ id, name, group }) => ({ id, name, group }))],
    waiting: [TEACHERS, always, () => people.waiting().map((w) => ({ ...w, crop: "data:image/jpeg;base64," + w.crop }))],
    answer: [TEACHERS, (id, personId) => isId(id) && (personId === null || isId(personId)), (id, personId) => recognition.answer(id, personId)],

    // People without a name yet: an admin starts collecting, a teacher sorts them.
    collect: [ADMINS, (permission) => typeof permission === "boolean", (permission, user) => people.setCollecting(permission, user.name)],
    groups: [TEACHERS, always, () => people.groups()],
    groupPhotos: [TEACHERS, isId, (id) => people.groupPhotos(id).map((p) => ({ id: p.id, photo: jpeg(p.photo) }))],
    joinGroups: [TEACHERS, (id, other) => isId(id) && isId(other), (id, other) => people.joinGroups(id, other)],
    removeGroup: [TEACHERS, isId, (id) => people.removeGroup(id)],
    nameGroup: [TEACHERS, (id, who, right, wrong) => isId(id) && (isId(who) || isPerson(who)) && [right, wrong].every((list) => Array.isArray(list) && list.every(isId)), (id, who, right, wrong, user) => {
      if (!right.length) throw new Error("NO_PHOTO");
      people.nameGroup(id, isId(who) ? who : people.save({ ...who, id: undefined }, user.name), right, wrong);
    }],

    log: [TEACHERS, always, () => people.log()],
    setStrict: [ADMINS, Number.isFinite, (strict) => people.setStrict(strict)],

    watch: [ADMINS, (cameras) => Array.isArray(cameras) && cameras.every(isCamera), (cameras) =>
      recognition.watch(cameras.map(({ id, name, deviceId, channel }) => ({ id, name, deviceId, channel })))],
    list: [ADMINS, always, () => people.list()],
    save: [ADMINS, isPerson, (person, user) => people.save(person, user.name)],
    remove: [ADMINS, isId, (id) => people.remove(id)],
    addPhoto: [ADMINS, (id, from) => isId(id) && (Number.isInteger(from) || (from instanceof Uint8Array && from.length <= PHOTO_BYTES)), (id, from) => recognition.enroll(id, from)],
    photo: [ADMINS, (id, photo) => isId(id) && isId(photo), (id, photo) => jpeg(people.photo(id, photo))],
    removePhoto: [ADMINS, (id, photo) => isId(id) && isId(photo), (id, photo) => people.removePhoto(id, photo)],
  };

  /** { ok: the answer } or { error: a code the page has words for } */
  const desk = async (what, args) => {
    if (!Object.hasOwn(work, what)) return { error: "UNKNOWN" };
    const [may, inOrder, doIt] = work[what];
    const user = await whoIsIt();
    if (!user || !may.includes(user.role)) return { error: "NOT_ALLOWED" };
    if (!inOrder(...args)) return { error: "BAD_REQUEST" };
    try {
      return { ok: (await doIt(...args, user)) ?? null };
    } catch (err) {
      if (/^[A-Z_]+$/.test(err.message)) return { error: err.message };
      console.error("[people]", err);
      return { error: "FAILED" };
    }
  };
  /** Somebody logged in or out: ask again who it is. */
  desk.newLogin = () => (who = null);
  return desk;
}

module.exports = { createDesk };
