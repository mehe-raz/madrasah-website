// Siren of the Imou cameras: sound it now, or at set times like an alarm clock
// (docs/CAMERA_GUIDE.md). The server rings it (cameraAlarmScheduler.js), so this
// page or the phone does not have to stay open.

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { C } from "../theme/colors";
import { useLanguage } from "../context/AppSettingsContext";
import { Badge } from "./Badge";
import { Button, Card, Field, Input, Select } from "./ui";
import type { Camera, CameraAlarm, CameraAlarmInput } from "../types";

const WEEK = [6, 0, 1, 2, 3, 4, 5]; // Saturday first; 0 = Sunday
const NEW_ALARM = {
  name: "",
  atTime: "08:00",
  days: [] as number[],
  seconds: 10,
  skipHolidays: false,
  pauseFrom: "",
  pauseTo: "",
  active: true,
};

const dayList = (days: string) => (days ? days.split(",").map(Number) : []);
const toInput = ({ cameraId, name, atTime, days, seconds, skipHolidays, pauseFrom, pauseTo, active }: CameraAlarm): CameraAlarmInput => ({
  cameraId, name, atTime, days: dayList(days), seconds, skipHolidays, pauseFrom, pauseTo, active,
});

export function CameraAlarms({ cameras }: { cameras: Camera[] }) {
  const { t } = useLanguage();
  const c = t.cameras;
  const dayNames = [t.gate.day0, t.gate.day1, t.gate.day2, t.gate.day3, t.gate.day4, t.gate.day5, t.gate.day6];

  const [alarms, setAlarms] = useState<CameraAlarm[]>([]);
  const [form, setForm] = useState<CameraAlarmInput>({ ...NEW_ALARM, cameraId: cameras[0].id });
  const [editingId, setEditingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = () => api.cameras.listAlarms().then(setAlarms);

  useEffect(() => {
    load().catch((err) => setError(err instanceof Error ? err.message : c.alarmLoadFailed));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, []);

  const act = async (work: () => Promise<unknown>, done = "") => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await work();
      setNote(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : c.alarmSaveFailed);
    } finally {
      setBusy(false);
    }
  };

  const change = (part: Partial<CameraAlarmInput>) => setForm((f) => ({ ...f, ...part }));
  const reset = () => {
    setEditingId(null);
    setForm({ ...NEW_ALARM, cameraId: form.cameraId });
  };

  const soundNow = () => {
    if (!window.confirm(c.sirenConfirm)) return;
    void act(
      () => api.cameras.siren(form.cameraId, { on: true, seconds: form.seconds }),
      c.sirenStarted.replace("{n}", String(form.seconds))
    );
  };

  const save = () =>
    act(async () => {
      await api.cameras.saveAlarm(editingId, form);
      reset();
      await load();
    });

  const toggle = (a: CameraAlarm) =>
    act(async () => {
      await api.cameras.saveAlarm(a.id, { ...toInput(a), active: !a.active });
      await load();
    });

  const remove = (a: CameraAlarm) => {
    if (!window.confirm(c.alarmDeleteConfirm)) return;
    void act(async () => {
      await api.cameras.deleteAlarm(a.id);
      if (editingId === a.id) reset();
      await load();
    });
  };

  const daysText = (days: string) => {
    const list = dayList(days);
    if (list.length === 0) return c.alarmOnce;
    if (list.length === 7) return c.alarmEveryDay;
    return WEEK.filter((d) => list.includes(d)).map((d) => dayNames[d]).join(", ");
  };

  return (
    <>
      <h3 className="section-heading mt-18">{c.alarmTitle}</h3>
      <p className="page-subtitle">{c.alarmHint}</p>

      <Card>
        <h3 className="page-header__title">{editingId ? c.alarmEdit : c.alarmNew}</h3>
        <div className="form-grid">
          {cameras.length > 1 && (
            <Field label={c.cameraSectionTitle}>
              <Select value={form.cameraId} onChange={(e) => change({ cameraId: Number(e.target.value) })}>
                {cameras.map((cam) => (
                  <option key={cam.id} value={cam.id}>
                    {cam.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label={c.alarmTime}>
            <Input type="time" value={form.atTime} onChange={(e) => change({ atTime: e.target.value })} />
          </Field>
          <Field label={c.alarmSeconds}>
            <Input type="number" min={3} max={300} value={form.seconds} onChange={(e) => change({ seconds: Number(e.target.value) })} />
          </Field>
          <Field label={c.alarmName}>
            <Input
              value={form.name}
              maxLength={60}
              placeholder={c.alarmNamePlaceholder}
              onChange={(e) => change({ name: e.target.value })}
            />
          </Field>
          <Field label={c.alarmPauseFrom}>
            <Input
              type="date"
              value={form.pauseFrom}
              onChange={(e) => change({ pauseFrom: e.target.value, ...(e.target.value ? {} : { pauseTo: "" }) })}
            />
          </Field>
          {form.pauseFrom && (
            <Field label={c.alarmPauseTo}>
              <Input type="date" min={form.pauseFrom} value={form.pauseTo} onChange={(e) => change({ pauseTo: e.target.value })} />
            </Field>
          )}
        </div>

        <p className="ds-label mt-18">{c.alarmDays}</p>
        <div className="camera-alarm__days">
          <Button
            variant={form.days.length === 7 ? "sky" : "outline"}
            aria-pressed={form.days.length === 7}
            onClick={() => change({ days: form.days.length === 7 ? [] : [...WEEK] })}
          >
            {c.alarmEveryDay}
          </Button>
          {WEEK.map((d) => {
            const on = form.days.includes(d);
            return (
              <Button
                key={d}
                variant={on ? "sky" : "outline"}
                aria-pressed={on}
                onClick={() => change({ days: on ? form.days.filter((x) => x !== d) : [...form.days, d] })}
              >
                {dayNames[d]}
              </Button>
            );
          })}
        </div>
        <label className="events-filter-toggle">
          <input type="checkbox" checked={form.skipHolidays} onChange={(e) => change({ skipHolidays: e.target.checked })} />
          <span>{c.alarmSkipHolidays}</span>
        </label>

        <div className="class-post__actions">
          <Button variant="sky" solid disabled={busy || !form.atTime} onClick={save}>
            {c.alarmSave}
          </Button>
          {editingId && <Button onClick={reset}>{c.alarmCancel}</Button>}
          <Button variant="amber" disabled={busy} onClick={soundNow}>
            {c.sirenNow}
          </Button>
          <Button variant="rose" onClick={() => act(() => api.cameras.siren(form.cameraId, { on: false }), c.sirenStopped)}>
            {c.sirenStop}
          </Button>
        </div>
        {error && <div className="alert alert--rose" role="alert">{error}</div>}
        {note && <p className="page-subtitle" role="status">{note}</p>}
      </Card>

      <Card>
        {alarms.length === 0 && <p className="page-subtitle">{c.alarmNone}</p>}
        {alarms.map((a) => (
          <Card key={a.id} tight className="class-post">
            <div className="class-post__head">
              <Badge label={a.active ? c.active : c.inactive} color={a.active ? C.emerald : C.slate} />
              <span className="class-post__meta">{daysText(a.days)}</span>
            </div>
            <div className="class-post__title">
              {a.atTime} {a.name}
            </div>
            <div className="class-post__meta">
              {cameras.find((cam) => cam.id === a.cameraId)?.name} · {a.seconds}s
              {a.pauseFrom && ` · ${c.alarmPaused}: ${a.pauseFrom}${a.pauseTo ? ` – ${a.pauseTo}` : ""}`}
            </div>
            {a.lastRunKey && !a.lastError && (
              <div className="class-post__meta">
                {c.alarmLast}: {a.lastRunKey}
              </div>
            )}
            {a.lastError && (
              <div className="alert alert--rose">
                {c.alarmFailed} ({a.lastRunKey}): {a.lastError}
              </div>
            )}
            <div className="class-post__actions">
              <Button variant={a.active ? "outline" : "emerald"} disabled={busy} onClick={() => toggle(a)}>
                {a.active ? c.deactivate : c.activate}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  setEditingId(a.id);
                  setForm(toInput(a));
                }}
              >
                {c.alarmEdit}
              </Button>
              <Button variant="rose" disabled={busy} onClick={() => remove(a)}>
                {c.alarmDelete}
              </Button>
            </div>
          </Card>
        ))}
      </Card>
    </>
  );
}
