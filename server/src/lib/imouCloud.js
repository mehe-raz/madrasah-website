/**
 * Imou Open Platform (international) client: the "Imou সরাসরি" camera path.
 * Only this server talks to Imou; the browser never sees the App Secret, the
 * token or the real video address (whoever has that address can watch).
 *
 * Rules followed (https://open.imoulife.com/book/05-api/):
 *   sign = base64(HMAC-SHA256("time:..,nonce:..,appSecret:..", hex(sha256(appSecret))))
 *   accessToken lasts about 3 days, so it is kept in memory and reused.
 *   An App ID belongs to one data centre; findRegion() tries them all, so the
 *   Admin is never asked which one it is.
 */
const crypto = require("crypto");

// "intl" is what Imou's own Home Assistant integration uses for most accounts.
const HOSTS = {
  intl: "openapi.easy4ip.com",
  sg: "openapi-sg.easy4ip.com",
  fk: "openapi-fk.easy4ip.com",
  or: "openapi-or.easy4ip.com",
};
const STREAMS = { hd: 0, sd: 1 }; // Imou makes both; SD is small and saves the free data
// One press moves the camera one step. Some models only take a relative move
// (speed and time); which one is tried second, as Imou's own integration does.
const STEP = { left: "1", right: "2", up: "3", down: "4" };
const RELATIVE = { left: ["-0.5", "0"], right: ["0.5", "0"], up: ["0", "0.5"], down: ["0", "-0.5"] };
const NO_STEP = new Set(["DV1019", "DV1026", "DV2001", "DV2003", "DV2004", "DV2116"]);
const TOKEN_GONE = new Set(["TK1002", "TK1003"]);
const NO_LIVE_YET = new Set(["LV1002", "LV1005"]);

const MESSAGES = {
  SN1001: "App Secret মিলছে না — Imou-র পাতা থেকে আবার কপি করে বসান",
  SN1002: "সার্ভারের সময় Imou-র সঙ্গে মিলছে না, একটু পরে আবার চেষ্টা করুন",
  SN1004: "এই App ID Imou-তে পাওয়া যায়নি — আবার কপি করে বসান",
  DV1007: "ক্যামেরা অফলাইন — বিদ্যুৎ ও ওয়াই-ফাই দেখুন",
  DV1020: "ক্যামেরা অফলাইন — বিদ্যুৎ ও ওয়াই-ফাই দেখুন",
  DV1009: "ক্যামেরা এখন ব্যস্ত, একটু পরে আবার চেষ্টা করুন",
  DV1011: "ক্যামেরাটি আপনার Imou অ্যাকাউন্টে আর নেই",
  DV1028: "ক্যামেরাটি আপনার Imou অ্যাকাউন্টে আর নেই",
  OP1009: "এই ক্যামেরা দেখার অনুমতি নেই — Imou অ্যাপের মালিক অ্যাকাউন্ট দিয়ে যুক্ত করুন",
  LV1004: "ক্যামেরার ভিডিও এনক্রিপশন চালু আছে — Imou অ্যাপে ক্যামেরার সেটিংস থেকে বন্ধ করুন",
  DV1047: "ক্যামেরার ভিডিও এনক্রিপশন চালু আছে — Imou অ্যাপে ক্যামেরার সেটিংস থেকে বন্ধ করুন",
  DV2011: "এই ক্যামেরা ঘোরানোর অনুমতি নেই — Imou অ্যাপের মালিক অ্যাকাউন্ট দিয়ে যুক্ত করুন",
  DV2102: "ক্যামেরা অফলাইন — বিদ্যুৎ ও ওয়াই-ফাই দেখুন",
  DV2103: "ক্যামেরা অফলাইন — বিদ্যুৎ ও ওয়াই-ফাই দেখুন",
  LV1008: "Imou-র ডেভেলপার পাতায় আপনার প্রোফাইল সম্পূর্ণ করতে হবে",
  OP1011: "Imou-র ফ্রি ব্যবহারের সীমা শেষ হয়েছে",
  OP1013: "Imou-র এই মাসের ফ্রি সীমা শেষ, আগামী মাসের ১ তারিখে আবার চলবে। একই ওয়াই-ফাইতে অ্যাপ বা সফটওয়্যার দিয়ে এখনো দেখা যাবে",
  OP1014: "আজকের জন্য Imou-র সীমা শেষ, কাল আবার চলবে",
  FL1001: "Imou-র ফ্রি ব্যবহারের সীমা শেষ হয়েছে",
  FL1002: "Imou-র এই মাসের ফ্রি সীমা শেষ, আগামী মাসের ১ তারিখে আবার চলবে। একই ওয়াই-ফাইতে অ্যাপ বা সফটওয়্যার দিয়ে এখনো দেখা যাবে",
};

