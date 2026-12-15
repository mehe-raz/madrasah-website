// Marks 'অনুপস্থিত' for device-enrolled students/staff who have not punched.
// Safety rules (so a holiday or a dead machine never marks everyone absent):
//   - only people with an active shift AND a fingerprint ID / card number
//   - only after shift start + grace + AUTO_ABSENT_AFTER_MINUTES (default 60)
//   - only if at least 20% of that shift's enrolled people punched today
//   - never overwrites an existing attendance row (manual entries win)
// A later punch still replaces the status (lib/devicePunch.js upserts).
const { bdDate, bdMinutesOfDay, bdDayRange } = require("./bdTime");

const MIN_PUNCHED_RATIO = 0.2;
const ABSENT = "অনুপস্থিত";

function afterMinutes() {
  const n = Number(process.env.AUTO_ABSENT_AFTER_MINUTES);
  return Number.isFinite(n) && n > 0 ? n : 60;
}

// rows: [{ id, shiftId, startTime, graceMinutes, punched }] → ids to mark.
function selectAbsentees(rows, nowMinutes, waitMinutes) {
  const byShift = new Map();
  for (const row of rows) {
    if (!byShift.has(row.shiftId)) byShift.set(row.shiftId, []);
    byShift.get(row.shiftId).push(row);
  }
  const ids = [];
  for (const group of byShift.values()) {
    const [h, m] = String(group[0].startTime).split(":").map(Number);
    const cutoff = h * 60 + m + (group[0].graceMinutes || 0) + waitMinutes;
    if (!(nowMinutes >= cutoff)) continue;
    const punched = group.filter((r) => r.punched).length;
    if (punched < Math.max(1, Math.ceil(group.length * MIN_PUNCHED_RATIO))) continue;
    ids.push(...group.filter((r) => !r.punched).map((r) => r.id));
  }
  return ids;
}

async function markAbsentees(now = Date.now()) {
  if (process.env.DISABLE_AUTO_ABSENT === "true") return { students: 0, staff: 0 };
  const db = require("../db");
  const date = bdDate(now);
  const { start, end } = bdDayRange(date);
  const minutes = bdMinutesOfDay(now);
  const wait = afterMinutes();

  const students = await db.all(
    `SELECT s.id, sh.id AS "shiftId", sh."startTime", sh."graceMinutes",
            EXISTS (SELECT 1 FROM attendance_logs l
                    WHERE l."studentId" = s.id AND l."punchAt" >= $1 AND l."punchAt" < $2) AS punched
       FROM students s
       JOIN class_shifts cs ON cs.class = s.class
       JOIN shifts sh ON sh.id = cs."shiftId"
      WHERE s.status = 'Active' AND sh.active
        AND (COALESCE(s."fingerprintId", '') <> '' OR COALESCE(s."cardUid", '') <> '')`,
    [start, end]
  );
  const staff = await db.all(
    `SELECT st.id, sh.id AS "shiftId", sh."startTime", sh."graceMinutes",
            EXISTS (SELECT 1 FROM attendance_logs l
                    WHERE l."staffId" = st.id AND l."punchAt" >= $1 AND l."punchAt" < $2) AS punched
       FROM staff st
       JOIN shifts sh ON sh.id = st."shiftId"
      WHERE st.status = 'Active' AND sh.active
        AND (COALESCE(st."fingerprintId", '') <> '' OR COALESCE(st."cardUid", '') <> '')`,
    [start, end]
  );

  const insert = async (table, column, ids) => {
    if (!ids.length) return 0;
    const added = await db.all(
      `INSERT INTO ${table} ("${column}", date, status)
       SELECT unnest($1::int[]), $2, $3
       ON CONFLICT ("${column}", date) DO NOTHING
       RETURNING "${column}"`,
      [ids, date, ABSENT]
    );
    return added.length;
  };

  return {
    students: await insert("attendance", "studentId", selectAbsentees(students, minutes, wait)),
    staff: await insert("staff_attendance", "staffId", selectAbsentees(staff, minutes, wait)),
  };
}

// Used by the attendance screens: a failure here must never break the page.
async function markAbsenteesSafely() {
  try {
    await markAbsentees();
  } catch (err) {
    console.error("[auto-absent] failed:", err.message);
  }
}

module.exports = { selectAbsentees, markAbsentees, markAbsenteesSafely };
