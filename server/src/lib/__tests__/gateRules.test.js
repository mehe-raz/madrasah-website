import { describe, it, expect } from "vitest";
import {
  bdWeekday,
  normalizeSchedule,
  normalizeState,
  isGateOpen,
  buildOpenState,
  buildClosedState,
  needsAutoClose,
  normalizePassLimits,
  buildPassWindow,
  decideAccess,
  effectiveMode,
  expectedRoster,
} from "../gateRules.js";

// 2026-12-13 is a Sunday in Bangladesh (day key "0"); 2026-12-12 is Saturday ("6").
// Bangladesh = UTC+6, so 07:45 BD = 01:45Z.
const bd = (date, hhmm) => new Date(`${date}T${hhmm}:00+06:00`).toISOString();

const schedule = {
  days: {
    0: [
      { from: "07:30", to: "08:30" },
      { from: "13:00", to: "13:30" },
    ],
    6: [{ from: "22:00", to: "02:00" }],
  },
  holidays: ["2026-12-16"],
};

const openState = (date, extra = {}) => ({ open: true, since: bd(date, "07:00"), byUserId: 1, autoCloseAt: null, ...extra });
const student = { type: "student", id: 7 };
const staff = { type: "staff", id: 3 };

describe("bdWeekday", () => {
  it("uses the Bangladesh date, not UTC", () => {
    // 23:00Z on Saturday is already 05:00 Sunday in Bangladesh.
    expect(bdWeekday("2026-12-12T23:00:00.000Z")).toBe(0);
    expect(bdWeekday(bd("2026-12-13", "12:00"))).toBe(0);
    expect(bdWeekday(bd("2026-12-12", "12:00"))).toBe(6);
  });
});

describe("normalizeSchedule / normalizeState", () => {
  it("drops bad times, equal times and bad dates, and sorts windows", () => {
    const s = normalizeSchedule(
      JSON.stringify({
        days: {
          1: [
            { from: "13:00", to: "13:30" },
            { from: "07:30", to: "08:30" },
            { from: "25:00", to: "26:00" },
            { from: "09:00", to: "09:00" },
          ],
          9: [{ from: "07:00", to: "08:00" }],
        },
        holidays: ["2026-12-16", "2026-02-30", "nope", "2026-12-16"],
      })
    );
    expect(s.days).toEqual({ 1: [{ from: "07:30", to: "08:30" }, { from: "13:00", to: "13:30" }] });
    expect(s.holidays).toEqual(["2026-12-16"]);
  });

  it("falls back to empty defaults for garbage", () => {
    expect(normalizeSchedule("{not json")).toEqual({ days: {}, holidays: [] });
    expect(normalizeSchedule(null)).toEqual({ days: {}, holidays: [] });
    expect(normalizeState(undefined)).toEqual({ open: false, since: null, byUserId: null, autoCloseAt: null });
    expect(normalizeState({ open: "yes" }).open).toBe(false);
  });
});

describe("decideAccess — always / blocked", () => {
  it("lets an 'always' person through even with the gate closed on a holiday at night", () => {
    const r = decideAccess({ person: staff, mode: "always", now: bd("2026-12-16", "03:00"), schedule, state: undefined });
    expect(r).toEqual({ allowed: true, reason: "always" });
  });

  it("blocks a 'blocked' person even inside a window with the gate open", () => {
    const r = decideAccess({ person: student, mode: "blocked", now: bd("2026-12-13", "08:00"), schedule, state: openState("2026-12-13") });
    expect(r).toEqual({ allowed: false, reason: "blocked" });
  });

  it("blocked beats an active leave pass", () => {
    const passes = [{ studentId: 7, status: "active", validFrom: bd("2026-12-13", "09:00"), validUntil: bd("2026-12-13", "10:00") }];
    const r = decideAccess({ person: student, mode: "blocked", now: bd("2026-12-13", "09:30"), schedule, state: openState("2026-12-13"), passes });
    expect(r.allowed).toBe(false);
  });
});