class ImouError extends Error {
  constructor(code, message) {
    super(message || MESSAGES[code] || `Imou থেকে সাড়া ঠিক আসেনি (${code})`);
    this.code = code;
    this.status = 502;
  }
}

function sign(appSecret, time, nonce) {
  const password = crypto.createHash("sha256").update(appSecret).digest("hex");
  return crypto
    .createHmac("sha256", password)
    .update(`time:${time},nonce:${nonce},appSecret:${appSecret}`)
    .digest("base64");
}

// Requests not yet written down by lib/imouUsage.js: appId -> how many.
const calls = new Map();
function takeCalls(appId) {
  const count = calls.get(appId) || 0;
  calls.delete(appId);
  return count;
}

async function post(account, method, params) {
  const time = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomUUID();
  let result;
  try {
    const response = await fetch(`https://${HOSTS[account.region]}/openapi/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system: { ver: "1.0", appId: account.appId, sign: sign(account.appSecret, time, nonce), time, nonce },
        id: crypto.randomUUID(),
        params,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    result = (await response.json()).result;
  } catch (e) {
    console.error(`imou ${method}:`, e.message);
    throw new ImouError("NETWORK", "Imou-র সার্ভারে পৌঁছানো যায়নি, একটু পরে আবার চেষ্টা করুন");
  }
  // SN1004: a data centre that does not know this App ID cannot charge it.
  if (String(result?.code) !== "SN1004") calls.set(account.appId, (calls.get(account.appId) || 0) + 1);
  if (String(result?.code) !== "0") throw new ImouError(String(result?.code || "EMPTY"));
  return result.data || {};
}

const tokens = new Map(); // account -> { token, until }

// The secret is part of the key: a changed secret must be checked again.
const tokenKey = (a) => crypto.createHash("sha256").update(`${a.region}|${a.appId}|${a.appSecret}`).digest("hex");

async function accessToken(account) {
  const id = tokenKey(account);
  const kept = tokens.get(id);
  if (kept && kept.until > Date.now()) return kept.token;
  const data = await post(account, "accessToken", {});
  if (!data.accessToken) throw new ImouError("EMPTY");
  // Renewed an hour early.
  tokens.set(id, { token: data.accessToken, until: Date.now() + (Number(data.expireTime) - 3600) * 1000 });
  return data.accessToken;
}

async function call(account, method, params) {
  try {
    return await post(account, method, { token: await accessToken(account), ...params });
  } catch (e) {
    if (!TOKEN_GONE.has(e.code)) throw e;
    tokens.delete(tokenKey(account));
    return post(account, method, { token: await accessToken(account), ...params });
  }
}

/** The data centre this App ID works in. Throws the most useful error if none. */
async function findRegion(appId, appSecret) {
  let failure = null;
  for (const region of Object.keys(HOSTS)) {
    try {
      await accessToken({ appId, appSecret, region });
      return region;
    } catch (e) {
      // "No such App ID" is what every wrong data centre says.
      if (!failure || failure.code === "SN1004") failure = e;
    }
  }
  throw failure;
}

/** Every camera (channel) of the connected account. */
async function listDevices(account) {
  const found = [];
  for (let page = 1; page <= 4; page++) {
    const { deviceList = [] } = await call(account, "v2/device.detail.page", {
      page,
      pageSize: 50,
      source: "bindAndShare",
    });
    for (const device of deviceList) {
      const channels = device.channelList?.length ? device.channelList : [{ channelId: "0" }];
      for (const channel of channels) {
        const several = channels.length > 1 && channel.channelName;
        found.push({
          deviceId: String(device.deviceId),
          channelId: String(channel.channelId ?? "0"),
          name: [device.deviceName || device.deviceModel || device.deviceId, several].filter(Boolean).join(" — "),
          model: device.deviceModel || "",
          online: (channel.channelStatus || device.deviceStatus) === "online",
        });
      }
    }
    if (deviceList.length < 50) break;
  }
  return found;
}

function pickAddress(streams, quality) {
  const usable = (streams || []).filter((s) => /^https?:\/\//.test(s?.hls || ""));
  const score = (s) => (Number(s.streamId) === STREAMS[quality] ? 2 : 0) + (s.hls.startsWith("https:") ? 1 : 0);
  return usable.sort((a, b) => score(b) - score(a))[0]?.hls || null;
}

async function existingAddress(account, camera, quality) {
  try {
    return pickAddress((await call(account, "getLiveStreamInfo", camera)).streams, quality);
  } catch (e) {
    if (NO_LIVE_YET.has(e.code)) return null;
    throw e;
  }
}

/** The camera's live (HLS) address, created the first time. A secret: never send it to a browser. */
async function liveAddress(account, deviceId, channelId, quality = "sd") {
  const camera = { deviceId, channelId };
  const ready = await existingAddress(account, camera, quality);
  if (ready) return ready;

  let made = null;
  try {
    made = await call(account, "bindDeviceLive", { ...camera, streamId: STREAMS[quality] });
  } catch (e) {
    if (e.code !== "LV1001") throw e; // someone else made it a moment ago
  }
  if (made?.liveStatus === 3) throw new ImouError("FL1002");
  const address = pickAddress(made?.streams, quality) || (await existingAddress(account, camera, quality));
  if (!address) throw new ImouError("EMPTY", "ক্যামেরার ভিডিওর ঠিকানা পাওয়া যায়নি, একটু পরে আবার চেষ্টা করুন");
  return address;
}

/** Moves the camera one step: left, right, up or down. */
async function turn(account, deviceId, channelId, direction) {
  const move = (serviceId, inputData) =>
    call(account, "v2/device.service.invoke", { deviceId, channelId, serviceId, inputData });
  try {
    await move("ptz.aim.step", { operator: STEP[direction], zoom: "1" });
  } catch (e) {
    if (!NO_STEP.has(e.code)) throw e;
    const [horizontal, vertical] = RELATIVE[direction];
    try {
      await move("ptz.aim.relative", { horizontal, vertical, zoom: "0", duration: 500 });
    } catch (e2) {
      if (!NO_STEP.has(e2.code)) throw e2;
      throw new ImouError(e2.code, "এই ক্যামেরা এদিকে ঘোরানো যায় না");
    }
  }
}

async function readProperties(account, deviceId, properties) {
  return (await call(account, "v2/device.property.get", { deviceId, properties })).properties || {};
}

const writeProperties = (account, deviceId, properties) => call(account, "v2/device.property.set", { deviceId, properties });

/** A service of the whole device, not of one channel. */
const invoke = (account, deviceId, serviceId, inputData) => call(account, "v2/device.service.invoke", { deviceId, serviceId, inputData });

const VOLUME = "audio.volume.level";

/** The camera's own loudspeaker as loud as it goes; false if this model has no such setting. */
async function loudest(account, deviceId) {
  let now;
  try {
    now = (await readProperties(account, deviceId, [VOLUME]))[VOLUME];
  } catch (e) {
    if (["DV1019", "DV1026", "DV2001", "DV2003"].includes(e.code)) return false;
    throw e;
  }
  // The top is 5, 3 or 2, by model; a number that is too high is refused.
  for (const top of [5, 3, 2]) {
    try {
      await writeProperties(account, deviceId, { [VOLUME]: typeof now === "number" ? top : String(top) });
      return true;
    } catch (e) {
      if (e.code !== "DV2004") throw e;
    }
  }
  return false;
}

async function sirenService(account, deviceId, channelId, service, inputData) {
  try {
    await call(account, "v2/device.service.invoke", {
      deviceId,
      channelId,
      serviceId: `detection.siren.${service}`,
      inputData,
    });
  } catch (e) {
    if (["DV1019", "DV1026", "DV2001", "DV2003"].includes(e.code)) {
      throw new ImouError(e.code, "এই ক্যামেরায় সফটওয়্যার থেকে সাইরেন বাজানো যায় না");
    }
    throw e;
  }
}

/** Starts the siren. The caller stops it; "seconds" is only the camera's own limit. */
async function sirenOn(account, deviceId, channelId, seconds) {
  // Not every model has its own limit; those that have one may stop too early.
  await sirenService(account, deviceId, channelId, "duration", { time: seconds }).catch(() => {});
  const now = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(); // Bangladesh time
  await sirenService(account, deviceId, channelId, "start", {
    clientLocalTime: now.slice(0, 19).replace(/[-:]/g, ""), // 20261224T080000
  });
}

const sirenOff = (account, deviceId, channelId) => sirenService(account, deviceId, channelId, "stop", {});

module.exports = {
  takeCalls, call, post, readProperties, writeProperties, invoke, loudest, sirenOn, sirenOff, sign, findRegion, listDevices, liveAddress, turn, ImouError, _tokens: tokens };
