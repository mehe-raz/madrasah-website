import { describe, it, expect } from "vitest";
import { kioskKey, isKioskKey, isKioskToken, sha256 } from "../kioskKey.js";

describe("kiosk access", () => {
  it("a pairing key is tied to the secret and the nonce", () => {
    expect(isKioskKey("abc", "n1", kioskKey("abc", "n1"))).toBe(true);
    expect(isKioskKey("abc", "n2", kioskKey("abc", "n1"))).toBe(false);
    expect(isKioskKey("abc", "n1", undefined)).toBe(false);
  });
  it("a token must match the stored hash", () => {
    expect(isKioskToken(sha256("t"), "t")).toBe(true);
    expect(isKioskToken(sha256("t"), "u")).toBe(false);
    expect(isKioskToken(null, "t")).toBe(false);
  });
});
