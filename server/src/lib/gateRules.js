// server/src/lib/gateRules.js
//
// docs/GATE_ACCESS_PLAN.md, ভাগ ১ — the gate's rule book as PURE functions.
// No database, no device code, no Express in here: everything is passed in,
// so every rule can be unit-tested (lib/__tests__/gateRules.test.js) and the
// same functions can later feed the route (ভাগ ১), the open/close button
// (ভাগ ২), leave passes (ভাগ ৩) and the machine commands (ভাগ ৪).
//
// The real gate decision is made by the ZKTeco machine itself on every scan
// (plan §4). This file is the software's copy of the rules: it decides what
// we SHOULD tell the machine, and what the screens show.
//
// Stored shapes (settings table, key/value JSON text — plan §5):
//   gateSchedule: { days: { "0": [{ from: "07:30", to: "08:30" }], ... },
//                   holidays: ["YYYY-MM-DD"] }
//     Day keys follow JavaScript's getDay(): 0 = Sunday (রবি) … 6 = Saturday
//     (শনি). Times are Bangladesh time, "HH:MM". A window is inclusive of
//     both its minutes ("08:30" still allows 08:30:59). from > to means the
//     window crosses midnight (22:00–02:00).
//   gateState:    { open, since (ISO), byUserId, autoCloseAt "HH:MM" }
//   gate_access row mode: 'always' | 'scheduled' | 'blocked'

const { bdDate, bdMinutesOfDay } = require("./bdTime");

const MODES = ["always", "scheduled", "blocked"];
const PERSON_TYPES = ["student", "staff"];
const DAY_KEYS = ["0", "1", "2", "3", "4", "5", "6"];

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const DEFAULT_SCHEDULE = Object.freeze({ days: {}, holidays: [] });
const DEFAULT_STATE = Object.freeze({ open: false, since: null, byUserId: null, autoCloseAt: null });

// Defaults when a person has no gate_access row (plan §5): staff always,
// students by schedule. The staff default can be changed in settings
// (key gateStaffDefault).
function builtInDefaultMode(personType) {
  return personType === "staff" ? "always" : "scheduled";
}

function toMinutes(hhmm) {
  if (typeof hhmm !== "string" || !TIME_RE.test(hhmm)) return NaN;
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

function isValidDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
}

