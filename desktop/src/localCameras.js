/**
 * Cameras on the same network as this computer, for the website's camera page
 * (docs/CAMERA_GUIDE.md): finds them, keeps their Safety Code encrypted on this
 * computer only, and sends the pictures to the page. Nothing goes over the internet.
 */
const fs = require("fs");
const dgram = require("dgram");
const net = require("net");
const os = require("os");
const { watch, identify } = require("./rtsp");
const { speak } = require("./talk");

const PORT = 554;
const KNOCK_MS = 1200;
const KNOCK_AT_ONCE = 64; // more, and Wi-Fi loses some
const ASK_PORT = 37810;
const ASK_AT_MS = [0, 500, 1200, 2200];
const ASK_FOR_MS = 3500;

/** Every address beside this computer's own ones (home networks: the last number differs). */
function neighbours(interfaces = os.networkInterfaces()) {
  const found = new Set();
  for (const list of Object.values(interfaces)) {
    for (const { family, internal, address } of list || []) {
      if (family !== "IPv4" || internal || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) continue;
      const start = address.slice(0, address.lastIndexOf(".") + 1);
      for (let n = 1; n < 255; n++) if (start + n !== address) found.add(start + n);
    }
  }
  return [...found];
}

/** The camera maker's own "who is there?" (Dahua, so Imou too): a 32-byte head and JSON. */
function question() {
  const text = Buffer.from('{ "method" : "DHDiscover.search", "params" : { "mac" : "", "uni" : 1 } }\n');
  const head = Buffer.alloc(32);
  head[0] = 0x20;
  head.write("DHIP", 4);
  head.writeUInt32LE(text.length, 16);
  head.writeUInt32LE(text.length, 24);
  return Buffer.concat([head, text]);
}

/**
 * The address of the camera with this serial number, or null. Needs no password.
 * The RTSP login does not do for this: newer cameras say a made-up name there.
 */
function askSerial(deviceId, { hosts = neighbours(), port = ASK_PORT } = {}) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const timers = [];
    const done = (host) => {
      timers.forEach(clearTimeout);
      socket.close();
      resolve(host);
    };
    socket.once("error", () => done(null));
    socket.on("message", (answer, from) => {
      const serial = (answer.toString("latin1").match(/"SerialNo"\s*:\s*"([^"]*)"/) || [])[1];
      if (serial && serial.toUpperCase() === deviceId.toUpperCase()) done(from.address);
    });
    socket.bind(0, () => {
      // Each address by itself: not every router passes a broadcast on.
      const ask = () => hosts.forEach((host) => socket.send(question(), port, host, () => {}));
      for (const at of ASK_AT_MS) timers.push(setTimeout(ask, at));
      timers.push(setTimeout(() => done(null), ASK_FOR_MS));
    });
  });
}

