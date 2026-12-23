/**
 * Rule for two people editing the same record (offline edit sync).
 *
 * An offline edit carries `_base`: the value each changed field had on the
 * phone when the person opened the record. When the edit reaches the server:
 *   - the field still equals its base      -> nobody else touched it, apply.
 *   - the field already equals the new one -> same result (e.g. a resend), apply.
 *   - anything else                         -> someone changed it meanwhile:
 *                                              refuse the WHOLE edit (409).
 * Fields the other person changed and this edit did not touch are never
 * affected, because an offline edit only carries the fields it changed.
 *
 * Edits without `_base` ("keep mine", older app versions) keep the old "last save wins" rule.
 */

// Big or unordered values (photos, JSON documents) would give false conflicts.
const UNCHECKED_FIELDS = ["documents", "studentPhoto", "photo"];

// Shown to the person who has to choose.
const FIELD_NAMES = {
  name: "নাম", nameEn: "ইংরেজি নাম", roll: "রোল", class: "শ্রেণি", section: "শাখা", dept: "বিভাগ", type: "ধরন", status: "অবস্থা",
  admissionNumber: "ভর্তি নম্বর", admissionDate: "ভর্তির তারিখ", academicYear: "শিক্ষাবর্ষ", session: "সেশন", dateOfBirth: "জন্মতারিখ",
  birthRegistrationNumber: "জন্মনিবন্ধন নম্বর", fingerprintId: "আঙুলের আইডি", cardUid: "কার্ড নম্বর", gender: "লিঙ্গ", religion: "ধর্ম", blood: "রক্তের গ্রুপ",
  fatherName: "পিতার নাম", fatherMobile: "পিতার মোবাইল", fatherOccupation: "পিতার পেশা", motherName: "মাতার নাম", motherMobile: "মাতার মোবাইল",
  motherOccupation: "মাতার পেশা", guardianName: "অভিভাবকের নাম", guardianRelationship: "অভিভাবকের সম্পর্ক", guardianMobile: "অভিভাবকের মোবাইল",
  presentAddress: "বর্তমান ঠিকানা", permanentAddress: "স্থায়ী ঠিকানা", district: "জেলা", upazila: "উপজেলা", postOffice: "ডাকঘর", village: "গ্রাম",
  previousInstitution: "আগের প্রতিষ্ঠান", previousClass: "আগের শ্রেণি", fee: "মাসিক বেতন", due: "বকেয়া", discount: "ছাড়", para: "পারা", phone: "মোবাইল",
  designation: "পদ", joiningDate: "যোগদানের তারিখ", note: "নোট", userId: "লগইন অ্যাকাউন্ট", shiftId: "শিফট",
  category: "ক্যাটাগরি", cat: "ক্যাটাগরি", amount: "পরিমাণ", date: "তারিখ", method: "মাধ্যম",
};

function norm(value) {
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "").trim();
}

function findEditConflicts(current, changes, base) {
  if (!base || typeof base !== "object") return [];
  const conflicts = [];
  for (const field of Object.keys(changes || {})) {
    if (UNCHECKED_FIELDS.includes(field)) continue;
    if (!Object.prototype.hasOwnProperty.call(base, field)) continue;
    const now = norm(current[field]);
    if (now === norm(base[field]) || now === norm(changes[field])) continue;
    conflicts.push({ field, name: FIELD_NAMES[field] || field, current: current[field] ?? "", yours: changes[field], base: base[field] ?? "" });
  }
  return conflicts;
}

/** A delete carries what the person saw of these fields; if one is different now, ask first. */
function findDeleteConflicts(current, base, fields) {
  const seen = Object.fromEntries(fields.filter((f) => base && base[f] !== undefined).map((f) => [f, base[f]]));
  return findEditConflicts(current, seen, seen);
}

function conflictMessage(conflicts) {
  return `অন্য কেউ আগেই এই তথ্য বদলেছেন: ${conflicts.map((c) => c.name || c.field).join(", ")}। আপনার বদল প্রয়োগ হয়নি।`;
}

/** Splits `_base` off a request body so the rest can be used as before. */
function splitBase(body) {
  const { _base, ...rest } = body || {};
  return { base: _base && typeof _base === "object" ? _base : null, rest };
}

module.exports = { findEditConflicts, findDeleteConflicts, conflictMessage, splitBase, UNCHECKED_FIELDS };
