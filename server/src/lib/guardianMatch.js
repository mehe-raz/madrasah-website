// Decides whether a guardian's own signup may see a student straight away.
// Roll, class and name are known to classmates (and printed on result sheets), so
// they never prove anything alone: only the guardian mobile saved at admission
// does. Everything else waits for an admin (routes/guardianApprovals.js).

// Compares the last 10 digits, so +880 / spaces / dashes don't matter.
function normalizeMobile(v) {
  return String(v || "").replace(/\D/g, "").slice(-10);
}

function normalizeName(v) {
  return String(v || "").trim().toLowerCase().replace(/\s+/g, " ");
}

// `student` was already found by roll + class, which is where the 2 comes from.
function matchGuardian(student, { studentName, guardianMobile }) {
  const saved = normalizeMobile(student.guardianMobile);
  const mobileMatches = saved.length === 10 && saved === normalizeMobile(guardianMobile);
  const nameMatches = normalizeName(student.name) === normalizeName(studentName);
  return {
    matchCount: 2 + (nameMatches ? 1 : 0) + (mobileMatches ? 1 : 0),
    status: mobileMatches ? "active" : "pending",
  };
}

module.exports = { matchGuardian };
