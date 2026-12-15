import { describe, it, expect } from "vitest";
import { validateUpload } from "../uploadValidation.js";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

const JPEG = b64([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, ...ascii("JFIF")]);
const PNG = b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const GIF = b64(ascii("GIF89a....."));
const WEBP = b64([...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WEBPVP8 ")]);
const PDF = b64(ascii("%PDF-1.7\n"));
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");

describe("validateUpload", () => {
  it("accepts real JPEG, PNG, GIF, WebP and PDF with a matching declared type", () => {
    expect(validateUpload("image/jpeg", JPEG)).toMatchObject({ ok: true, kind: "jpeg", isImage: true });
    expect(validateUpload("image/png", PNG)).toMatchObject({ ok: true, kind: "png" });
    expect(validateUpload("image/gif", GIF)).toMatchObject({ ok: true, kind: "gif" });
    expect(validateUpload("image/webp", WEBP)).toMatchObject({ ok: true, kind: "webp" });
    expect(validateUpload("application/pdf", PDF)).toMatchObject({ ok: true, kind: "pdf", isImage: false });
  });

  it("rejects SVG even when labelled as an image", () => {
    expect(validateUpload("image/svg+xml", SVG).ok).toBe(false);
    expect(validateUpload("image/png", SVG).ok).toBe(false);
  });

  it("rejects a file whose bytes do not match the declared type", () => {
    expect(validateUpload("image/png", JPEG)).toEqual({
      ok: false,
      error: "File content does not match its declared type",
    });
    expect(validateUpload("application/pdf", PNG).ok).toBe(false);
  });

  it("rejects empty and non-base64 payloads", () => {
    expect(validateUpload("image/png", "").ok).toBe(false);
    expect(validateUpload("image/png", undefined).ok).toBe(false);
  });
});
