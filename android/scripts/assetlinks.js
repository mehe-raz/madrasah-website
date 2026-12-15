#!/usr/bin/env node
// ============================================================================
// android/scripts/assetlinks.js
// ============================================================================
// অ্যাপের package ও সাইনিং-কী-র SHA-256 ফিঙ্গারপ্রিন্ট থেকে
// server/well-known/assetlinks.json বানায় (সার্ভার সেটি /.well-known/assetlinks.json
// ঠিকানায় দেয়)। এটাই সাইট ↔ অ্যাপ সম্পর্ক: এটা মিললে অ্যাপ ফুল-স্ক্রিন খোলে,
// না মিললে উপরে ব্রাউজারের ঠিকানা-বার দেখা যায়।
//
// ব্যবহার (প্রজেক্টের রুট থেকে):
//   node android/scripts/assetlinks.js <package> <SHA256> [<SHA256> ...]
//   node android/scripts/assetlinks.js com.madrasah.erp 14:6D:E9:...:A7 AA:BB:...
//
// একই ফাইলে একাধিক অ্যাপ (একাধিক প্রতিষ্ঠান) থাকতে পারে — একই package আবার দিলে
// তার ফিঙ্গারপ্রিন্ট বদলে যায়, অন্য package ছোঁয়া হয় না। কোনো dependency লাগে না।
// ============================================================================

const fs = require("fs");
const path = require("path");

const FINGERPRINT_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const PACKAGE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const RELATION = "delegate_permission/common.handle_all_urls";
const DEFAULT_FILE = path.join(__dirname, "..", "..", "server", "well-known", "assetlinks.json");

function normalizeFingerprint(raw) {
  return String(raw).trim().toUpperCase();
}

// existing: আগের ফাইলের পার্স করা তালিকা। ফেরত দেয় নতুন তালিকা (existing বদলায় না)।
function buildAssetLinks(existing, packageName, fingerprints) {
  if (!PACKAGE_RE.test(packageName)) {
    throw new Error(`package নাম বৈধ নয়: ${packageName} (যেমন com.madrasah.erp)`);
  }
  const prints = [...new Set(fingerprints.map(normalizeFingerprint))];
  if (!prints.length) throw new Error("অন্তত একটা SHA-256 ফিঙ্গারপ্রিন্ট দিতে হবে");
  for (const p of prints) {
    if (!FINGERPRINT_RE.test(p)) {
      throw new Error(`ফিঙ্গারপ্রিন্ট বৈধ নয়: ${p} (৩২ জোড়া হেক্স, কোলন দিয়ে, যেমন 14:6D:E9:…)`);
    }
  }
  if (!Array.isArray(existing)) throw new Error("বিদ্যমান assetlinks.json একটা তালিকা (array) হতে হবে");

  const others = existing.filter((entry) => entry?.target?.package_name !== packageName);
  return [
    ...others,
    {
      relation: [RELATION],
      target: { namespace: "android_app", package_name: packageName, sha256_cert_fingerprints: prints },
    },
  ];
}

function readExisting(file) {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8").trim();
  return text ? JSON.parse(text) : [];
}

function main(argv) {
  const [packageName, ...fingerprints] = argv;
  if (!packageName || fingerprints.length === 0) {
    console.error("ব্যবহার: node android/scripts/assetlinks.js <package> <SHA256> [<SHA256> ...]");
    process.exit(1);
  }
  const file = process.env.ASSETLINKS_FILE || DEFAULT_FILE;
  const result = buildAssetLinks(readExisting(file), packageName, fingerprints);
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`লেখা হয়েছে: ${file}`);
  console.log(`${packageName} → ${fingerprints.length}টি ফিঙ্গারপ্রিন্ট (মোট ${result.length}টি অ্যাপ)`);
  console.log("এবার সার্ভার ডিপ্লয় করুন, তারপর https://<আপনার-ডোমেইন>/.well-known/assetlinks.json খুলে দেখুন।");
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`ত্রুটি: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { buildAssetLinks, normalizeFingerprint };
