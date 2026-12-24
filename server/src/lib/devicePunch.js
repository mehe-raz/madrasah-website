// server/src/lib/devicePunch.js
// ============================================================================
// Shared device-punch processing
// (docs/ATTENDANCE_DEVICE_CENTRALIZED_INGESTION_PLAN.md, Phase 2, section 3.5)
// ============================================================================
// The actual "find student, log the punch, upsert attendance, audit,
// guardian SMS" work — extracted out of routes/deviceAttendance.js's
// POST /punch (docs/ATTENDANCE_DEVICE_PLAN.md, Phase 2) unchanged in
// behavior, so it can be called from BOTH of this app's device-facing entry
// points without the logic drifting apart between them:
//   - routes/deviceAttendance.js's POST /api/device/punch (JSON, existing)
//   - routes/deviceIngest.js's ADMS-native POST /iclock/cdata (new, Phase 2
//     of the centralized-ingestion plan)
// Each route still authenticates the device and formats its own
// protocol-appropriate response (JSON error/success vs ADMS plain "OK") —
// only the DB work in between is shared here.
//
// Must be called with the caller's tenant schema already the active one
// (either via tenantResolve.js's normal per-request client, or a manually
// set up tenantContext.run() — see deviceIngest.js's withDeviceTenant()),
// since every db.*() call below reads that context transparently (pg.js).
// ============================================================================

const db = require("../db");
const { recordAudit } = require("./auditLog");
const { sendGuardianSms } = require("./guardianSms");
const { bdDate, bdTime, bdDayRange, punchTimeFromDevice } = require("./bdTime");
// docs/SHIFT_SCHEDULE_PLAN.md, Phase 4 — turns the day's first punch into
// an automatic 'উপস্থিত'/'দেরিতে' status instead of the old hardcoded
// 'উপস্থিত'. No shift resolved (class/staff not assigned one) => same
// 'উপস্থিত' as before, so this is additive, not a behavior change for
// anyone without a shift set up.
const { resolveShiftForClass, resolveShiftForStaff, computeEntryStatus } = require("./attendanceSchedule");

function toStudentPayload(student) {
  return {
    id: student.id,
    name: student.name,
    class: student.class,
    section: student.section,
    roll: student.roll,
    photo: student.studentPhoto,
  };
}

// docs/STAFF_ATTENDANCE_PLAN.md, Phase 7 — staff punch counterpart to
// toStudentPayload above.
function toStaffPayload(staff) {
  return {
    id: staff.id,
    name: staff.name,
    designation: staff.designation,
    class: staff.class,
  };
}

// `device` is a tenant-scoped attendance_devices row (needs .id for the
// attendance_logs FK, .name/.deviceId for the audit label). Returns
// { matched: false, punchAt } when the fingerprintId/cardUid isn't linked
// to any active student OR staff member (still logged — see
// docs/ATTENDANCE_DEVICE_SELFSERVICE_PLAN.md's 2026-08-12 fix — so the
// kiosk/scan-enroll flows still see the attempt), or
// { matched: true, type: "student", student, punchAt, firstToday } /
// { matched: true, type: "staff", staff, punchAt, firstToday } on a real
// match. Students are checked first, then staff — the same device serves
// both, and a fingerprintId/cardUid is only ever enrolled against one side
// (routes/staff.js's assertDeviceIdentifiersFree checks against `students`
// too, and vice versa, so the two can never collide in practice).
// punchedAt is the device's own record time. Punches can arrive late (after an
// internet outage) or twice (the device resends), so entry/exit are always
// recomputed from all of that day's logs.
// logUnknown: false for old punches from a file, which nobody is waiting to see.
async function recordDevicePunch({ device, identifier, identifierType, punchedAt, logUnknown = true }) {
  // A number in the shop's machine may well be one of our students' too.
  if (device.testMode) {
    const punchAt = punchTimeFromDevice(punchedAt);
    await logUnmatched({ device, identifier, identifierType, punchAt });
    return { matched: false, test: true, punchAt };
  }

  const column = identifierType === "card" ? '"cardUid"' : '"fingerprintId"';
  const student = await db.get(
    `SELECT id, name, class, section, roll, "studentPhoto", phone, status
     FROM students WHERE ${column} = $1`,
    [identifier]
  );

  if (student && student.status === "Active") {
    return recordStudentPunch({ device, student, identifier, identifierType, punchAt: punchTimeFromDevice(punchedAt) });
  }

  const staff = await db.get(
    `SELECT id, name, designation, class, status, "shiftId" FROM staff WHERE ${column} = $1`,
    [identifier]
  );

  if (staff && staff.status === "Active") {
    return recordStaffPunch({ device, staff, identifier, identifierType, punchAt: punchTimeFromDevice(punchedAt) });
  }

  // Unknown finger/card: server time, which the "scan to enroll" screen relies on.
  const punchAt = new Date().toISOString();
  if (logUnknown) await logUnmatched({ device, identifier, identifierType, punchAt });
  return { matched: false, punchAt };
}

