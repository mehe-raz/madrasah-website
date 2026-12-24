/**
 * Recognising people with the madrasah's own cameras (a trial, docs/PEOPLE_RECOGNITION.md):
 * the cameras' video goes to the hidden engine window, its findings are compared
 * with the enrolled people, and a teacher checks the answers.
 */
const { createLocalCameras } = require("../localCameras");
const { chooseGroup, isGoodFace } = require("./groups");
const { compare, createTracks, decide, learnHeight, stance, bestLike } = require("./match");

const AGAIN_MS = 15_000; // a camera that went away
const HD_AGAIN_MS = 10 * 60_000; // it may only have been a bad connection
const CHECKED_MS = 30 * 60_000; // after a teacher's answer, do not ask about the same person at once
const CAMERAS_MAX = 4;
const SETUP_MS = 60_000; // a camera shown while an admin marks the seats

function createRecognition({ people, classes = null, cameraStore, startEngine, cameraOptions = {}, now = Date.now }) {
  // Its own connections: leaving the camera page must not end them.
  const network = createLocalCameras({ store: cameraStore, ...cameraOptions });
  const watched = new Map(); // camera id -> { camera, state, tracks, latest, ... }
  const checked = new Map(); // "person camera" -> time
  let engine = null;
  let starting = null;
  let failed = false;

  const getEngine = () => {
    starting ??= (async () => {
      let tell;
      const ready = new Promise((r) => (tell = r));
      const started = await startEngine({
        onSeen: seen,
        onState(id, state) {
          if (id === null) {
            tell(state);
            if (state === "ENGINE_FAILED") {
              failed = true;
              engine = starting = null;
            }
            return;
          }
          const w = watched.get(id);
          if (!w) return;
          if (state === "READY") w.state = "ON";
          else if (w.quality === "hd") {
            void connect(w, "sd"); // the small picture is often of a kind it can show
            w.timer = setTimeout(() => void connect(w), HD_AGAIN_MS);
          } else w.state = state;
        },
      });
      if ((await ready) !== "READY") {
        started.stop();
        engine = starting = null;
        throw new Error("ENGINE_FAILED");
      }
      failed = false;
      return (engine = started);
    })();
    starting.catch(() => (starting = null));
    return starting;
  };

  async function connect(w, quality = "hd") {
    clearTimeout(w.timer);
    w.close?.();
    w.quality = quality;
    w.state = "CONNECTING";
    const go = ++w.go;
    const over = () => watched.get(w.camera.id) !== w || w.go !== go;
    const later = (state) => {
      if (over()) return;
      w.state = state;
      clearTimeout(w.timer);
      w.timer = setTimeout(() => void connect(w), AGAIN_MS);
    };
    const { deviceId, channel, id } = w.camera;
    const place = await network.find(deviceId);
    if (over()) return;
    if (!place.here) return later("NOT_FOUND");
    if (!place.ready) return later(place.saved ? "WRONG_CODE" : "NO_CODE"); // until somebody enters it
    let first = true;
    const early = [];
    const opened = await network.open({ deviceId, channel: Number(channel) || 0, quality }, (_id, message) => {
      if (over()) return;
      if (first) early.push(message);
      else pass(message);
    });
    const pass = (message) => {
      engine?.video(id, message);
      if (message.ended) later("NOT_FOUND");
    };
    if (opened.error === "WRONG_CODE") return later("WRONG_CODE"); // not tried again before somebody enters it: that would lock the camera
    if (opened.error) return later("NOT_FOUND");
    if (over()) return network.close(opened.id);
    w.close = () => network.close(opened.id);
    engine?.video(id, { codec: opened.codec });
    first = false;
    early.forEach(pass);
  }

  function seen(id, { width, height, people: found, picture, took, seats = [] }) {
    const w = watched.get(id);
    if (!w) return;
    if (seats.length) classes?.seen(id, seats);
    if (!w.everybody) return void (w.latest = { at: now(), width, height, took, picture, people: [] });
    const heightOf = learnHeight(people.heights(id));
    const known = people.known();
    const names = new Map(known.map((p) => [p.id, p.name]));
    const result = w.tracks.see(found, known, now(), (f) => {
      const s = heightOf && stance(f, height);
      return s ? heightOf(s) : null;
    }, people.strict());
    w.latest = {
      at: now(),
      width,
      height,
      took,
      picture,
      people: result.map(({ box, face, who }) => ({
        box: face?.box ?? box,
        faceWidth: face ? Math.round(face.box.w) : 0,
        who: who && { name: names.get(who.id), level: who.level, by: who.by, face: who.face },
      })),
    };
    if (people.collecting()) giveNumbers(result, w.camera, known);
    for (const r of result) {
      const { who, track } = r;
      if (!who) continue; // a stranger: nothing is kept, unless an admin is collecting
      if (who.level === "sure" && r.body) people.wears(who.id, r.body);
      const key = `${who.id} ${id}`;
      if (now() - (checked.get(key) ?? -Infinity) < CHECKED_MS) continue;
      const look = track.looks[0];
      const crop = look?.crop ?? track.crop;
      if (!crop) continue;
      people.wait({ ...who, personId: who.id, camera: { id, name: w.camera.name }, crop, numbers: look?.numbers ?? null, width: look?.width ?? null, sharp: look?.sharp ?? null, body: track.body, stance: stance(r, height) });
    }
  }

  /** Everybody without a name gets a number, and each new side of the face is kept. */
  function giveNumbers(result, camera, known) {
    const strangers = result.filter((r) => !r.who && isGoodFace(r.face));
    const busy = new Set(result.map((r) => r.track.group).filter(Boolean));
    for (const { track, face, body } of strangers) {
      track.group ??= pickNumber(track, camera, busy, known);
      if (!track.group) continue;
      busy.add(track.group);
      if (!people.addSide(track.group, face, { body, beside: [...busy] })) track.group = null; // named or deleted meanwhile
    }
  }

  function pickNumber(track, camera, busy, known) {
    const why = chooseGroup(track.looks.map((l) => l.numbers), people.groupFaces(), busy);
    if (!why) return null;
    if (why.id !== "new") {
      people.cameBack(why.id, why.fit);
      return why.id;
    }
    // Should they have been named? Kept until somebody says who it is.
    const fits = compare(track, known).filter((p) => p.face !== null);
    const near = fits.slice(0, 3).map(({ id, face, total }, i) => ({ id, face, total, lead: i ? null : total - (fits[1]?.total ?? 0), looks: track.looks.length }));
    const { width, sharp } = track.looks[0];
    return people.newGroup({ id: camera.id, name: camera.name }, { why, near, width, sharp });
  }

  const stopCamera = (id) => {
    const w = watched.get(id);
    if (!w) return;
    watched.delete(id);
    clearTimeout(w.timer);
    w.close?.();
    engine?.video(id, { ended: true });
  };

  /**
   * The cameras an admin chose for recognising people, those of the lessons
   * that are on now (classes.js), and one an admin is marking seats on.
   */
  const setup = new Map(); // camera id -> { camera, until }
  async function sync() {
    const wanted = new Map();
    const want = (camera) => wanted.get(camera.id) ?? (wanted.size < CAMERAS_MAX && wanted.set(camera.id, { camera, everybody: false, seats: [] }).get(camera.id));
    for (const { camera, seats } of classes?.due() ?? []) Object.assign(want(camera) || {}, { seats });
    for (const [id, { camera, until }] of setup) until < now() ? setup.delete(id) : want(camera);
    for (const camera of people.cameras()) Object.assign(want(camera) || {}, { everybody: true });

    for (const id of [...watched.keys()]) if (!wanted.has(id)) stopCamera(id);
    if (!wanted.size) return;
    await getEngine();
    for (const [id, { camera, everybody, seats }] of wanted) {
      engine?.video(id, { wishes: { everybody, seats } });
      if (watched.has(id)) {
        watched.get(id).everybody = everybody;
        continue;
      }
      const w = { camera, everybody, state: "CONNECTING", tracks: createTracks(), latest: null, go: 0 };
      watched.set(id, w);
      void connect(w);
    }
  }

  return {
    /** What a camera shows, for marking the seats; keeps it on for a minute. */
    async setup(camera) {
      const isNew = !setup.has(camera.id);
      setup.set(camera.id, { camera, until: now() + SETUP_MS });
      if (isNew) await sync();
      const w = watched.get(camera.id);
      return w ? { state: w.state, latest: w.latest } : { state: "NOT_FOUND", latest: null };
    },

    /** A part of what a camera shows now (0 to 1), from its full size. */
    async zoom(cameraId, box) {
      if (!watched.has(cameraId)) return null;
      return (await (await getEngine()).ask({ zoom: cameraId, box })).photo ?? null;
    },

    /** Goes on with the cameras an admin chose before the program was closed; begins and ends lessons. */
    sync,

    /** Recognises people on these cameras and no others. */
    async watch(cameras) {
      people.setCameras(cameras.slice(0, CAMERAS_MAX));
      await sync();
    },

    status: () => ({
      failed,
      cameras: [...watched.values()].filter((w) => w.everybody).map(({ camera, state, quality, latest }) => ({ id: camera.id, name: camera.name, state, quality, took: latest?.took ?? null })),
      waiting: people.waiting().length,
      score: people.score(),
      missed: people.missed(),
      decisions: people.lastDecision(),
      collecting: people.collecting(),
      groups: people.groupCount(),
    }),

    look: (cameraId) => watched.get(cameraId)?.latest ?? null,

    /** Adds a photo of exactly one person: its bytes, or a camera's id for what it shows now. */
    async enroll(personId, from) {
      const result = await (await getEngine()).ask(from);
      if (result.error) return { error: result.error };
      const { people: found, photo } = result;
      const faces = found.filter((p) => p.face);
      if (faces.length > 1) return { error: "MANY_FACES" };
      const one = faces[0] ?? (found.length === 1 ? found[0] : null);
      if (!one) return { error: found.length ? "MANY_FACES" : "NOBODY" };
      if (one.face && !one.face.clear) return { error: "SMALL_FACE" };
      const numbers = one.face?.numbers ?? null;

      // Mixed-up photos would spoil every later answer: say so at once.
      let warning = null;
      if (numbers) {
        const known = people.known();
        const own = known.find((p) => p.id === personId)?.faces ?? [];
        const other = decide({ looks: [{ numbers }, { numbers }], body: null, height: null }, known.filter((p) => p.id !== personId));
        if (other?.level === "sure" && other.face > bestLike(own, numbers)) warning = { code: "LIKE_ANOTHER", name: known.find((p) => p.id === other.id).name };
        else if (own.length && bestLike(own, numbers) < 0.25) warning = { code: "UNLIKE_THE_OTHERS" };
      }
      const id = people.addPhoto(personId, { photo, face: numbers, body: one.body ?? null });
      return { id, face: Boolean(numbers), warning };
    },

    answer(id, personId) {
      const entry = people.waiting().find((w) => w.id === id);
      const done = people.answer(id, personId);
      if (entry && done) checked.set(`${personId ?? entry.personId} ${entry.camera.id}`, now());
      return done;
    },

    stop() {
      people.flush();
      classes?.stop();
      for (const id of [...watched.keys()]) stopCamera(id);
      engine?.stop();
      engine = starting = null;
    },
  };
}

module.exports = { createRecognition };
