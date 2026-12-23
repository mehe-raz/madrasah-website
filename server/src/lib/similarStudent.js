// "Is this new admission someone we already have?" Two admins (or two phones that
// were offline) can admit the same child; a birth registration number catches that
// only when it was filled in. This never decides anything: it finds look-alikes so
// a person can answer (routes/students.js POST /).

// Titles people write or leave out, and letters that are often mixed up.
const TITLES = new Set(["মোঃ", "মো", "মোহাম্মদ", "মুহাম্মদ", "মোহাম্মাদ", "মুহাম্মাদ", "মোছাঃ", "মোছা", "মোসাঃ", "মোসা", "মোসাম্মৎ", "মোছাম্মৎ", "md", "mohammad", "muhammad", "mohammed", "mst", "মাওলানা", "হাফেজ"]);
const SAME = { "ী": "ি", "ূ": "ু", "ণ": "ন", "শ": "স", "ষ": "স", "য": "জ", "ঁ": "", "ৎ": "ত" };

function words(name) {
  return String(name || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[.,:'’\-()]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !TITLES.has(w))
    .map((w) => w.replace(/ঃ/g, ""))
    .filter((w) => w && !TITLES.has(w))
    .map((w) => w.replace(/[ীূণশষযঁৎ]/g, (c) => SAME[c]));
}

// At most one letter added, removed or changed.
function oneLetterApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j += 1;
  return Math.max(a.length, b.length) - i - j <= 1;
}

// Short words must match exactly: রহিম and করিম are two different names.
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 6 && oneLetterApart(a, b));

function sameName(a, b) {
  const x = words(a);
  const y = words(b);
  return x.length > 0 && x.length === y.length && x.every((w, i) => sameWord(w, y[i]));
}

function phones(s) {
  return ["guardianMobile", "fatherMobile", "motherMobile", "phone"]
    .map((key) => String(s[key] || "").replace(/\D/g, "").slice(-10))
    .filter((p) => p.length === 10);
}

/** Same name, and the same father or a shared family mobile. Brothers have different names. */
function looksLikeSameStudent(a, b) {
  if (!sameName(a.name, b.name)) return false;
  if (sameName(a.fatherName, b.fatherName)) return true;
  const known = new Set(phones(a));
  return phones(b).some((p) => known.has(p));
}

module.exports = { looksLikeSameStudent, sameName };
