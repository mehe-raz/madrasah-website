import { describe, it, expect, afterEach } from "vitest";
import { isAllowedOrigin } from "../allowedOrigins.js";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("isAllowedOrigin", () => {
  it("allows only configured origins", () => {
    process.env.CLIENT_ORIGIN = "https://school.example.com/";
    process.env.PLATFORM_ROOT_DOMAIN = "myapp.com";
    expect(isAllowedOrigin("https://school.example.com")).toBe(true);
    expect(isAllowedOrigin("https://a.myapp.com")).toBe(true);
    expect(isAllowedOrigin("https://evil.vercel.app")).toBe(false);
    expect(isAllowedOrigin("https://evilmyapp.com")).toBe(false);
  });
});
