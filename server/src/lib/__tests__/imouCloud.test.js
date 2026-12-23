import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { sign, findRegion, listDevices, liveAddress, turn, _tokens } from "../imouCloud.js";

const ok = (data) => ({ code: "0", msg: "ok", data });
const account = { appId: "lcdTEST", appSecret: "secret-value", region: "fk" };

// Answers like Imou does; "routes" maps a method to a reply or a function.
let calls;
function fakeImou(routes) {
  calls = [];
  vi.stubGlobal("fetch", async (url, init) => {
    const [, code, method] = url.match(/^https:\/\/openapi(?:-(\w+))?\.easy4ip\.com\/openapi\/(.+)$/);
    const region = code || "intl";
    const body = JSON.parse(init.body);
    calls.push({ region, method, body });
    const route = routes[method];
    const result = typeof route === "function" ? route({ region, params: body.params }) : route;
    return { json: async () => ({ id: body.id, result }) };
  });
}
const methods = () => calls.map((c) => c.method);

beforeEach(() => _tokens.clear());
afterEach(() => vi.unstubAllGlobals());

describe("Imou cloud", () => {
  it("signs like the example in Imou's own documentation", () => {
    expect(sign("test123456789test123456789", 1706511734, "f5a1ae2d-c09c-4d39-a744-83a5c2c653c2")).toBe(
      "xjhCQBoJ9hRDsCjyDcHjtDNzRZ3ZJezcawsfWeiaoxU="
    );
  });

  it("finds the data centre by itself and never sends the secret", async () => {
    fakeImou({ accessToken: ({ region }) => (region === "or" ? ok({ accessToken: "At_1", expireTime: 259176 }) : { code: "SN1004" }) });
    expect(await findRegion("lcdTEST", "secret-value")).toBe("or");
    expect(JSON.stringify(calls)).not.toContain("secret-value");
  });

  it("tries the address most accounts use first", async () => {
    fakeImou({ accessToken: ok({ accessToken: "At_1", expireTime: 259176 }) });
    expect(await findRegion("lcdTEST", "secret-value")).toBe("intl");
    expect(calls).toHaveLength(1);
  });

  it("says which of the two values is wrong", async () => {
    fakeImou({ accessToken: { code: "SN1004" } });
    await expect(findRegion("a", "b")).rejects.toThrow("App ID");
    fakeImou({ accessToken: ({ region }) => ({ code: region === "fk" ? "SN1001" : "SN1004" }) });
    await expect(findRegion("a", "b")).rejects.toThrow("App Secret");
  });

  it("lists every camera with its state", async () => {
    fakeImou({
      accessToken: ok({ accessToken: "At_1", expireTime: 259176 }),
      "v2/device.detail.page": ok({
        deviceList: [
          { deviceId: "SN1", deviceName: "Gate", deviceModel: "IPC-K2", deviceStatus: "online", channelList: [{ channelId: "0", channelName: "Channel 1", channelStatus: "offline" }] },
          { deviceId: "SN2", deviceName: "Yard", deviceStatus: "online" },
        ],
      }),
    });
    expect(await listDevices(account)).toEqual([
      { deviceId: "SN1", channelId: "0", name: "Gate", model: "IPC-K2", online: false },
      { deviceId: "SN2", channelId: "0", name: "Yard", model: "", online: true },
    ]);
  });

  it("uses the address that is already there, small picture and https first", async () => {
    fakeImou({
      accessToken: ok({ accessToken: "At_1", expireTime: 259176 }),
      getLiveStreamInfo: ok({
        streams: [
          { streamId: 0, hls: "https://live.example/hd.m3u8" },
          { streamId: 1, hls: "http://live.example/sd.m3u8" },
          { streamId: 1, hls: "https://live.example/sd.m3u8" },
        ],
      }),
    });
    expect(await liveAddress(account, "SN1", "0")).toBe("https://live.example/sd.m3u8");
    expect(await liveAddress(account, "SN1", "0", "hd")).toBe("https://live.example/hd.m3u8");
    // The token is fetched once and no second address is created.
    expect(methods()).toEqual(["accessToken", "getLiveStreamInfo", "getLiveStreamInfo"]);
  });

  it("creates the address the first time", async () => {
    fakeImou({
      accessToken: ok({ accessToken: "At_1", expireTime: 259176 }),
      getLiveStreamInfo: { code: "LV1002" },
      bindDeviceLive: ({ params }) => ok({ liveStatus: 1, streams: [{ streamId: params.streamId, hls: "http://live.example/new.m3u8" }] }),
    });
    expect(await liveAddress(account, "SN1", "0")).toBe("http://live.example/new.m3u8");
  });

  it("turns the camera one step", async () => {
    fakeImou({ accessToken: ok({ accessToken: "At_1", expireTime: 259176 }), "v2/device.service.invoke": ok({ outputData: {} }) });
    await turn(account, "SN1", "0", "left");
    expect(calls.at(-1).body.params).toMatchObject({ serviceId: "ptz.aim.step", deviceId: "SN1", channelId: "0", inputData: { operator: "1" } });
  });

  it("uses the other way to turn when the model needs it, and says when it cannot turn", async () => {
    const accessToken = ok({ accessToken: "At_1", expireTime: 259176 });
    fakeImou({ accessToken, "v2/device.service.invoke": ({ params }) => (params.serviceId === "ptz.aim.step" ? { code: "DV2116" } : ok({})) });
    await turn(account, "SN1", "0", "down");
    expect(calls.at(-1).body.params).toMatchObject({ serviceId: "ptz.aim.relative", inputData: { horizontal: "0", vertical: "-0.5" } });
    fakeImou({ accessToken, "v2/device.service.invoke": { code: "DV2003" } });
    await expect(turn(account, "SN1", "0", "up")).rejects.toThrow("ঘোরানো যায় না");
    fakeImou({ accessToken, "v2/device.service.invoke": { code: "DV2103" } });
    await expect(turn(account, "SN1", "0", "up")).rejects.toThrow("অফলাইন");
  });

  it("gets a new token when Imou drops the old one", async () => {
    let n = 0;
    fakeImou({
      accessToken: () => ok({ accessToken: `At_${++n}`, expireTime: 259176 }),
      getLiveStreamInfo: ({ params }) =>
        params.token === "At_1" ? { code: "TK1002" } : ok({ streams: [{ streamId: 1, hls: "https://live.example/a.m3u8" }] }),
    });
    expect(await liveAddress(account, "SN1", "0")).toBe("https://live.example/a.m3u8");
  });

  it("explains an offline camera and a used-up quota", async () => {
    const accessToken = ok({ accessToken: "At_1", expireTime: 259176 });
    fakeImou({ accessToken, getLiveStreamInfo: { code: "DV1007" } });
    await expect(liveAddress(account, "SN1", "0")).rejects.toThrow("অফলাইন");
    fakeImou({ accessToken, getLiveStreamInfo: { code: "LV1005" }, bindDeviceLive: ok({ liveStatus: 3, streams: [] }) });
    await expect(liveAddress(account, "SN1", "0")).rejects.toThrow("ফ্রি সীমা শেষ");
  });
});
