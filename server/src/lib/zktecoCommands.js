// server/src/lib/zktecoCommands.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ৪ — the ONLY file that knows ZKTeco's
// ADMS/Push command language. Everything else (lib/deviceCommands.js,
// lib/gateMachineSync.js, routes/deviceIngest.js) works with our own
// neutral command rows { type, payload } and calls toDeviceCommand() here to
// get the text the machine understands. When the real machine is bought
// (ভাগ ৭) and its raw requests are seen (hardware-bridge/raw-requests.log),
// adjusting this one file should be enough. Pure: no database, no Express.
//
// ── What is KNOWN vs UNVERIFIED ────────────────────────────────────────────
// Written from memory of ZKTeco's "Attendance PUSH communication protocol";
// NOTHING below has been tested on a real F22/F18. Treat all of it as a
// starting guess (plan §ভাগ ৪: never present it as established fact):
//   * getrequest reply line:  C:<commandId>:<command>   (one line per command)
//     — believed standard.
//   * device result upload:   POST /iclock/devicecmd, body lines
//     ID=<commandId>&Return=<code>&CMD=<name>   (Return 0 = success, negative =
//     error) — believed standard.
//   * user record:  DATA UPDATE USERINFO PIN=…<TAB>Name=…<TAB>Pri=0<TAB>Card=…
//     <TAB>Grp=<group>  — field names believed standard for time-attendance
//     firmware; whether a record with only some fields keeps the other fields
//     (or blanks them) differs by firmware. Fingerprint templates are a
//     separate table and are not touched by this command.
//   * group time zone:  *** PURE GUESS *** — see groupTimezoneCommand().
//
// ── Machine presets this file assumes (set once by hand — ভাগ ৬ guide) ─────
//   Groups:     1 = সবসময়   2 = ছাত্র-ছাত্রী   3 = বন্ধ
//   Time zones: 1 = ২৪ ঘণ্টা সবসময়
//               2 = ছাত্রের সময়ের জানালা (গেটের নিয়ম পাতার সময়সূচির মতো)
//               3 = কখনো নয় (খালি)
//   Group 1 → time zone 1, group 3 → time zone 3 (never change).
//   Group 2 (students) → time zone 2 while the software gate is OPEN, time
//   zone 3 while it is CLOSED — that single switch is what "গেট চালু/বন্ধ" does
//   on the machine. A leave pass moves one student into group 1 and back.

const GROUP = Object.freeze({ ALWAYS: 1, STUDENT: 2, BLOCKED: 3 });
const TIMEZONE = Object.freeze({ ALWAYS: 1, STUDENT_WINDOWS: 2, NEVER: 3 });

// Neutral command types stored in device_commands.type.
const TYPES = Object.freeze({ USER_GROUP: "user_group", GROUP_TIMEZONE: "group_timezone", DOOR_UNLOCK: "door_unlock" });

// PIN is what the machine and students.fingerprintId share (devicePunch.js
// matches a punch on it). Restrict to a safe charset: PIN ends up inside a
// tab/newline-delimited protocol line.
const PIN_RE = /^[A-Za-z0-9]{1,24}$/;

function isValidPin(pin) {
  return typeof pin === "string" && PIN_RE.test(pin);
}

// Free text going into a protocol line: drop everything that could break the
// line/field structure (tabs, newlines, other control characters) and cap it.
function cleanText(value, max = 24) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function fail(error) {
  return { ok: false, error };
}

function isGroupNo(n) {
  return Number.isInteger(n) && n >= 1 && n <= 99;
}

// Move one person to an access group (leave pass: → group 1, revert: → group 2).
//   payload { pin, groupNo, name?, card? }
function userGroupCommand(payload) {
  const pin = String(payload?.pin ?? "");
  if (!isValidPin(pin)) return fail("PIN সঠিক নয় (শুধু ইংরেজি অক্ষর/সংখ্যা, সর্বোচ্চ ২৪)");
  const groupNo = Number(payload?.groupNo);
  if (!isGroupNo(groupNo)) return fail("গ্রুপ নম্বর সঠিক নয়");

  const fields = [`PIN=${pin}`];
  const name = cleanText(payload?.name);
  if (name) fields.push(`Name=${name}`);
  fields.push("Pri=0");
  const card = String(payload?.card ?? "").trim();
  if (/^[0-9A-Za-z]{1,20}$/.test(card)) fields.push(`Card=${card}`);
  fields.push(`Grp=${groupNo}`);
  return { ok: true, command: `DATA UPDATE USERINFO ${fields.join("\t")}` };
}