function logUnmatched({ device, identifier, identifierType, punchAt }) {
  return db.run(
    `INSERT INTO attendance_logs ("studentId", "staffId", "deviceId", "punchAt", direction, method, matched, identifier)
     VALUES (NULL, NULL, $1, $2, NULL, $3, false, $4)`,
    [device.id, punchAt, identifierType, identifier]
  );
}

// Logs one punch and updates that day's attendance row. `table` and `column`
// are fixed strings from the two callers below, never user input.
async function savePunch({ table, column, personId, resolveShift, device, identifier, identifierType, punchAt }) {
  const duplicate = await db.get(
    `SELECT id FROM attendance_logs WHERE "${column}" = $1 AND "deviceId" = $2 AND "punchAt" = $3`,
    [personId, device.id, punchAt]
  );
  const date = bdDate(punchAt);
  const row = await db.get(`SELECT "entryTime" FROM ${table} WHERE "${column}" = $1 AND date = $2`, [personId, date]);
  // A resent punch is ignored — unless its attendance row was never written
  // (the first try failed half way), in which case it is written now.
  if (duplicate && row?.entryTime) return { duplicate: true, firstToday: false };

  if (!duplicate) {
    await db.run(
      `INSERT INTO attendance_logs ("${column}", "deviceId", "punchAt", direction, method, identifier)
       VALUES ($1, $2, $3, NULL, $4, $5)`,
      [personId, device.id, punchAt, identifierType, identifier]
    );
  }

  const { start, end } = bdDayRange(date);
  const day = await db.get(
    `SELECT COUNT(*)::int AS count, MIN("punchAt") AS first, MAX("punchAt") AS last
     FROM attendance_logs WHERE "${column}" = $1 AND "punchAt" >= $2 AND "punchAt" < $3`,
    [personId, start, end]
  );
  const exitTime = day.count > 1 ? day.last : null;

  if (!row || duplicate || day.first === punchAt) {
    const status = computeEntryStatus(day.first, await resolveShift());
    await db.run(
      `INSERT INTO ${table} ("${column}", date, status, "entryTime", "exitTime")
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT ("${column}", date) DO UPDATE SET status = EXCLUDED.status,
         "entryTime" = EXCLUDED."entryTime", "exitTime" = COALESCE(EXCLUDED."exitTime", ${table}."exitTime")`,
      [personId, date, status, day.first, exitTime]
    );
  } else {
    await db.run(`UPDATE ${table} SET "exitTime" = $3 WHERE "${column}" = $1 AND date = $2`, [personId, date, exitTime]);
  }

  return { duplicate: !!duplicate, firstToday: !duplicate && day.count === 1 };
}

// A "your child has arrived" SMS hours after the fact would only confuse.
const SMS_MAX_DELAY_MS = 2 * 60 * 60 * 1000;

async function recordStudentPunch({ device, student, identifier, identifierType, punchAt }) {
  const { duplicate, firstToday } = await savePunch({
    table: "attendance",
    column: "studentId",
    personId: student.id,
    resolveShift: () => resolveShiftForClass(student.class),
    device,
    identifier,
    identifierType,
    punchAt,
  });

  if (!duplicate) {
    await recordAudit({
      action: "attendance.devicePunch",
      entityType: "attendance_logs",
      entityId: student.id,
      label: `${student.name} (রোল ${student.roll}) — ডিভাইস পাঞ্চ (${device.name || device.deviceId})`,
      details: { deviceId: device.deviceId, method: identifierType, punchAt, firstToday },
    });
  }

  if (firstToday && student.phone && Date.now() - Date.parse(punchAt) <= SMS_MAX_DELAY_MS) {
    await sendGuardianSms({
      to: student.phone,
      message: `${student.name} (রোল ${student.roll}) আজ ${bdTime(punchAt)}-এ মাদরাসায় প্রবেশ করেছে।`,
      reference: `attendance-punch:${student.id}:${bdDate(punchAt)}`,
      notificationType: "attendancePunch",
    });
  }

  return { matched: true, type: "student", student, punchAt, firstToday };
}

async function recordStaffPunch({ device, staff, identifier, identifierType, punchAt }) {
  const { duplicate, firstToday } = await savePunch({
    table: "staff_attendance",
    column: "staffId",
    personId: staff.id,
    resolveShift: () => resolveShiftForStaff(staff),
    device,
    identifier,
    identifierType,
    punchAt,
  });

  if (!duplicate) {
    await recordAudit({
      action: "staffAttendance.devicePunch",
      entityType: "attendance_logs",
      entityId: staff.id,
      label: `${staff.name} (${staff.designation}) — ডিভাইস পাঞ্চ (${device.name || device.deviceId})`,
      details: { deviceId: device.deviceId, method: identifierType, punchAt, firstToday },
    });
  }

  return { matched: true, type: "staff", staff, punchAt, firstToday };
}

module.exports = { recordDevicePunch, toStudentPayload, toStaffPayload };
