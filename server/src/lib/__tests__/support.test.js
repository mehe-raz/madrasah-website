import { describe, it, expect } from "vitest";
import { cleanText, statusAfterMessage, snippet, CATEGORIES, LIMITS } from "../support";

describe("support message rules", () => {
  it("an institution message waits for the platform, a platform reply waits for the institution", () => {
    expect(statusAfterMessage("institution")).toBe("open");
    expect(statusAfterMessage("platform")).toBe("answered");
  });

  it("cleanText trims, normalises line endings, strips control characters and caps length", () => {
    expect(cleanText("  hi\r\nthere  ", 100)).toBe("hi\nthere");
    expect(cleanText("a\u0000b\u0007c", 100)).toBe("abc");
    expect(cleanText("x".repeat(50), 10)).toHaveLength(10);
    expect(cleanText(null, 10)).toBe("");
  });

  it("snippet flattens whitespace and shortens long text", () => {
    expect(snippet("a\n\n b   c")).toBe("a b c");
    expect(snippet("x".repeat(300), 20)).toHaveLength(20);
  });

  it("exposes the fixed categories and limits the UI and API share", () => {
    expect(CATEGORIES).toEqual(["data", "billing", "technical", "other"]);
    expect(LIMITS.body).toBe(4000);
  });
});
