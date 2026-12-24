import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const h = require("../cameraHosts.js");
const { signStreamToken } = require("../cameraStreamAuth.js");
const tenantContext = require("../../tenantContext.js");

const pass = (institution, cameras) => ({ institution, cameras });
const me = (host, cameras) => ({ host, name: host, cameras });
const wanted = { camera: "CAM1", channel: "0", quality: "hd", offer: "offer" };

describe("the institution's own camera server", () => {
  beforeEach(() => h._hosts.clear());

  it("gets the viewer's offer, and the viewer its answer", async () => {
    const open = h.wait(pass("one", ["CAM1"]), me("pc", ["CAM1"]));
    const viewer = h.ask("one", wanted);
    const [request] = await open.requests;
    expect(request).toMatchObject(wanted);
    expect(h.reply("two", request.id, { answer: "x" })).toBe(false); // another institution
    expect(h.reply("one", request.id, { answer: "sdp" })).toBe(true);
    expect(await viewer).toEqual({ answer: "sdp" });
    expect(h.reply("one", request.id, { answer: "again" })).toBe(false);
  });

  it("keeps a request that comes between two questions", async () => {
    await h.wait(pass("one", ["CAM1"]), me("pc", ["CAM1"]), 5).requests;
    void h.ask("one", wanted, 500);
    expect(await h.wait(pass("one", ["CAM1"]), me("pc", ["CAM1"])).requests).toHaveLength(1);
  });

  it("serves only its own institution and the cameras in its token", () => {
    h.wait(pass("one", ["CAM1"]), me("pc", ["CAM1", "CAM2"]), 50);
    expect(h.canServe("one", "CAM1")).toBe(true);
    expect(h.canServe("one", "CAM2")).toBe(false);
    expect(h.canServe("two", "CAM1")).toBe(false);
    expect(h.serversOf("one")).toEqual([{ name: "pc", cameras: ["CAM1"] }]);
    expect(h.serversOf("two")).toEqual([]);
  });

  it("goes to the next device when one says no or nothing", async () => {
    expect(await h.ask("one", wanted)).toEqual({ error: "NO_HOST" });
    const a = h.wait(pass("one", ["CAM1"]), me("a", ["CAM1"]));
    const b = h.wait(pass("one", ["CAM1"]), me("b", ["CAM1"]));
    const viewer = h.ask("one", wanted, 100);
    await a.requests; // and says nothing
    const [request] = await b.requests;
    h.reply("one", request.id, { answer: "b" });
    expect(await viewer).toEqual({ answer: "b" });
  });

  it("accepts only its own kind of token", () => {
    const token = tenantContext.run({ institution: { code: "one" } }, () => h.signHostToken(["CAM1"]));
    expect(h.readHostToken(token)).toMatchObject({ institution: "one", cameras: ["CAM1"] });
    expect(h.readHostToken(signStreamToken(1))).toBe(null);
    expect(h.readHostToken("x")).toBe(null);
  });
});
