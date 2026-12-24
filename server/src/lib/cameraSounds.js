// An Imou camera's siren with another sound (docs/CAMERA_GUIDE.md). The camera
// fetches the file once and keeps it; before ringing, the one wanted is chosen.
// Written from Imou's documentation (audio.ring.*). Many models cannot do this.
const jwt = require("jsonwebtoken");
const { JWT_SECRET } = require("../middleware/auth");
const tenantContext = require("../tenantContext");
const imou = require("./imouCloud");

const PURPOSE = "alarm-sound";
const LIST = "audio.ring.alarmConfig";
const CANNOT = new Set(["DV1019", "DV1026", "DV2001", "DV2003"]);
const ASK_AGAIN_MS = 24 * 60 * 60 * 1000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

const able = new Map(); // camera -> { can, until }
const chosen = new Set(); // cameras that now have one of our sounds instead of the siren

const deviceKey = (account, deviceId) => `${account.appId}/${deviceId}`;

/** Where a camera can fetch the sound, for an hour; null if this server has no public address. */
function soundLink(key) {
  const site = process.env.RENDER_EXTERNAL_HOSTNAME
    ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}`
    : (process.env.CLIENT_ORIGIN || "").split(",")[0].trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(site)) return null;
  const institution = tenantContext.get()?.institution?.code || "";
  return `${site}/api/alarm-sound/${jwt.sign({ key, institution, purpose: PURPOSE }, JWT_SECRET, { expiresIn: 3600 })}/sound.wav`;
}

function readLink(token) {
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    return payload.purpose === PURPOSE ? payload : null;
  } catch {
    return null;
  }
}

/** Does this model take sounds of our own? Throws if it cannot be asked now. */
async function canPlay(account, deviceId) {
  const id = deviceKey(account, deviceId);
  const known = able.get(id);
  if (known && known.until > Date.now()) return known.can;
  let can = false;
  try {
    const { "audio.ring.maxCount": count } = await imou.readProperties(account, deviceId, ["audio.ring.maxCount"]);
    can = Number(count?.customCnt) > 0;
    if (can) able.set(`${id} most`, Number(count.customCnt));
  } catch (e) {
    if (!CANNOT.has(e.code)) throw e;
  }
  able.set(id, { can, until: Date.now() + ASK_AGAIN_MS });
  return can;
}

const readList = async (account, deviceId) => {
  const list = (await imou.readProperties(account, deviceId, [LIST]))[LIST];
  return Array.isArray(list) ? list : [];
};
// Our own number for a sound is part of its name: Imou's list counts differently.
const ours = (entry) => String(entry.name).match(/^erp-(\d+)-(.+)$/);

/** Puts the sound into the camera if it is not there yet; its place in the list. */
async function upload(account, deviceId, { key, link }) {
  const find = (list) => list.findIndex((e) => ours(e)?.[2] === key);
  let list = await readList(account, deviceId);
  if (find(list) < 0) {
    if (!link) throw new imou.ImouError("NO_ADDRESS", "সার্ভারের ঠিকানা জানা নেই, তাই ক্যামেরায় আওয়াজ পাঠানো যায়নি");
    const mine = list.filter(ours);
    const custom = list.filter((e) => String(e.ringMode) === "1").length;
    if (mine.length && custom >= (able.get(`${deviceKey(account, deviceId)} most`) ?? Infinity)) {
      await imou.invoke(account, deviceId, "audio.ring.delete", { index: Number(ours(mine[0])[1]) });
    }
    const used = new Set(mine.map((e) => Number(ours(e)[1])));
    let index = 200;
    while (used.has(index)) index++;
    await imou.invoke(account, deviceId, "audio.ring.add", { index, name: `erp-${index}-${key}`, url: link, type: "0", relateType: "0" });
    // The camera fetches it now. State 0: ready.
    for (let tries = 6; ; tries--) {
      await wait(2000);
      list = await readList(account, deviceId);
      if (String(list[find(list)]?.state) === "0") break;
      if (tries <= 1) throw new imou.ImouError("NO_SOUND", "ক্যামেরা আওয়াজটা নিতে পারেনি");
    }
  }
  return { list, at: find(list) };
}

const choose = (account, deviceId, list, at) =>
  imou.writeProperties(account, deviceId, { [LIST]: list.map((e, i) => ({ ...e, ringSet: i === at ? 1 : 0 })) });

/** From now on the siren sounds like this. */
async function use(account, deviceId, own) {
  if (!(await canPlay(account, deviceId))) throw new imou.ImouError("CANNOT", "এই মডেলের ক্যামেরা নিজের সাইরেন ছাড়া অন্য আওয়াজ বাজাতে পারে না");
  const { list, at } = await upload(account, deviceId, own);
  chosen.add(deviceKey(account, deviceId));
  await choose(account, deviceId, list, at);
}

/** The camera's own siren again. */
async function useSiren(account, deviceId) {
  const id = deviceKey(account, deviceId);
  if (!chosen.has(id)) return;
  const list = await readList(account, deviceId);
  await choose(account, deviceId, list, list.findIndex((e) => String(e.ringMode) === "0"));
  chosen.delete(id);
}

module.exports = { soundLink, readLink, canPlay, upload, use, useSiren, _forget: () => (able.clear(), chosen.clear()) };