function knock(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(KNOCK_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** [{ host, realm }] for every camera that answers. */
async function search(hosts = neighbours(), port = PORT) {
  const waiting = [...hosts];
  const open = [];
  const worker = async () => {
    for (let host = waiting.shift(); host; host = waiting.shift()) if (await knock(host, port)) open.push(host);
  };
  await Promise.all(Array.from({ length: KNOCK_AT_ONCE }, worker));
  const cameras = await Promise.all(open.map(async (host) => ({ host, realm: await identify(host, port) })));
  return cameras.filter((c) => c.realm !== null);
}

/**
 * For cameras that did not answer askSerial(): which of them is this one? Older
 * ones say their serial number (15 characters) at the login. If none does and
 * only one camera is there, it is that one.
 */
function pick(cameras, deviceId) {
  const exact = cameras.find((c) => c.realm.toUpperCase().includes(deviceId.toUpperCase()));
  if (exact) return exact.host;
  const saysAnotherSerial = (c) => /login to [0-9A-Z]{15}$/i.test(c.realm);
  return cameras.length === 1 && !saysAnotherSerial(cameras[0]) ? cameras[0].host : null;
}

/** The Safety Codes, encrypted by Windows for this user: { deviceId: { code, host } }. */
function createStore(file, safeStorage) {
  const before = file + ".old";
  const read = (from) => {
    try {
      return JSON.parse(safeStorage.decryptString(fs.readFileSync(from)));
    } catch {
      return null;
    }
  };
  const readAll = () => read(file) ?? read(before) ?? {};
  const writeAll = (all) => {
    if (!safeStorage.isEncryptionAvailable()) return false;
    // Whole or not at all: an update may end the program at any moment.
    fs.writeFileSync(file + ".new", safeStorage.encryptString(JSON.stringify(all)));
    if (read(file)) fs.copyFileSync(file, before);
    fs.renameSync(file + ".new", file);
    return true;
  };
  return {
    get: (deviceId) => readAll()[deviceId] || {},
    set: (deviceId, change) => {
      const all = readAll();
      const now = { ...all[deviceId], ...change };
      if (JSON.stringify(now) === JSON.stringify(all[deviceId])) return true;
      return writeAll({ ...all, [deviceId]: now });
    },
  };
}

/** What the page may ask for. `send(id, message)` delivers to the page. */
function createLocalCameras({ store, port = PORT, askPort, hosts, talkPort }) {
  const open = new Map(); // id -> close()
  const talks = new Set();
  let nextId = 0;

  const hostOf = async (deviceId) => {
    const found = (await askSerial(deviceId, { hosts, port: askPort })) || pick(await search(hosts, port), deviceId);
    if (found) store.set(deviceId, { host: found });
    return found;
  };

  return {
    /** Is it on this network, and may its code be used? `saved`: there is one, but the camera refused it. */
    async find(deviceId) {
      const host = await hostOf(deviceId);
      const { code, refused } = store.get(deviceId);
      return { here: Boolean(host), ready: Boolean(host && code && !refused), saved: Boolean(code) };
    },
    saveCode: (deviceId, code) => store.set(deviceId, { code, refused: false }),
    /** A camera that is locked for a while refuses the right code too. */
    retryCode: (deviceId) => store.set(deviceId, { refused: false }),
    async open({ deviceId, channel, quality }, send) {
      const { code, host, refused } = store.get(deviceId);
      if (!code || !host) return { error: "NO_ANSWER" };
      if (refused) return { error: "WRONG_CODE" };
      const id = ++nextId;
      try {
        const session = await watch(
          { host, port, channel, quality, password: code },
          (picture) => send(id, { key: picture.key, time: picture.time, data: picture.data }),
          () => {
            open.delete(id);
            send(id, { ended: true });
          }
        );
        open.set(id, session.close);
        return { id, codec: session.codec };
      } catch (e) {
        if (e.code === "WRONG_CODE") store.set(deviceId, { refused: true }); // kept, but not repeated by itself
        return { error: e.code || "NO_ANSWER" };
      }
    },
    /**
     * Rings this WAV through the camera's loudspeaker. "" once it rings, else why not:
     * NO_CODE, WRONG_CODE, or an error of talk.js. `onEnd(why)` if it breaks off later.
     */
    async say({ deviceId, channel, wav, seconds }, onEnd = () => {}) {
      const { code, host, refused } = store.get(deviceId);
      if (!code) return "NO_CODE";
      if (refused) return "WRONG_CODE";
      const at = (address) => speak({ host: address, port: talkPort, channel, password: code, wav, seconds });
      const elsewhere = async () => {
        const found = await hostOf(deviceId); // the router may have given it a new address
        if (!found) throw Object.assign(new Error(), { code: "NO_ANSWER" });
        return at(found);
      };
      try {
        // A wrong login here is not remembered: watching may work with the same code.
        const talk = await (host ? at(host).catch((e) => (e.code === "NO_ANSWER" ? elsewhere() : Promise.reject(e))) : elsewhere());
        talks.add(talk);
        talk.done.then(() => "", (e) => e.code || "CLOSED").then((why) => {
          talks.delete(talk);
          if (why) onEnd(why);
        });
        return "";
      } catch (e) {
        return e.code || "NO_ANSWER";
      }
    },
    sayNothing() {
      for (const talk of talks) talk.stop();
    },
    close(id) {
      open.get(id)?.();
      open.delete(id);
    },
    closeAll() {
      for (const close of open.values()) close();
      open.clear();
    },
  };
}

module.exports = { createLocalCameras, createStore, neighbours, askSerial, search, pick };
