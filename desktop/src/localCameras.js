/**
 * Cameras on the same network as this computer, for the website's camera page
 * (docs/CAMERA_GUIDE.md): finds them, keeps their Safety Code encrypted on this
 * computer only, and sends the pictures to the page. Nothing goes over the internet.
 */
const fs = require("fs");
const net = require("net");
const os = require("os");
const { watch, identify } = require("./rtsp");

const PORT = 554;
const KNOCK_MS = 700;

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
  const open = await Promise.all(hosts.map(async (host) => ((await knock(host, port)) ? host : null)));
  const cameras = await Promise.all(open.filter(Boolean).map(async (host) => ({ host, realm: await identify(host, port) })));
  return cameras.filter((c) => c.realm !== null);
}

/**
 * Which of them is this one? Imou cameras say their serial number. If none says
 * a serial number and only one camera is there, it is that one.
 */
function pick(cameras, deviceId) {
  const exact = cameras.find((c) => c.realm.toUpperCase().includes(deviceId.toUpperCase()));
  if (exact) return exact.host;
  const saysAnotherSerial = (c) => /login to [0-9A-Z]{10,}/i.test(c.realm);
  return cameras.length === 1 && !saysAnotherSerial(cameras[0]) ? cameras[0].host : null;
}

/** The Safety Codes, encrypted by Windows for this user: { deviceId: { code, host } }. */
function createStore(file, safeStorage) {
  const readAll = () => {
    try {
      return JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
    } catch {
      return {};
    }
  };
  const writeAll = (all) => {
    if (!safeStorage.isEncryptionAvailable()) return false;
    fs.writeFileSync(file, safeStorage.encryptString(JSON.stringify(all)));
    return true;
  };
  return {
    get: (deviceId) => readAll()[deviceId] || {},
    set: (deviceId, change) => {
      const all = readAll();
      all[deviceId] = { ...all[deviceId], ...change };
      return writeAll(all);
    },
  };
}

/** What the page may ask for. `send(id, message)` delivers to the page. */
function createLocalCameras({ store, port = PORT, hosts }) {
  const open = new Map(); // id -> close()
  let nextId = 0;

  const hostOf = async (deviceId) => {
    // Its last address first: quick, and right unless the router changed it.
    const { host } = store.get(deviceId);
    if (host) {
      const realm = (await knock(host, port)) ? await identify(host, port) : null;
      if (realm !== null && pick([{ host, realm }], deviceId)) return host;
    }
    const found = pick(await search(hosts, port), deviceId);
    if (found) store.set(deviceId, { host: found });
    return found;
  };

  return {
    /** Is it on this network, and is its code known? */
    async find(deviceId) {
      const host = await hostOf(deviceId);
      return { here: Boolean(host), ready: Boolean(host && store.get(deviceId).code) };
    },
    saveCode: (deviceId, code) => store.set(deviceId, { code }),
    async open({ deviceId, channel, quality }, send) {
      const { code, host } = store.get(deviceId);
      if (!code || !host) return { error: "NO_ANSWER" };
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
        if (e.code === "WRONG_CODE") store.set(deviceId, { code: "" }); // ask again, do not repeat it
        return { error: e.code || "NO_ANSWER" };
      }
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

module.exports = { createLocalCameras, createStore, neighbours, search, pick };
