// docs/GATE_ACCESS_PLAN.md, ভাগ ১ — "গেটের নিয়ম" screen (Admin/Super Admin).
// Edits the weekly student time windows + holidays, the staff default and
// per-person always/scheduled/blocked rules, all stored by routes/gate.js.
// ভাগ ২ adds the big "গেট চালু/বন্ধ" card. Nothing is sent to the machine yet
// (ভাগ ৪), which the status card says in plain words.

import { useCallback, useEffect, useState } from "react";
import { StudentPicker } from "../components/StudentPicker";
import { Button, Card, Field, Input, Select } from "../components/ui";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import type { GateAccessRow, GateMode, GateStatus, GateWindow, Staff, Student } from "../types";

// Saturday first: the Bangladeshi working week. Keys follow JS getDay()
// (0 = Sunday … 6 = Saturday), same as the server.
const DAY_ORDER = [6, 0, 1, 2, 3, 4, 5];
const DEFAULT_WINDOW: GateWindow = { from: "07:30", to: "08:30" };
const MODES: GateMode[] = ["always", "scheduled", "blocked"];

type DayMap = Record<string, GateWindow[]>;

function errorText(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function GateRules() {
  const { t } = useLanguage();
  const g = t.gate;
  const dayNames = [g.day0, g.day1, g.day2, g.day3, g.day4, g.day5, g.day6];
  const modeLabel = (mode: GateMode | "default") =>
    mode === "always" ? g.modeAlways : mode === "scheduled" ? g.modeScheduled : mode === "blocked" ? g.modeBlocked : g.modeDefault;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  // ভাগ ২ — gate open/close.
  const [status, setStatus] = useState<GateStatus | null>(null);
  const [autoCloseAt, setAutoCloseAt] = useState("");
  const [gateBusy, setGateBusy] = useState(false);
  const [gateMsg, setGateMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Schedule draft (edited locally, saved with one button).
  const [days, setDays] = useState<DayMap>({});
  const [holidays, setHolidays] = useState<string[]>([]);
  const [newHoliday, setNewHoliday] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleMsg, setScheduleMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Staff default.
  const [staffDefault, setStaffDefault] = useState<"always" | "scheduled">("always");
  const [staffBusy, setStaffBusy] = useState(false);
  const [staffMsg, setStaffMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Per-person rules.
  const [accessRows, setAccessRows] = useState<GateAccessRow[]>([]);
  const [staffList, setStaffList] = useState<Staff[]>([]);
  const [personType, setPersonType] = useState<"student" | "staff">("student");
  const [student, setStudent] = useState<Student | null>(null);
  const [staffId, setStaffId] = useState("");
  const [newMode, setNewMode] = useState<GateMode>("always");
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessMsg, setAccessMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const loadAccess = useCallback(async () => {
    setAccessRows(await api.gate.listAccess());
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.all([api.gate.rules(), api.gate.status(), api.gate.listAccess(), api.getStaffList({ status: "Active" })])
      .then(([r, st, rows, staff]) => {
        if (!alive) return;
        setStatus(st);
        setDays(r.schedule.days);
        setHolidays(r.schedule.holidays);
        setStaffDefault(r.staffDefault);
        setAccessRows(rows);
        setStaffList(staff);
      })
      .catch((err) => {
        if (alive) setLoadError(errorText(err, g.loadFailed));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [g.loadFailed]);

  // ── ভাগ ২: গেট চালু/বন্ধ ────────────────────────────────────────────────
  const reloadStatus = async () => {
    setStatus(await api.gate.status());
  };

  const openGate = async () => {
    setGateBusy(true);
    setGateMsg(null);
    try {
      await api.gate.open(autoCloseAt || null);
      await reloadStatus();
      setAutoCloseAt("");
      setGateMsg({ kind: "ok", text: g.openedMsg });
    } catch (err) {
      setGateMsg({ kind: "error", text: errorText(err, g.actionFailed) });
      // The state may have changed elsewhere (e.g. already opened) — refresh.
      void reloadStatus().catch(() => undefined);
    } finally {
      setGateBusy(false);
    }
  };

  const closeGate = async () => {
    if (!window.confirm(g.confirmClose)) return;
    setGateBusy(true);
    setGateMsg(null);
    try {
      await api.gate.close();
      await reloadStatus();
      setGateMsg({ kind: "ok", text: g.closedMsg });
    } catch (err) {
      setGateMsg({ kind: "error", text: errorText(err, g.actionFailed) });
    } finally {
      setGateBusy(false);
    }
  };

  // ── schedule editing ────────────────────────────────────────────────────
  const addWindow = (day: number) => {
    setDays((prev) => ({ ...prev, [day]: [...(prev[day] || []), { ...DEFAULT_WINDOW }] }));
  };

  const changeWindow = (day: number, index: number, field: keyof GateWindow, value: string) => {
    setDays((prev) => ({
      ...prev,
      [day]: (prev[day] || []).map((w, i) => (i === index ? { ...w, [field]: value } : w)),
    }));
  };

  const removeWindow = (day: number, index: number) => {
    setDays((prev) => ({ ...prev, [day]: (prev[day] || []).filter((_, i) => i !== index) }));
  };

  const addHoliday = () => {
    if (!newHoliday) return;
    setHolidays((prev) => (prev.includes(newHoliday) ? prev : [...prev, newHoliday].sort()));
    setNewHoliday("");
  };

  const saveSchedule = async () => {
    const cleaned: DayMap = {};
    for (const [day, list] of Object.entries(days)) {
      if (list.some((w) => !w.from || !w.to || w.from === w.to)) {
        setScheduleMsg({ kind: "error", text: g.windowInvalid });
        return;
      }
      if (list.length) cleaned[day] = list;
    }
    setScheduleBusy(true);
    setScheduleMsg(null);
    try {
      const saved = await api.gate.saveSchedule({ days: cleaned, holidays });
      setDays(saved.days);
      setHolidays(saved.holidays);
      setScheduleMsg({ kind: "ok", text: g.saved });
    } catch (err) {
      setScheduleMsg({ kind: "error", text: errorText(err, g.saveFailed) });
    } finally {
      setScheduleBusy(false);
    }
  };

  // ── staff default ───────────────────────────────────────────────────────
  const saveStaffDefault = async () => {
    setStaffBusy(true);
    setStaffMsg(null);
    try {
      const res = await api.gate.saveStaffDefault(staffDefault);
      setStaffDefault(res.staffDefault);
      setStaffMsg({ kind: "ok", text: g.saved });
    } catch (err) {
      setStaffMsg({ kind: "error", text: errorText(err, g.saveFailed) });
    } finally {
      setStaffBusy(false);
    }
  };

  // ── per-person rules ────────────────────────────────────────────────────
  const setAccess = async (type: "student" | "staff", personId: number, mode: GateMode | "default") => {
    setAccessBusy(true);
    setAccessMsg(null);
    try {
      await api.gate.setAccess({ personType: type, personId, mode });
      await loadAccess();
      setAccessMsg({ kind: "ok", text: g.saved });
    } catch (err) {
      setAccessMsg({ kind: "error", text: errorText(err, g.saveFailed) });
    } finally {
      setAccessBusy(false);
    }
  };

  const submitNewAccess = async () => {
    const personId = personType === "student" ? student?.id : Number(staffId);
    if (!personId) {
      setAccessMsg({ kind: "error", text: g.pickPersonFirst });
      return;
    }
    await setAccess(personType, personId, newMode);
    setStudent(null);
    setStaffId("");
  };

  if (loading) return <p className="field-block__label">…</p>;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">{g.title}</h2>
          <p className="page-subtitle">{g.subtitle}</p>
        </div>
      </div>

      {loadError && <div className="alert alert--rose">{loadError}</div>}

      {status && (
        <Card className="gate-card">
          <h3 className="section-title">{g.stateTitle}</h3>
          <p className={`gate-state ${status.isOpen ? "gate-state--open" : "gate-state--closed"}`}>
            {status.isOpen ? g.stateOpen : g.stateClosed}
          </p>
          <p className="field-block__label">
            {g.stateNow}: {status.nowBd}
            {status.isOpen && status.state.since && ` · ${g.stateSince}: ${new Date(status.state.since).toLocaleTimeString()}`}
          </p>
          {status.isOpen && (
            <p className="field-block__label">
              {status.state.autoCloseAt ? `${g.stateAutoCloseAt}: ${status.state.autoCloseAt}` : g.stateNoAutoClose}
            </p>
          )}
          {status.todayHoliday && <div className="alert alert--amber">{g.todayHolidayWarn}</div>}
          {status.machine.failed > 0 && (
            <div className="alert alert--rose">
              {g.machineFailed.replace("{count}", String(status.machine.failed))}
              {status.machine.lastFailed?.error && ` ${g.machineLastError}: ${status.machine.lastFailed.error}`}
            </div>
          )}
          {status.machine.pending > 0 && (
            <p className="field-block__label">{g.machinePending.replace("{count}", String(status.machine.pending))}</p>
          )}
          {/* ভাগ ৫ — did the last command reach the machine? */}
          {status.machine.connection === "none" && <p className="field-block__label">{g.machineNone}</p>}
          {status.machine.connection === "never" && <p className="field-block__label">{g.machineNever}</p>}
          {status.machine.connection === "stale" && status.machine.lastSeenAt && (
            <div className="alert alert--amber">
              {g.machineStale.replace(
                "{time}",
                new Date(status.machine.lastSeenAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
              )}
            </div>
          )}
          {status.machine.connection === "online" && status.machine.pending === 0 && status.machine.failed === 0 && (
            <p className="field-block__label gate-state--open">{g.machineReached}</p>
          )}

          {status.isOpen ? (
            <Button variant="rose" solid className="gate-big-btn" fullWidth onClick={closeGate} disabled={gateBusy}>
              {gateBusy ? g.closing : g.closeGate}
            </Button>
          ) : (
            <>
              <div className="gate-open-form">
                <Field label={g.autoCloseLabel}>
                  <Input type="time" value={autoCloseAt} onChange={(e) => setAutoCloseAt(e.target.value)} />
                </Field>
              </div>
              <p className="field-block__label mb-10">{g.autoCloseHint}</p>
              <Button variant="emerald" solid className="gate-big-btn" fullWidth onClick={openGate} disabled={gateBusy}>
                {gateBusy ? g.opening : g.openGate}
              </Button>
            </>
          )}

          {gateMsg && <div className={`alert ${gateMsg.kind === "ok" ? "alert--emerald" : "alert--rose"} mt-18`}>{gateMsg.text}</div>}
          <p className="field-block__label mt-18">{g.stateHint}</p>

          <h3 className="section-title gate-subsection">{g.alwaysTitle}</h3>
          <p className="field-block__label">{g.alwaysHint}</p>
          <p className="gate-always-list">
            <strong>{g.alwaysStaff} ({status.alwaysAllowed.staff.length}):</strong>{" "}
            {status.alwaysAllowed.staff.length
              ? status.alwaysAllowed.staff.map((p) => p.name).join(", ")
              : g.alwaysNone}
          </p>
          <p className="gate-always-list">
            <strong>{g.alwaysStudents} ({status.alwaysAllowed.students.length}):</strong>{" "}
            {status.alwaysAllowed.students.length
              ? status.alwaysAllowed.students.map((p) => p.name).join(", ")
              : g.alwaysNone}
          </p>
        </Card>
      )}

      {/* ── student time windows + holidays ── */}
      <Card className="gate-card">
        <h3 className="section-title">{g.scheduleTitle}</h3>
        <p className="field-block__label mb-10">{g.scheduleHint}</p>

        {DAY_ORDER.map((day) => {
          const list = days[day] || [];
          return (
            <div key={day} className="gate-day">
              <div className="gate-day__title">{dayNames[day]}</div>
              {!list.length && <p className="field-block__label">{g.noWindows}</p>}
              {list.map((w, index) => (
                <div key={index} className="gate-window">
                  <Field label={g.fromLabel}>
                    <Input type="time" value={w.from} onChange={(e) => changeWindow(day, index, "from", e.target.value)} />
                  </Field>
                  <Field label={g.toLabel}>
                    <Input type="time" value={w.to} onChange={(e) => changeWindow(day, index, "to", e.target.value)} />
                  </Field>
                  <Button variant="rose" onClick={() => removeWindow(day, index)}>
                    {g.removeWindow}
                  </Button>
                </div>
              ))}
              <Button variant="sky" onClick={() => addWindow(day)}>
                {g.addWindow}
              </Button>
            </div>
          );
        })}

        <h3 className="section-title gate-subsection">{g.holidaysTitle}</h3>
        <p className="field-block__label mb-10">{g.holidaysHint}</p>
        <div className="gate-window">
          <Field label={g.holidayDate}>
            <Input type="date" value={newHoliday} onChange={(e) => setNewHoliday(e.target.value)} />
          </Field>
          <Button variant="sky" onClick={addHoliday} disabled={!newHoliday}>
            {g.addHoliday}
          </Button>
        </div>
        {!holidays.length && <p className="field-block__label">{g.noHolidays}</p>}
        <div className="gate-chips">
          {holidays.map((d) => (
            <span key={d} className="gate-chip">
              {d}
              <Button variant="outline" onClick={() => setHolidays((prev) => prev.filter((x) => x !== d))} aria-label={g.removeWindow}>
                ×
              </Button>
            </span>
          ))}
        </div>

        {scheduleMsg && <div className={`alert ${scheduleMsg.kind === "ok" ? "alert--emerald" : "alert--rose"} mt-18`}>{scheduleMsg.text}</div>}
        <Button variant="teal" solid onClick={saveSchedule} disabled={scheduleBusy} className="mt-18">
          {scheduleBusy ? g.saving : g.saveSchedule}
        </Button>
      </Card>

      {/* ── staff default ── */}
      <Card className="gate-card">
        <h3 className="section-title">{g.staffTitle}</h3>
        <p className="field-block__label mb-10">{g.staffHint}</p>
        <div className="form-grid">
          <Field label={g.modeLabel}>
            <Select value={staffDefault} onChange={(e) => setStaffDefault(e.target.value === "scheduled" ? "scheduled" : "always")}>
              <option value="always">{g.modeAlways}</option>
              <option value="scheduled">{g.modeScheduled}</option>
            </Select>
          </Field>
        </div>
        {staffMsg && <div className={`alert ${staffMsg.kind === "ok" ? "alert--emerald" : "alert--rose"}`}>{staffMsg.text}</div>}
        <Button variant="teal" solid onClick={saveStaffDefault} disabled={staffBusy}>
          {staffBusy ? g.saving : g.saveStaffDefault}
        </Button>
      </Card>

      {/* ── per-person rules ── */}
      <Card className="gate-card">
        <h3 className="section-title">{g.accessTitle}</h3>
        <p className="field-block__label mb-10">{g.accessHint}</p>

        <div className="form-grid">
          <Field label={g.personTypeLabel}>
            <Select value={personType} onChange={(e) => setPersonType(e.target.value === "staff" ? "staff" : "student")}>
              <option value="student">{g.personTypeStudent}</option>
              <option value="staff">{g.personTypeStaff}</option>
            </Select>
          </Field>
          {personType === "student" ? (
            <div className="ds-field">
              <span className="ds-label">{g.personTypeStudent}</span>
              <StudentPicker value={student} onSelect={setStudent} placeholder={g.pickStudent} />
            </div>
          ) : (
            <Field label={g.personTypeStaff}>
              <Select value={staffId} onChange={(e) => setStaffId(e.target.value)}>
                <option value="">{g.pickStaff}</option>
                {staffList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} — {s.designation}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label={g.modeLabel}>
            <Select value={newMode} onChange={(e) => setNewMode(MODES.find((m) => m === e.target.value) || "always")}>
              {MODES.map((m) => (
                <option key={m} value={m}>
                  {modeLabel(m)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Button variant="teal" solid onClick={submitNewAccess} disabled={accessBusy}>
          {g.setMode}
        </Button>
        {accessMsg && <div className={`alert ${accessMsg.kind === "ok" ? "alert--emerald" : "alert--rose"} mt-18`}>{accessMsg.text}</div>}

        <div className="mt-18">
          {!accessRows.length && <p className="field-block__label">{g.noAccessRows}</p>}
          {accessRows.map((row) => (
            <div key={row.id} className="gate-row">
              <div>
                <div className="gate-row__name">{row.name || g.unknownPerson}</div>
                <div className="gate-row__meta">
                  {row.personType === "student"
                    ? [g.personTypeStudent, row.class, row.roll].filter(Boolean).join(" · ")
                    : [g.personTypeStaff, row.designation].filter(Boolean).join(" · ")}
                </div>
              </div>
              <Select
                value={row.mode}
                disabled={accessBusy}
                onChange={(e) => {
                  const value = e.target.value;
                  const next = value === "default" ? "default" : MODES.find((m) => m === value);
                  if (next) void setAccess(row.personType, row.personId, next);
                }}
              >
                {MODES.map((m) => (
                  <option key={m} value={m}>
                    {modeLabel(m)}
                  </option>
                ))}
                <option value="default">{g.modeDefault}</option>
              </Select>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
