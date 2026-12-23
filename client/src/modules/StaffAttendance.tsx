// docs/STAFF_ATTENDANCE_PLAN.md, Phase 6 — daily staff attendance UI.
// Wires api.getStaffAttendance/saveStaffAttendance (Phase 6) against
// routes/staffAttendance.js (Phase 3). Structurally the staff-side twin of
// modules/Attendance.tsx (student attendance) — same 3-state
// present/absent/late vocabulary and the same offline-outbox save via
// requestOrQueue (see api.ts) — but rebuilt with design-system components
// instead of Attendance.tsx's legacy inline styles, since this is a brand
// new file (AGENTS.md's Design System rule applies in full here, unlike
// Attendance.tsx which is grandfathered).
import { useCallback, useEffect, useState } from "react";
import { Badge } from "../components/Badge";
import { SkeletonCardList } from "../components/Skeleton";
import { Button, Card, Field, Input } from "../components/ui";
import { useLanguage } from "../context/AppSettingsContext";
import { useChoice } from "../components/ChoiceDialog";
import { api } from "../lib/api";
import { describeMismatch } from "../lib/syncPolicy";
import { isoToTimeInput, timeInputToIso } from "../lib/attendanceTime";
import type { StaffAttendanceRow } from "../types";
import { C } from "../theme/colors";

// Same literal Bengali values as ATTENDANCE_STATUSES in
// server/src/lib/opsSchemas.js — the status column is language-independent
// of the UI locale, matching how modules/Attendance.tsx already works.
const PRESENT = "উপস্থিত";
const ABSENT = "অনুপস্থিত";
const LATE = "দেরিতে";

