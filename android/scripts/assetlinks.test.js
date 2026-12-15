// চালাতে (প্রজেক্টের রুট থেকে): node --test android/scripts/assetlinks.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildAssetLinks, normalizeFingerprint } = require("./assetlinks");

const FP1 = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase().padStart(2, "0")).join(":");
const FP2 = Array.from({ length: 32 }, (_, i) => (i + 64).toString(16).toUpperCase().padStart(2, "0")).join(":");

test("builds the entry Chrome expects", () => {
  const out = buildAssetLinks([], "com.madrasah.erp", [FP1]);
  assert.deepEqual(out, [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: "com.madrasah.erp", sha256_cert_fingerprints: [FP1] },
    },
  ]);
});

test("lower-case fingerprints are normalised and duplicates removed", () => {
  assert.equal(normalizeFingerprint(` ${FP1.toLowerCase()} `), FP1);
  const out = buildAssetLinks([], "com.madrasah.erp", [FP1.toLowerCase(), FP1]);
  assert.deepEqual(out[0].target.sha256_cert_fingerprints, [FP1]);
});

test("re-running for the same package replaces it and keeps other apps", () => {
  const first = buildAssetLinks([], "com.madrasah.alamin", [FP1]);
  const second = buildAssetLinks(first, "com.madrasah.erp", [FP1]);
  assert.equal(second.length, 2);
  const third = buildAssetLinks(second, "com.madrasah.erp", [FP2]);
  assert.equal(third.length, 2);
  assert.deepEqual(third.find((e) => e.target.package_name === "com.madrasah.erp").target.sha256_cert_fingerprints, [FP2]);
  assert.deepEqual(third.find((e) => e.target.package_name === "com.madrasah.alamin").target.sha256_cert_fingerprints, [FP1]);
});

test("rejects a bad package, a bad fingerprint, no fingerprint and a non-array file", () => {
  assert.throws(() => buildAssetLinks([], "Not A Package", [FP1]), /package/);
  assert.throws(() => buildAssetLinks([], "com.madrasah.erp", ["12:34"]), /ফিঙ্গারপ্রিন্ট/);
  assert.throws(() => buildAssetLinks([], "com.madrasah.erp", []), /অন্তত/);
  assert.throws(() => buildAssetLinks({}, "com.madrasah.erp", [FP1]), /array/);
});
