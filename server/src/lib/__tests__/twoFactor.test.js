import { describe, it, expect } from "vitest";
import { newSecret, codeAt, matchingStep, lockSecret, unlockSecret, cleanCode, newRecoveryCodes, hashRecovery } from "../twoFactor.js";

// "12345678901234567890" in base32: the key of the RFC 6238 test table.
const RFC_KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("second login code", () => {
  it("gives the same codes as the standard's own table", () => {
    for (const [seconds, code] of [[59, "287082"], [1111111109, "081804"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]]) {
      expect(codeAt(RFC_KEY, Math.floor(seconds / 30))).toBe(code);
    }
  });

  it("allows one step of clock difference and no more", () => {
    const now = 1_800_000_000_000;
    const step = now / 1000 / 30;
    expect(matchingStep(RFC_KEY, codeAt(RFC_KEY, step - 1), now)).toBe(step - 1);
    expect(matchingStep(RFC_KEY, codeAt(RFC_KEY, step + 1), now)).toBe(step + 1);
    expect(matchingStep(RFC_KEY, codeAt(RFC_KEY, step - 2), now)).toBe(null);
  });

  it("makes different 160-bit keys and stores them unreadable", () => {
    const secret = newSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(newSecret()).not.toBe(secret);
    const stored = lockSecret(secret);
    expect(stored).not.toContain(secret);
    expect(unlockSecret(stored)).toBe(secret);
    expect(unlockSecret("AAAA" + stored.slice(4))).toBe(null);
  });

  it("reads Bangla digits and ignores spaces and dashes", () => {
    expect(cleanCode(" ১২৩ ৪৫৬ ")).toBe("123456");
    expect(cleanCode("abcd-efgh-2345")).toBe("ABCDEFGH2345");
  });

  it("stores only hashes of the recovery codes", () => {
    const { codes, stored } = newRecoveryCodes();
    expect(new Set(codes).size).toBe(8);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
      expect(stored).not.toContain(code);
      expect(JSON.parse(stored)).toContain(hashRecovery(code.toLowerCase()));
    }
  });
});