function parseJsonish(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

// Weekday of the Bangladesh calendar date (0 = Sunday … 6 = Saturday).
function bdWeekday(value = Date.now()) {
  return new Date(`${bdDate(value)}T00:00:00Z`).getUTCDay();
}

function previousBdDate(value) {
  const day = new Date(`${bdDate(value)}T00:00:00Z`).getTime() - 24 * 60 * 60 * 1000;
  return new Date(day).toISOString().slice(0, 10);
}

// Accepts the stored value (JSON text, object or nothing) and always returns
// a clean { days, holidays }: bad times/dates are dropped, windows sorted.
function normalizeSchedule(raw) {
  const src = parseJsonish(raw) || {};
  const days = {};
  for (const key of DAY_KEYS) {
    const list = Array.isArray(src.days?.[key]) ? src.days[key] : [];
    const windows = list
      .filter((w) => w && Number.isFinite(toMinutes(w.from)) && Number.isFinite(toMinutes(w.to)) && w.from !== w.to)
      .map((w) => ({ from: w.from, to: w.to }))
      .sort((a, b) => toMinutes(a.from) - toMinutes(b.from));
    if (windows.length) days[key] = windows;
  }
  const holidays = Array.isArray(src.holidays)
    ? [...new Set(src.holidays.filter(isValidDate))].sort()
    : [];
  return { days, holidays };
}

function normalizeState(raw) {
  const src = parseJsonish(raw) || {};
  const sinceOk = typeof src.since === "string" && Number.isFinite(Date.parse(src.since));
  return {
    open: src.open === true,
    since: sinceOk ? src.since : null,
    byUserId: Number.isInteger(Number(src.byUserId)) && Number(src.byUserId) > 0 ? Number(src.byUserId) : null,
    autoCloseAt: typeof src.autoCloseAt === "string" && TIME_RE.test(src.autoCloseAt) ? src.autoCloseAt : null,
  };
}

// Rule 3: until an Admin/Super Admin opens the gate for the day, nobody
// outside the "always" list may enter. Opening is a per-day action, so an
// "open" flag left over from an earlier Bangladesh day counts as closed
// (fail closed), and so does a time at or after autoCloseAt.
function isGateOpen(state, now = Date.now()) {
  const st = normalizeState(state);
  if (!st.open) return false;
  if (!st.since) return false;
  if (bdDate(st.since) !== bdDate(now)) return false;
  if (st.autoCloseAt && Math.floor(bdMinutesOfDay(now)) >= toMinutes(st.autoCloseAt)) return false;
  return true;
}

// ভাগ ২ — open/close transitions. Pure: the route/scheduler only persist the
// result. "Open" is a per-day action stamped with an ISO `since` (isGateOpen
// above depends on it), so `now` always becomes an ISO string here.
function buildOpenState({ now = Date.now(), byUserId = null, autoCloseAt = null } = {}) {
  return normalizeState({ open: true, since: new Date(now).toISOString(), byUserId, autoCloseAt });
}

function buildClosedState({ now = Date.now(), byUserId = null } = {}) {
  return normalizeState({ open: false, since: new Date(now).toISOString(), byUserId, autoCloseAt: null });
}

// True when the stored flag still says "open" although the gate is no longer
// effectively open (autoCloseAt passed, or the flag is from an earlier
// Bangladesh day) — the scheduler then writes the closed state down.
// isGateOpen already fails closed on its own; this only cleans up the record.
function needsAutoClose(state, now = Date.now()) {
  const st = normalizeState(state);
  return st.open && !isGateOpen(st, now);
}

// ভাগ ৩ — leave-pass length. Plan §ভাগ ৩: default 30 minutes, at most 2 hours,
// changeable in settings (key gatePassSettings: { defaultMinutes, maxMinutes };
// no screen for it yet — the built-in values apply unless the row exists).
const PASS_DEFAULT_MINUTES = 30;
const PASS_MAX_MINUTES = 120;

function normalizePassLimits(raw) {
  const src = parseJsonish(raw) || {};
  const maxRaw = Number(src.maxMinutes);
  const max = Number.isInteger(maxRaw) && maxRaw >= 5 && maxRaw <= 720 ? maxRaw : PASS_MAX_MINUTES;
  const defRaw = Number(src.defaultMinutes);
  const def = Number.isInteger(defRaw) && defRaw >= 1 ? Math.min(defRaw, max) : Math.min(PASS_DEFAULT_MINUTES, max);
  return { defaultMinutes: def, maxMinutes: max };
}

// minutes → the pass's validity window, or { error } when out of range.
// A missing/blank `minutes` means the default length.
function buildPassWindow({ now = Date.now(), minutes, limits } = {}) {
  const { defaultMinutes, maxMinutes } = normalizePassLimits(limits);
  const len = minutes == null || minutes === "" ? defaultMinutes : Number(minutes);
  if (!Number.isInteger(len) || len < 1) return { error: "invalid" };
  if (len > maxMinutes) return { error: "too_long", maxMinutes };
  const from = new Date(now).getTime();
  return { validFrom: new Date(from).toISOString(), validUntil: new Date(from + len * 60 * 1000).toISOString(), minutes: len };
}

// Does one day's window list allow minute-of-day `m`? With `tailOnly` only
// the part of a midnight-crossing window that falls after 00:00 counts
// (used for the PREVIOUS day's windows).
function windowsAllow(windows, m, tailOnly) {
  for (const w of windows || []) {
    const from = toMinutes(w.from);
    const to = toMinutes(w.to);
    if (from <= to) {
      if (!tailOnly && m >= from && m <= to) return true;
    } else if (tailOnly ? m <= to : m >= from) {
      return true;
    }
  }
  return false;
}

function hasActivePass(personId, passes, nowMs) {
  return (passes || []).some((p) => {
    if (!p || p.status !== "active") return false;
    if (Number(p.studentId) !== Number(personId)) return false;
    const from = Date.parse(p.validFrom);
    const until = Date.parse(p.validUntil);
    return Number.isFinite(from) && Number.isFinite(until) && from <= nowMs && nowMs < until;
  });
}

// The core question: may this person pass the gate at `now`?
//   person   { type: 'student' | 'staff', id }
//   mode     'always' | 'scheduled' | 'blocked' (anything else → built-in default)
//   now      Date | ISO string | ms
//   schedule stored gateSchedule (raw or normalized)
//   state    stored gateState (raw or normalized)
//   passes   leave passes (any students; matched by studentId)
// Order matters: blocked beats everything (an explicit Admin decision, even
// over a leave pass); always beats the schedule and the closed gate (rules
// 2 and 3); an active leave pass lets a scheduled student out (rule 4);
// then holiday, closed gate, and finally the time windows (rule 1).
function decideAccess({ person, mode, now = Date.now(), schedule, state, passes = [] }) {
  const nowMs = new Date(now).getTime();
  const type = person?.type === "staff" ? "staff" : "student";
  const effective = MODES.includes(mode) ? mode : builtInDefaultMode(type);

  if (effective === "blocked") return { allowed: false, reason: "blocked" };
  if (effective === "always") return { allowed: true, reason: "always" };

  if (type === "student" && hasActivePass(person?.id, passes, nowMs)) {
    return { allowed: true, reason: "leave_pass" };
  }

  const sched = normalizeSchedule(schedule);
  const m = Math.floor(bdMinutesOfDay(nowMs));
  const weekday = bdWeekday(nowMs);
  const holidays = new Set(sched.holidays);

  const todayHoliday = holidays.has(bdDate(nowMs));
  const prevHoliday = holidays.has(previousBdDate(nowMs));
  const todayOk = !todayHoliday && windowsAllow(sched.days[String(weekday)], m, false);
  const tailOk = !prevHoliday && windowsAllow(sched.days[String((weekday + 6) % 7)], m, true);

  if (todayHoliday && !tailOk) return { allowed: false, reason: "holiday" };
  if (!isGateOpen(state, nowMs)) return { allowed: false, reason: "gate_closed" };
  if (todayOk || tailOk) return { allowed: true, reason: "in_window" };
  return { allowed: false, reason: "outside_window" };
}

// gate_access row → effective mode. `accessRows` is the gate_access table
// (or any list with personType/personId/mode); `staffDefault` is the
// gateStaffDefault setting ('always' | 'scheduled').
function effectiveMode(person, accessRows, staffDefault) {
  const row = (accessRows || []).find(
    (r) => r.personType === person.type && Number(r.personId) === Number(person.id)
  );
  if (row && MODES.includes(row.mode)) return row.mode;
  if (person.type === "staff" && MODES.includes(staffDefault)) return staffDefault;
  return builtInDefaultMode(person.type);
}

// For a list of people, who would the gate let through right now?
// people: [{ type, id, name? }] → same objects + { mode, allowed, reason }.
// Used to show the roster on screen (ভাগ ২) and to work out machine groups
// (ভাগ ৪).
function expectedRoster({ people, accessRows = [], staffDefault, schedule, state, passes = [], now = Date.now() }) {
  return (people || []).map((person) => {
    const mode = effectiveMode(person, accessRows, staffDefault);
    return { ...person, mode, ...decideAccess({ person, mode, now, schedule, state, passes }) };
  });
}

module.exports = {
  MODES,
  PERSON_TYPES,
  DAY_KEYS,
  DEFAULT_SCHEDULE,
  DEFAULT_STATE,
  TIME_RE,
  DATE_RE,
  isValidDate,
  bdWeekday,
  normalizeSchedule,
  normalizeState,
  isGateOpen,
  buildOpenState,
  buildClosedState,
  needsAutoClose,
  PASS_DEFAULT_MINUTES,
  PASS_MAX_MINUTES,
  normalizePassLimits,
  buildPassWindow,
  decideAccess,
  effectiveMode,
  expectedRoster,
};