export function StaffAttendance() {
  const { t } = useLanguage();
  const c = t.staffAttendance;

  const [date, setDate] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }));
  const [rows, setRows] = useState<StaffAttendanceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);
  const [queued, setQueued] = useState(false);
  // docs/SHIFT_SCHEDULE_PLAN.md, Phase 7 — manual entry/exit time inputs,
  // keyed by staffId. Same "separate from the ISO strings on the row"
  // reasoning as modules/Attendance.tsx — see that file's comment.
  const [entryInputs, setEntryInputs] = useState<Record<number, string>>({});
  const [exitInputs, setExitInputs] = useState<Record<number, string>>({});
  // Only rows that differ from the loaded sheet are sent; see modules/Attendance.tsx.
  const [shown, setShown] = useState<Record<number, { att: string; entry: string; exit: string }>>({});
  const { ask, dialog } = useChoice();

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    api
      .getStaffAttendance(date)
      .then((res) => {
        setRows(res.staff);
        setDate(res.date);
        const entries: Record<number, string> = {};
        const exits: Record<number, string> = {};
        res.staff.forEach((r) => {
          entries[r.id] = isoToTimeInput(r.entryTime);
          exits[r.id] = isoToTimeInput(r.exitTime);
        });
        setEntryInputs(entries);
        setExitInputs(exits);
        setShown(Object.fromEntries(res.staff.map((r) => [r.id, { att: r.att || "", entry: entries[r.id], exit: exits[r.id] }])));
      })
      .catch((err) => {
        setRows([]); // never another day's marks under this date
        setError(err instanceof Error ? err.message : c.loadFailed);
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- c intentionally excluded, same reasoning as CallListView.tsx's load()
  }, [date]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() intentionally sets loading=true immediately so the page shows a loading state right away; the rest of its state updates land after the request resolves
    load();
  }, [load]);

  const setStatus = (id: number, status: string) => setRows(rows.map((r) => (r.id === id ? { ...r, att: status } : r)));

  const markAll = (status: string) => setRows(rows.map((r) => ({ ...r, att: status })));

  const handleSave = async () => {
    const marked = rows.filter((r) => r.att || entryInputs[r.id] || exitInputs[r.id]);
    if (marked.length === 0) {
      setSaveError(c.markFirst);
      return;
    }
    const changed = marked.filter((r) => {
      const before = shown[r.id];
      return !before || (r.att || "") !== before.att || (entryInputs[r.id] || "") !== before.entry || (exitInputs[r.id] || "") !== before.exit;
    });
    if (changed.length === 0) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      return;
    }
    const records = changed.map((r) => {
      const before = shown[r.id];
      const time = (value: string | undefined, old: string | undefined) => (value && value !== old ? timeInputToIso(date, value) : undefined);
      return {
        staffId: r.id,
        status: r.att || PRESENT,
        base: before?.att ?? "",
        entryTime: time(entryInputs[r.id], before?.entry),
        exitTime: time(exitInputs[r.id], before?.exit),
      };
    });
    setSaving(true);
    setSaveError("");
    try {
      let result = await api.saveStaffAttendance(records, date);
      const differ = result.data?.conflicts ?? [];
      if (differ.length) {
        const mine = await ask({
          title: t.duplicates.differTitle,
          message: t.duplicates.sheetDiffer.replace("{count}", String(differ.length)),
          lines: differ.map((m) => describeMismatch(m, t.duplicates)),
          yes: t.duplicates.keepMine,
          no: t.duplicates.keepTheirs,
        });
        const ids = new Set(differ.map((m) => m.id));
        if (mine) result = await api.saveStaffAttendance(records.filter((r) => ids.has(r.staffId)).map((r) => ({ ...r, base: undefined })), date);
      }
      if (result.queued) {
        // Same reasoning as Attendance.tsx: nothing reached the server
        // yet, so reloading now would overwrite these selections with
        // stale server state — the outbox flushes on its own once the
        // connection returns.
        setShown((prev) => ({
          ...prev,
          ...Object.fromEntries(changed.map((r) => [r.id, { att: r.att || "", entry: entryInputs[r.id] || "", exit: exitInputs[r.id] || "" }])),
        }));
        setQueued(true);
        setTimeout(() => setQueued(false), 3000);
      } else {
        load();
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : c.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const statusVariant = (row: StaffAttendanceRow, status: string): "sky" | "outline" => (row.att === status ? "sky" : "outline");

  return (
    <div>
      {dialog}
      <div className="page-header">
        <div>
          <h2 className="page-title">{c.title}</h2>
          <p className="page-subtitle">{c.subtitle}</p>
        </div>
        {saved && <Badge label={c.saved} color={C.emerald} />}
        {queued && <Badge label={c.queued} color={C.amber} />}
      </div>

      <Card>
        <div className="form-grid">
          <Field label={c.date}>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>

        {!loading && rows.some((r) => !r.att) && (
          <p className="page-subtitle">
            {c.notTaken}: {rows.filter((r) => !r.att).length}
          </p>
        )}
        {saveError && <div className="alert alert--rose">{saveError}</div>}

        <div className="staff-attendance-toolbar">
          <span className="page-subtitle">{c.markAll}:</span>
          <Button variant="emerald" onClick={() => markAll(PRESENT)}>
            {c.present}
          </Button>
          <Button variant="amber" onClick={() => markAll(LATE)}>
            {c.late}
          </Button>
          <Button variant="rose" onClick={() => markAll(ABSENT)}>
            {c.absent}
          </Button>
        </div>
      </Card>

      <Card>
        {loading && <SkeletonCardList count={3} lines={2} />}
        {!loading && error && <div className="alert alert--rose">{error}</div>}
        {!loading && !error && rows.length === 0 && <p className="page-subtitle">{c.noStaff}</p>}

        {!loading &&
          !error &&
          rows.map((row) => (
            <Card key={row.id} tight className="class-post">
              <div className="class-post__head">
                <Badge label={row.designation} color={C.sky} />
                {row.class && <span className="class-post__meta">{row.class}</span>}
                {/* docs/SHIFT_SCHEDULE_PLAN.md, Phase 7 — server-computed
                    minutes-late badge (routes/staffAttendance.js's
                    lateMinutesFor); only rendered when positive, same
                    reasoning as modules/Attendance.tsx's badge. */}
                {!!row.lateMinutes && row.lateMinutes > 0 && (
                  <Badge label={c.lateByMinutes.replace("{count}", String(row.lateMinutes))} color={C.amber} />
                )}
              </div>
              <div className="class-post__title">{row.name}</div>
              <div className="class-post__actions">
                <Button variant={statusVariant(row, PRESENT)} onClick={() => setStatus(row.id, PRESENT)}>
                  {c.present}
                </Button>
                <Button variant={statusVariant(row, LATE)} onClick={() => setStatus(row.id, LATE)}>
                  {c.late}
                </Button>
                <Button variant={statusVariant(row, ABSENT)} onClick={() => setStatus(row.id, ABSENT)}>
                  {c.absent}
                </Button>
              </div>
              <div className="form-grid">
                <Field label={c.entryTimeLabel}>
                  <Input
                    type="time"
                    value={entryInputs[row.id] || ""}
                    onChange={(e) => setEntryInputs({ ...entryInputs, [row.id]: e.target.value })}
                  />
                </Field>
                <Field label={c.exitTimeLabel}>
                  <Input
                    type="time"
                    value={exitInputs[row.id] || ""}
                    onChange={(e) => setExitInputs({ ...exitInputs, [row.id]: e.target.value })}
                  />
                </Field>
              </div>
            </Card>
          ))}
      </Card>

      {!loading && !error && rows.length > 0 && (
        <div className="class-post__actions">
          <Button variant="sky" solid onClick={handleSave} disabled={saving}>
            {saving ? c.saving : c.save}
          </Button>
        </div>
      )}
    </div>
  );
}