describe("decideAccess — scheduled students (rule 1)", () => {
  const state = openState("2026-12-13");

  it("allows inside the entry and dismissal windows", () => {
    expect(decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-13", "07:45"), schedule, state })).toEqual({ allowed: true, reason: "in_window" });
    expect(decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-13", "13:10"), schedule, state }).allowed).toBe(true);
  });

  it("is inclusive of the start and the whole end minute, but not before or after", () => {
    const at = (hhmm, sec = "00") => `${"2026-12-13"}T${hhmm}:${sec}+06:00`;
    const run = (iso) => decideAccess({ person: student, mode: "scheduled", now: new Date(iso).toISOString(), schedule, state }).allowed;
    expect(run(at("07:29", "59"))).toBe(false);
    expect(run(at("07:30"))).toBe(true);
    expect(run(at("08:30", "59"))).toBe(true);
    expect(run(at("08:31"))).toBe(false);
  });

  it("blocks between the windows and on a day with no windows", () => {
    expect(decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-13", "11:00"), schedule, state })).toEqual({ allowed: false, reason: "outside_window" });
    // Monday has no windows configured at all.
    expect(
      decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-14", "07:45"), schedule, state: openState("2026-12-14") }).reason
    ).toBe("outside_window");
  });

  it("treats an unknown mode as the built-in default (student = scheduled)", () => {
    expect(decideAccess({ person: student, mode: undefined, now: bd("2026-12-13", "11:00"), schedule, state }).reason).toBe("outside_window");
  });
});

describe("decideAccess — closed gate (rule 3) and holidays", () => {
  it("keeps a scheduled student out in-window while the gate is not opened", () => {
    const r = decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-13", "07:45"), schedule, state: undefined });
    expect(r).toEqual({ allowed: false, reason: "gate_closed" });
  });

  it("treats yesterday's 'open' flag as closed", () => {
    const r = decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-13", "07:45"), schedule, state: openState("2026-12-12") });
    expect(r.reason).toBe("gate_closed");
  });

  it("closes at autoCloseAt", () => {
    const state = openState("2026-12-13", { autoCloseAt: "08:15" });
    expect(isGateOpen(state, bd("2026-12-13", "08:14"))).toBe(true);
    expect(isGateOpen(state, bd("2026-12-13", "08:15"))).toBe(false);
    expect(decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-13", "08:20"), schedule, state }).reason).toBe("gate_closed");
  });

  it("blocks scheduled students on a holiday even if a window exists and the gate is open", () => {
    const sched = { days: { 3: [{ from: "07:30", to: "08:30" }] }, holidays: ["2026-12-16"] }; // 2026-12-16 is a Wednesday
    const r = decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-16", "08:00"), schedule: sched, state: openState("2026-12-16") });
    expect(r).toEqual({ allowed: false, reason: "holiday" });
  });
});

describe("decideAccess — midnight-crossing window", () => {
  // Saturday window 22:00–02:00 (day key 6).
  it("allows the evening part on the same day", () => {
    const r = decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-12", "23:00"), schedule, state: openState("2026-12-12") });
    expect(r).toEqual({ allowed: true, reason: "in_window" });
  });

  it("allows the after-midnight tail on the next day (gate opened that day)", () => {
    const r = decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-13", "01:30"), schedule, state: openState("2026-12-13", { since: bd("2026-12-13", "00:05") }) });
    expect(r).toEqual({ allowed: true, reason: "in_window" });
  });

  it("stops after the tail ends", () => {
    const r = decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-13", "02:01"), schedule, state: openState("2026-12-13", { since: bd("2026-12-13", "00:05") }) });
    expect(r.allowed).toBe(false);
  });

  it("does not allow the morning before the evening start", () => {
    const r = decideAccess({ person: student, mode: "scheduled", now: bd("2026-12-12", "10:00"), schedule, state: openState("2026-12-12") });
    expect(r.reason).toBe("outside_window");
  });
});

describe("decideAccess — Bangladesh time", () => {
  it("judges the window by Bangladesh time, not UTC", () => {
    // 01:45Z on 2026-12-13 is 07:45 in Bangladesh → inside the 07:30–08:30 window.
    const r = decideAccess({ person: student, mode: "scheduled", now: "2026-12-13T01:45:00.000Z", schedule, state: openState("2026-12-13") });
    expect(r.allowed).toBe(true);
    // The same clock reading in UTC terms (07:45Z = 13:45 BD) is NOT inside it.
    const r2 = decideAccess({ person: student, mode: "scheduled", now: "2026-12-13T07:45:00.000Z", schedule, state: openState("2026-12-13") });
    expect(r2.allowed).toBe(false);
  });
});

describe("decideAccess — leave pass (rule 4)", () => {
  const now = bd("2026-12-13", "11:00"); // outside every window
  const pass = (over = {}) => ({ studentId: 7, status: "active", validFrom: bd("2026-12-13", "10:45"), validUntil: bd("2026-12-13", "11:15"), ...over });

  it("lets the pass holder out while the pass is valid", () => {
    expect(decideAccess({ person: student, mode: "scheduled", now, schedule, state: openState("2026-12-13"), passes: [pass()] })).toEqual({ allowed: true, reason: "leave_pass" });
  });

  it("ignores expired, cancelled, used, not-yet-valid and someone else's passes", () => {
    const base = { person: student, mode: "scheduled", now, schedule, state: openState("2026-12-13") };
    expect(decideAccess({ ...base, passes: [pass({ validUntil: bd("2026-12-13", "11:00") })] }).allowed).toBe(false);
    expect(decideAccess({ ...base, passes: [pass({ status: "cancelled" })] }).allowed).toBe(false);
    expect(decideAccess({ ...base, passes: [pass({ status: "used" })] }).allowed).toBe(false);
    expect(decideAccess({ ...base, passes: [pass({ validFrom: bd("2026-12-13", "11:05") })] }).allowed).toBe(false);
    expect(decideAccess({ ...base, passes: [pass({ studentId: 8 })] }).allowed).toBe(false);
  });
});

describe("effectiveMode / expectedRoster", () => {
  const rows = [
    { personType: "student", personId: 7, mode: "blocked" },
    { personType: "student", personId: 9, mode: "always" },
  ];

  it("applies per-person rows, then the defaults", () => {
    expect(effectiveMode(student, rows, "always")).toBe("blocked");
    expect(effectiveMode({ type: "student", id: 9 }, rows, "always")).toBe("always");
    expect(effectiveMode({ type: "student", id: 10 }, rows, "always")).toBe("scheduled");
    expect(effectiveMode(staff, rows, "always")).toBe("always");
    expect(effectiveMode(staff, rows, "scheduled")).toBe("scheduled");
    expect(effectiveMode(staff, rows, undefined)).toBe("always");
  });

  it("lists who may enter while the gate is closed: only the 'always' people", () => {
    const roster = expectedRoster({
      people: [student, { type: "student", id: 9 }, { type: "student", id: 10 }, staff],
      accessRows: rows,
      staffDefault: "always",
      schedule,
      state: undefined,
      now: bd("2026-12-13", "07:45"),
    });
    expect(roster.map((p) => [p.id, p.allowed, p.reason])).toEqual([
      [7, false, "blocked"],
      [9, true, "always"],
      [10, false, "gate_closed"],
      [3, true, "always"],
    ]);
  });
});

// ভাগ ২ — open/close transitions
describe("buildOpenState / buildClosedState / needsAutoClose", () => {
  const at = (hhmm, date = "2026-12-13") => new Date(bd(date, hhmm));

  it("open state stamps an ISO since and counts as open right away", () => {
    const st = buildOpenState({ now: at("07:00"), byUserId: 5, autoCloseAt: "16:00" });
    expect(st).toEqual({ open: true, since: at("07:00").toISOString(), byUserId: 5, autoCloseAt: "16:00" });
    expect(isGateOpen(st, at("07:00"))).toBe(true);
    expect(needsAutoClose(st, at("07:00"))).toBe(false);
  });

  it("closed state is closed and never needs auto-close", () => {
    const st = buildClosedState({ now: at("17:00"), byUserId: 5 });
    expect(st.open).toBe(false);
    expect(st.autoCloseAt).toBeNull();
    expect(isGateOpen(st, at("17:01"))).toBe(false);
    expect(needsAutoClose(st, at("17:01"))).toBe(false);
  });

  it("needs auto-close once autoCloseAt passes", () => {
    const st = buildOpenState({ now: at("07:00"), autoCloseAt: "16:00" });
    expect(needsAutoClose(st, at("15:59"))).toBe(false);
    expect(needsAutoClose(st, at("16:00"))).toBe(true);
  });

  it("needs auto-close when the open flag is from an earlier Bangladesh day", () => {
    const st = buildOpenState({ now: at("07:00", "2026-12-13") });
    expect(needsAutoClose(st, at("08:00", "2026-12-13"))).toBe(false);
    expect(needsAutoClose(st, at("00:05", "2026-12-14"))).toBe(true);
  });

  it("an open gate without autoCloseAt stays open the whole same day", () => {
    const st = buildOpenState({ now: at("07:00") });
    expect(isGateOpen(st, at("23:59"))).toBe(true);
  });

  it("a gate opened by an Admin lets a scheduled student in inside the window", () => {
    const st = buildOpenState({ now: at("07:00") });
    expect(decideAccess({ person: student, mode: "scheduled", now: at("07:45"), schedule, state: st })).toEqual({
      allowed: true,
      reason: "in_window",
    });
    expect(
      decideAccess({ person: student, mode: "scheduled", now: at("07:45"), schedule, state: buildClosedState({ now: at("07:30") }) })
    ).toEqual({ allowed: false, reason: "gate_closed" });
  });
});

// ভাগ ৩ — leave-pass length and lifecycle
describe("normalizePassLimits / buildPassWindow", () => {
  const now = new Date(bd("2026-12-13", "10:00"));

  it("defaults to 30 minutes, max 120", () => {
    expect(normalizePassLimits(null)).toEqual({ defaultMinutes: 30, maxMinutes: 120 });
    expect(normalizePassLimits("not json")).toEqual({ defaultMinutes: 30, maxMinutes: 120 });
  });

  it("reads settings and keeps the default within the max", () => {
    expect(normalizePassLimits('{"defaultMinutes":45,"maxMinutes":60}')).toEqual({ defaultMinutes: 45, maxMinutes: 60 });
    expect(normalizePassLimits({ defaultMinutes: 90, maxMinutes: 60 })).toEqual({ defaultMinutes: 60, maxMinutes: 60 });
    expect(normalizePassLimits({ maxMinutes: 9999 })).toEqual({ defaultMinutes: 30, maxMinutes: 120 });
  });

  it("builds a window from now; blank minutes = default", () => {
    const w = buildPassWindow({ now, minutes: undefined });
    expect(w.minutes).toBe(30);
    expect(w.validFrom).toBe(now.toISOString());
    expect(w.validUntil).toBe(new Date(now.getTime() + 30 * 60000).toISOString());
    expect(buildPassWindow({ now, minutes: "" }).minutes).toBe(30);
    expect(buildPassWindow({ now, minutes: 120 }).minutes).toBe(120);
  });

  it("rejects too-long, zero, negative and fractional lengths", () => {
    expect(buildPassWindow({ now, minutes: 121 })).toEqual({ error: "too_long", maxMinutes: 120 });
    expect(buildPassWindow({ now, minutes: 0 })).toEqual({ error: "invalid" });
    expect(buildPassWindow({ now, minutes: -5 })).toEqual({ error: "invalid" });
    expect(buildPassWindow({ now, minutes: 2.5 })).toEqual({ error: "invalid" });
    expect(buildPassWindow({ now, minutes: 90, limits: { maxMinutes: 60 } })).toEqual({ error: "too_long", maxMinutes: 60 });
  });
});

describe("leave pass lifecycle in decideAccess", () => {
  const sched = { days: { 0: [{ from: "07:30", to: "08:30" }] }, holidays: [] };
  const closed = { open: false, since: null, byUserId: null, autoCloseAt: null };
  const at = (hhmm) => new Date(bd("2026-12-13", hhmm));
  const passFor = (id, minutes, status = "active") => {
    const w = buildPassWindow({ now: at("10:00"), minutes });
    return { studentId: id, status, validFrom: w.validFrom, validUntil: w.validUntil };
  };

  it("lets a scheduled student out during an active pass, even with the gate closed", () => {
    const passes = [passFor(7, 30)];
    expect(decideAccess({ person: student, mode: "scheduled", now: at("10:10"), schedule: sched, state: closed, passes })).toEqual({
      allowed: true,
      reason: "leave_pass",
    });
  });

  it("stops at the exact end time", () => {
    const passes = [passFor(7, 30)];
    expect(decideAccess({ person: student, mode: "scheduled", now: at("10:29"), schedule: sched, state: closed, passes }).allowed).toBe(true);
    expect(decideAccess({ person: student, mode: "scheduled", now: at("10:30"), schedule: sched, state: closed, passes }).allowed).toBe(false);
  });

  it("cancelled / expired / used passes and other students' passes do nothing", () => {
    for (const status of ["cancelled", "expired", "used"]) {
      expect(decideAccess({ person: student, mode: "scheduled", now: at("10:10"), schedule: sched, state: closed, passes: [passFor(7, 30, status)] }).allowed).toBe(false);
    }
    expect(decideAccess({ person: student, mode: "scheduled", now: at("10:10"), schedule: sched, state: closed, passes: [passFor(8, 30)] }).allowed).toBe(false);
  });

  it("a blocked student stays blocked even with a pass", () => {
    expect(decideAccess({ person: student, mode: "blocked", now: at("10:10"), schedule: sched, state: closed, passes: [passFor(7, 30)] })).toEqual({
      allowed: false,
      reason: "blocked",
    });
  });
});
