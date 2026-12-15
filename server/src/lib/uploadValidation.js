// Validates an uploaded file by what it actually is, not by what the client
// says it is. routes/uploads.js used to trust the MIME text in the data URL
// ("data:image/png;base64,..."), so anything could be labelled image/*
// (including image/svg+xml, which can carry scripts). Here the allowed type
// is decided from the file's own leading bytes ("magic numbers"), and the
// declared MIME must agree with it.
// docs/MOBILE_SECURITY_REPORT.md #৪.

// detected type -> MIME types a client may legitimately declare for it
const ALLOWED = {
  jpeg: ["image/jpeg", "image/jpg", "image/pjpeg"],
  png: ["image/png"],
  gif: ["image/gif"],
  webp: ["image/webp"],
  pdf: ["application/pdf"],
};

function startsWith(buf, bytes, offset = 0) {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

function ascii(buf, offset, text) {
  return startsWith(buf, [...text].map((c) => c.charCodeAt(0)), offset);
}

/** Returns "jpeg" | "png" | "gif" | "webp" | "pdf", or null if unrecognised. */
function detectFileType(buf) {
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (ascii(buf, 0, "GIF87a") || ascii(buf, 0, "GIF89a")) return "gif";
  if (ascii(buf, 0, "RIFF") && ascii(buf, 8, "WEBP")) return "webp";
  if (ascii(buf, 0, "%PDF-")) return "pdf";
  return null;
}

/**
 * @param {string} declaredMime MIME text from the data URL
 * @param {string} base64 the base64 payload
 * @returns {{ ok: true, kind: string, isImage: boolean } | { ok: false, error: string }}
 */
function validateUpload(declaredMime, base64) {
  // Only the first bytes are needed to identify the file.
  const head = Buffer.from(String(base64 || "").slice(0, 64), "base64");
  const kind = detectFileType(head);
  if (!kind) {
    return { ok: false, error: "Only JPEG, PNG, WebP or GIF images, or PDF files are allowed" };
  }
  if (!ALLOWED[kind].includes(String(declaredMime || "").toLowerCase())) {
    return { ok: false, error: "File content does not match its declared type" };
  }
  return { ok: true, kind, isImage: kind !== "pdf" };
}

module.exports = { validateUpload, detectFileType };
