// Bangladesh-local date/time helpers. The server runs in UTC (Cloud Run, no TZ
// set), so attendance must never take "today" or a clock time straight from
// toISOString(). Bangladesh is UTC+6 all year (no daylight saving).
const OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function shifted(value) {
  return new Date(new Date(value).getTime() + OFFSET_MS);
}

// "YYYY-MM-DD" in Bangladesh.
function bdDate(value = Date.now()) {
  return shifted(value).toISOString().slice(0, 10);
}

// "HH:MM" in Bangladesh.
function bdTime(value = Date.now()) {
  return shifted(value).toISOString().slice(11, 16);
}

// Minutes since Bangladesh midnight (with seconds as a fraction).
function bdMinutesOfDay(value = Date.now()) {
  const d = shifted(value);
  return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
}

// UTC ISO bounds [start, end) of one Bangladesh day, for comparing with the
// ISO timestamps stored in attendance_logs."punchAt".
function bdDayRange(dateStr) {
  const start = new Date(`${dateStr}T00:00:00+06:00`).getTime();
  return { start: new Date(start).toISOString(), end: new Date(start + DAY_MS).toISOString() };
}

const MAX_FUTURE_MS = 10 * 60 * 1000;
const MAX_AGE_MS = 60 * DAY_MS;

// Time of a punch as the device recorded it ("YYYY-MM-DD HH:MM:SS", device
// clock = Bangladesh time) → UTC ISO. Falls back to the server's own time when
// it is missing, unreadable, in the future or absurdly old (wrong device clock).
function punchTimeFromDevice(raw, now = Date.now()) {
  return new Date(recordedTime(raw, now) ?? now).toISOString();
}

function recordedTime(raw, now) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String(raw || "").trim());
  const t = m ? Date.parse(`${m[1]}T${m[2]}+06:00`) : NaN;
  return Number.isFinite(t) && t - now <= MAX_FUTURE_MS && now - t <= MAX_AGE_MS ? t : null;
}

const isRecordedTime = (raw, now = Date.now()) => recordedTime(raw, now) !== null;

module.exports = { bdDate, bdTime, bdMinutesOfDay, bdDayRange, punchTimeFromDevice, isRecordedTime };
