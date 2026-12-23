import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

// require, not import: the modules must share one tenantContext.
const require = createRequire(import.meta.url);
const { seal, open } = require("../secretBox.js");
const { signStreamToken, verifyStreamToken, mediaLink, openAddress } = require("../cameraStreamAuth.js");
const tenantContext = require("../../tenantContext.js");
const cameraStream = require("../../routes/cameraStream.js");

const inside = (code, fn) => tenantContext.run({ institution: { code } }, fn);

describe("camera links", () => {
  it("seals a value for one purpose only", () => {
    const sealed = seal("hello", "a");
    expect(sealed).not.toContain("hello");
    expect(seal("hello", "a")).toBe(sealed);
    expect(open(sealed, "a")).toBe("hello");
    expect(open(sealed, "b")).toBe(null);
    expect(open("A" + (sealed[0] === "A" ? "B" : "A") + sealed.slice(2), "a")).toBe(null);
    expect(open(undefined, "a")).toBe(null);
  });

  it("works for one camera of one institution", () => {
    const token = inside("one", () => signStreamToken(5));
    expect(inside("one", () => verifyStreamToken(token, 5))).toBeTruthy();
    expect(inside("one", () => verifyStreamToken(token, 6))).toBe(null);
    expect(inside("two", () => verifyStreamToken(token, 5))).toBe(null);

    const link = inside("one", () => mediaLink(5, "https://real.example/x.m3u8", token));
    expect(link).not.toContain("real.example");
    const u = new URL(link, "http://site").searchParams.get("u");
    expect(inside("one", () => openAddress(5, u))).toBe("https://real.example/x.m3u8");
    expect(inside("one", () => openAddress(6, u))).toBe(null);
    expect(inside("two", () => openAddress(5, u))).toBe(null);
  });

  it("replaces every address in a playlist", () => {
    const text = [
      "#EXTM3U",
      '#EXT-X-MAP:URI="init.mp4"',
      "#EXTINF:2,",
      "seg1.ts?proto=https",
      "/abs/seg2.ts",
      "https://other.example/seg3.ts",
      "",
    ].join("\n");
    expect(cameraStream.rewritePlaylist(text, "https://cam.example/a/b/list.m3u8?x=1", (u) => `<${u}>`)).toBe(
      [
        "#EXTM3U",
        '#EXT-X-MAP:URI="<https://cam.example/a/b/init.mp4>"',
        "#EXTINF:2,",
        "<https://cam.example/a/b/seg1.ts?proto=https>",
        "<https://cam.example/abs/seg2.ts>",
        "<https://other.example/seg3.ts>",
        "",
      ].join("\n")
    );
  });
});