// Point a whole group at a time zone (gate open: group 2 → zone 2; gate
// closed: group 2 → zone 3).
//   payload { groupNo, timezoneNo }
//
// *** PURE GUESS — VERIFY ON THE REAL MACHINE (ভাগ ৭) ***
// We do not know a documented ADMS command that changes a GROUP's time zone
// (many time-attendance firmwares only expose it on the device menu). The
// line below follows the naming style of the other DATA UPDATE tables. If the
// machine answers with a negative Return (shows as a failed command in the
// software), use one of the plan's fallbacks (§ভাগ ৪): (1) run the same
// command through hardware-bridge over the LAN SDK, (2) a Wi-Fi relay on the
// lock, (3) machine-only schedules with the software doing logs/SMS only.
function groupTimezoneCommand(payload) {
  const groupNo = Number(payload?.groupNo);
  const timezoneNo = Number(payload?.timezoneNo);
  if (!isGroupNo(groupNo)) return fail("গ্রুপ নম্বর সঠিক নয়");
  if (!Number.isInteger(timezoneNo) || timezoneNo < 1 || timezoneNo > 50) return fail("time zone নম্বর ১ থেকে ৫০ হতে হবে");
  return { ok: true, command: `DATA UPDATE GROUP GroupId=${groupNo}\tTimeZone1=${timezoneNo}\tTimeZone2=0\tTimeZone3=0` };
}

// Fire the lock relay once, for the time set on the machine. AC_UNLOCK is the
// name used by ZKTeco's push protocol; UNVERIFIED on a real machine.
function doorUnlockCommand() {
  return { ok: true, command: "AC_UNLOCK" };
}

function parsePayload(raw) {
  if (raw && typeof raw === "object") return raw;
  try {
    const value = JSON.parse(String(raw ?? "{}"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

// device_commands row → { ok, command } | { ok:false, error }. Unknown types
// fail loudly instead of being silently dropped.
function toDeviceCommand(row) {
  const payload = parsePayload(row?.payload);
  switch (row?.type) {
    case TYPES.USER_GROUP:
      return userGroupCommand(payload);
    case TYPES.GROUP_TIMEZONE:
      return groupTimezoneCommand(payload);
    case TYPES.DOOR_UNLOCK:
      return doorUnlockCommand();
    default:
      return fail(`অজানা নির্দেশের ধরন: ${String(row?.type ?? "")}`);
  }
}

// One line of the /iclock/getrequest reply.
function formatCommandLine(id, command) {
  return `C:${Number(id)}:${command}`;
}

// Body of POST /iclock/devicecmd: one result per line, fields joined by "&".
// Returns [{ id, returnCode, cmd }]; lines without a numeric ID are skipped.
// A missing/unreadable Return counts as an error (-1), never as success.
function parseDeviceCmdResults(body) {
  const results = [];
  for (const line of String(body ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = {};
    for (const part of line.trim().split("&")) {
      const eq = part.indexOf("=");
      if (eq > 0) fields[part.slice(0, eq).trim().toLowerCase()] = part.slice(eq + 1).trim();
    }
    const id = Number(fields.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    const ret = Number(fields.return);
    results.push({ id, returnCode: fields.return !== undefined && Number.isInteger(ret) ? ret : -1, cmd: fields.cmd || "" });
  }
  return results;
}

module.exports = {
  GROUP,
  TIMEZONE,
  TYPES,
  isValidPin,
  userGroupCommand,
  groupTimezoneCommand,
  toDeviceCommand,
  formatCommandLine,
  parseDeviceCmdResults,
};
