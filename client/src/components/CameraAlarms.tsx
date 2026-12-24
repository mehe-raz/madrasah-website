// Siren of the Imou cameras: sound it now, or at set times like an alarm clock
// (docs/CAMERA_GUIDE.md). The server rings it (cameraAlarmScheduler.js), so this
// page or the phone does not have to stay open. The Windows program can ring too
// (desktop/src/alarms.js), with any sound.

import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { READY_SOUNDS, desktopAlarms, syncDesktopAlarms } from "../lib/alarmSounds";
import { desktopCamera } from "../lib/localCamera";
import { C } from "../theme/colors";
import { useLanguage } from "../context/AppSettingsContext";
import { AlarmSounds } from "./AlarmSounds";
import { Badge } from "./Badge";
import { Button, Card, Field, Input, Select } from "./ui";
import type { AlarmSound, Camera, CameraAlarm, CameraAlarmInput } from "../types";

const WEEK = [6, 0, 1, 2, 3, 4, 5]; // Saturday first; 0 = Sunday
const NEW_ALARM = {
  name: "",
  atTime: "08:00",
  days: [] as number[],
  seconds: 10,
  sound: "",
  playOn: "camera" as const,
  skipHolidays: false,
  pauseFrom: "",
  pauseTo: "",
  active: true,
  sirenFirst: 0,
  rounds: 1,
  collect: "" as const,
  collectMinutes: 30,
  collectCameraId: null as number | null,
};
/** Calls of the day to start from (names and words: cameras.calls); the times are only a proposal. */
const CALLS = [
  { key: "dawn", atTime: "04:30", collect: "late" },
  { key: "noon", atTime: "14:30", collect: "late" },
  { key: "study", atTime: "08:00", collect: "study" },
  { key: "dua", atTime: "17:00", collect: "" },
  { key: "prayer", atTime: "13:00", collect: "" },
  { key: "meal", atTime: "13:30", collect: "" },
] as const;

const dayList = (days: string) => (days ? days.split(",").map(Number) : []);
const toInput = ({ cameraId, name, atTime, days, seconds, sound, playOn, skipHolidays, pauseFrom, pauseTo, active, sirenFirst, rounds, collect, collectMinutes, collectCameraId }: CameraAlarm): CameraAlarmInput => ({
  cameraId, name, atTime, days: dayList(days), seconds, sound, playOn, skipHolidays, pauseFrom, pauseTo, active, sirenFirst, rounds, collect, collectMinutes, collectCameraId,
});

export function CameraAlarms({ cameras }: { cameras: Camera[] }) {
  const { t, tr } = useLanguage();
  const c = t.cameras;
  const dayNames = [t.gate.day0, t.gate.day1, t.gate.day2, t.gate.day3, t.gate.day4, t.gate.day5, t.gate.day6];

  const [alarms, setAlarms] = useState<CameraAlarm[]>([]);
  const [form, setForm] = useState<CameraAlarmInput>({ ...NEW_ALARM, cameraId: cameras[0].id });
  const [call, setCall] = useState<(typeof CALLS)[number]["key"] | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [sounds, setSounds] = useState<AlarmSound[]>([]);
  const [can, setCan] = useState<Record<number, boolean>>({}); // camera -> takes other sounds than its siren
  const [here, setHere] = useState<Awaited<ReturnType<NonNullable<ReturnType<typeof desktopAlarms>>["status"]>>>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = () => api.cameras.listAlarms().then(setAlarms);
  const loadSounds = () => api.cameras.listAlarmSounds().then(setSounds);
  const loadHere = () => Promise.resolve(desktopAlarms()?.status()).then((status) => setHere(status ?? null));
  /** After a change here: this computer's copy too. */
  const pass = async () => {
    await syncDesktopAlarms();
    await loadHere();
  };

  useEffect(() => {
    Promise.all([load(), loadSounds(), loadHere()]).catch((err) => setError(err instanceof Error ? err.message : c.alarmLoadFailed));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, []);

  useEffect(() => () => player.current?.pause(), []);

  const onCamera = form.playOn === "camera" || form.playOn === "both"; // rung by the server
  const byCloud = form.playOn === "cloud"; // our sound, sent by the server
  const onComputer = !byCloud && form.playOn !== "camera"; // rung by the Windows program
  const byVoice = form.playOn === "voice";
  const camera = cameras.find((cam) => cam.id === form.cameraId);
  const canSay = !!desktopAlarms()?.say;
  const deviceId = byVoice && canSay ? camera?.imouDeviceId : undefined;
  const [reach, setReach] = useState<{ id: string; why: string } | null>(null); // the camera, seen from this computer
  useEffect(() => {
    if (!deviceId) return;
    let left = false;
    void desktopCamera()?.find(deviceId).then((f) => {
      const why = !f?.here ? "NO_ANSWER" : !f.saved ? "NO_CODE" : !f.ready ? "WRONG_CODE" : "";
      if (!left) setReach({ id: deviceId, why });
    });
    return () => {
      left = true;
    };
  }, [deviceId]);
  const whyNot = (why: string) => c.talkErrors[why as keyof typeof c.talkErrors] ?? why;
  const askCamera = onCamera && !!form.sound && can[form.cameraId] === undefined;
  useEffect(() => {
    if (!askCamera) return;
    const id = form.cameraId;
    // No answer (the camera is off): nothing is shown, and it is asked again when ringing.
    api.cameras.ownSound(id).then((r) => setCan((all) => ({ ...all, [id]: r.can })), () => {});
  }, [askCamera, form.cameraId]);

  const soundName = (key: string) =>
    key === "" ? c.soundSiren : key.startsWith("s") ? (sounds.find((s) => `s${s.id}` === key)?.name ?? c.soundGone) : c.readySounds[key as (typeof READY_SOUNDS)[number]];

  /** On this device, whatever it is. */
  const listen = async (key: string) => {
    player.current?.pause();
    try {
      const url = URL.createObjectURL(new Blob([await api.cameras.alarmSoundFile(key || "siren")], { type: "audio/wav" }));
      const audio = new Audio(url);
      audio.onended = audio.onpause = () => URL.revokeObjectURL(url);
      player.current = audio;
      await audio.play();
    } catch {
      setError(c.soundUnreadable);
    }
  };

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
  const start = ({ key, atTime, collect }: (typeof CALLS)[number]) => {
    const { name } = c.calls[key];
    const own = sounds.find((s) => s.name === name);
    setCall(key);
    setEditingId(null);
    setForm({ ...NEW_ALARM, cameraId: form.cameraId, name, atTime, days: [...WEEK], seconds: 20, sound: own ? `s${own.id}` : "chime", playOn: "cloud", collect, collectMinutes: collect === "study" ? 60 : 30, collectCameraId: collect ? form.cameraId : null });
  };
  const reset = () => {
    setCall(null);
    setEditingId(null);
    setForm({ ...NEW_ALARM, cameraId: form.cameraId });
  };

  const soundNow = () => {
    if (!window.confirm(byVoice || byCloud ? c.voiceConfirm : c.sirenConfirm)) return;
    void act(async () => {
      if (byVoice) {
        const desktop = desktopAlarms();
        if (!desktop?.say || !camera) throw new Error(c.voiceElsewhere);
        const sound = form.sound || "siren";
        await desktop.saveSound(sound, new Uint8Array(await api.cameras.alarmSoundFile(sound)));
        const why = await desktop.say({ deviceId: camera.imouDeviceId, channel: Number(camera.imouChannelId) || 0, sound, seconds: form.seconds });
        if (why !== "") throw new Error(whyNot(why ?? "NO_ANSWER"));
        return;
      }
      if (byCloud) {
        const { note: why } = await api.cameras.say(form.cameraId, { seconds: form.seconds, sound: form.sound, sirenFirst: form.sirenFirst, rounds: form.rounds });
        if (why) setError(`${c.soundSirenInstead}: ${why}`);
        return;
      }
      const { note: why } = await api.cameras.siren(form.cameraId, { on: true, seconds: form.seconds, sound: form.sound });
      if (why) setError(`${c.soundSirenInstead}: ${why}`);
    }, (byVoice || byCloud ? c.voiceStarted : c.sirenStarted).replace("{n}", String(form.seconds)));
  };

  const stopAll = () => {
    player.current?.pause();
    void desktopAlarms()?.stop();
    void act(async () => (onCamera || byCloud) && api.cameras.siren(form.cameraId, { on: false }), c.sirenStopped);
  };

  const loudest = () =>
    act(async () => {
      if (!(await api.cameras.loudest(form.cameraId)).done) throw new Error(c.volumeCannot);
    }, c.volumeDone);

  const ringHere = (on: boolean) =>
    act(async () => {
      await desktopAlarms()?.setOn(on);
      await pass();
    });

  const save = () =>
    act(async () => {
      await api.cameras.saveAlarm(editingId, form);
      if (onComputer) await desktopAlarms()?.setOn(true);
      reset();
      await load();
      await pass();
    });

  const toggle = (a: CameraAlarm) =>
    act(async () => {
      await api.cameras.saveAlarm(a.id, { ...toInput(a), active: !a.active });
      await load();
      await pass();
    });

  const remove = (a: CameraAlarm) => {
    if (!window.confirm(c.alarmDeleteConfirm)) return;
    void act(async () => {
      await api.cameras.deleteAlarm(a.id);
      if (editingId === a.id) reset();
      await load();
      await pass();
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
      {here && (
        <label className="events-filter-toggle">
          <input type="checkbox" checked={here.on} disabled={busy} onChange={(e) => ringHere(e.target.checked)} />
          <span>{c.alarmHere}</span>
        </label>
      )}

      <Card>
        <h3 className="page-header__title">{c.callsTitle}</h3>
        <p className="page-subtitle">{c.callsHint}</p>
        <div className="camera-alarm__days">
          {CALLS.map((x) => (
            <Button key={x.key} variant={call === x.key ? "sky" : "outline"} aria-pressed={call === x.key} onClick={() => start(x)}>
              {c.calls[x.key].name}
              {sounds.some((s) => s.name === c.calls[x.key].name) && " ✓"}
            </Button>
          ))}
        </div>
      </Card>

      <Card>
        <h3 className="page-header__title">{editingId ? c.alarmEdit : c.alarmNew}</h3>
        <div className="form-grid">
          <Field label={c.soundWhich}>
            <Select value={form.sound} onChange={(e) => change({ sound: e.target.value })}>
              {["", ...READY_SOUNDS, ...sounds.map((s) => `s${s.id}`)].map((key) => (
                <option key={key} value={key}>
                  {soundName(key)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={c.soundWhere}>
            <Select value={form.playOn} onChange={(e) => change({ playOn: e.target.value as CameraAlarmInput["playOn"] })}>
              <option value="camera">{c.onCamera}</option>
              <option value="cloud">{c.onCloud}</option>
              <option value="voice">{c.onVoice}</option>
              <option value="computer">{c.onComputer}</option>
              <option value="both">{c.onBoth}</option>
            </Select>
          </Field>
          {form.playOn !== "computer" && cameras.length > 1 && (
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

        {onCamera && form.sound && can[form.cameraId] === false && (
          <div className="alert alert--amber">
            {c.soundCameraCannot}{" "}
            <Button onClick={() => change({ playOn: "cloud" })}>{c.soundUseVoice}</Button>
          </div>
        )}
        {onCamera && form.sound && can[form.cameraId] && <p className="page-subtitle">{c.soundCameraCan}</p>}
        {byCloud && (
          <>
            <label className="events-filter-toggle">
              <input type="checkbox" checked={form.sirenFirst > 0} onChange={(e) => change(e.target.checked ? { sirenFirst: 5, rounds: 2 } : { sirenFirst: 0, rounds: 1 })} />
              <span>{c.mixOn}</span>
            </label>
            {form.sirenFirst > 0 && (
              <div className="form-grid">
                <Field label={c.mixSiren}>
                  <Input type="number" min={1} max={60} value={form.sirenFirst} onChange={(e) => change({ sirenFirst: Math.max(1, Number(e.target.value)) })} />
                </Field>
                <Field label={c.mixRounds}>
                  <Input type="number" min={1} max={10} value={form.rounds} onChange={(e) => change({ rounds: Number(e.target.value) })} />
                </Field>
              </div>
            )}
            <p className="page-subtitle">{c.cloudHint}</p>
          </>
        )}
        {byVoice && <p className="page-subtitle">{canSay ? c.voiceHint : c.voiceElsewhere}</p>}
        {deviceId && reach?.id === deviceId && (reach.why ? <div className="alert alert--amber">{whyNot(reach.why)}</div> : <p className="page-subtitle">{c.voiceReady}</p>)}
        {onComputer && !byVoice && <p className="page-subtitle">{here ? c.onComputerHint : c.onComputerElsewhere}</p>}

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
        <div className="form-grid mt-18">
          <Field label={c.collectWhat}>
            <Select
              value={form.collect}
              onChange={(e) => {
                const collect = e.target.value as CameraAlarmInput["collect"];
                change({ collect, collectCameraId: collect ? (form.collectCameraId ?? form.cameraId) : null });
              }}
            >
              <option value="">{c.collectNone}</option>
              <option value="late">{c.collectLate}</option>
              <option value="study">{c.collectStudy}</option>
              <option value="both">{c.collectBoth}</option>
            </Select>
          </Field>
          {form.collect && (
            <>
              <Field label={c.collectCamera}>
                <Select value={form.collectCameraId ?? ""} onChange={(e) => change({ collectCameraId: Number(e.target.value) })}>
                  {cameras.map((cam) => (
                    <option key={cam.id} value={cam.id}>
                      {cam.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={c.collectMinutes}>
                <Input type="number" min={5} max={300} value={form.collectMinutes} onChange={(e) => change({ collectMinutes: Number(e.target.value) })} />
              </Field>
            </>
          )}
        </div>
        {form.collect && <p className="page-subtitle">{c.collectHint}</p>}
        <label className="events-filter-toggle">
          <input type="checkbox" checked={form.skipHolidays} onChange={(e) => change({ skipHolidays: e.target.checked })} />
          <span>{c.alarmSkipHolidays}</span>
        </label>

        <div className="camera-alarm__days">
          <Button variant="sky" solid disabled={busy || !form.atTime} onClick={save}>
            {c.alarmSave}
          </Button>
          {editingId && <Button onClick={reset}>{c.alarmCancel}</Button>}
          <Button onClick={() => listen(form.sound)}>{c.soundListen}</Button>
          {(onCamera || byCloud || canSay) && form.playOn !== "computer" && (
            <Button variant="amber" disabled={busy} onClick={soundNow}>
              {c.sirenNow}
            </Button>
          )}
          {form.playOn !== "computer" && (
            <Button disabled={busy} onClick={loudest}>
              {c.volumeFull}
            </Button>
          )}
          <Button variant="rose" onClick={stopAll}>
            {c.sirenStop}
          </Button>
        </div>
        {error && <div className="alert alert--rose" role="alert">{error}</div>}
        {note && <p className="page-subtitle" role="status">{note}</p>}
      </Card>

      <AlarmSounds
        key={call ?? ""}
        suggested={call && c.calls[call]}
        sounds={sounds}
        onListen={listen}
        onChange={async (added) => {
          await loadSounds();
          if (added) change({ sound: added });
        }}
      />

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
              {soundName(a.sound)} ·{" "}
              {[
                a.playOn !== "computer" && cameras.find((cam) => cam.id === a.cameraId)?.name,
                a.playOn === "voice" ? c.viaComputer : a.playOn === "cloud" ? c.viaCloud : a.playOn !== "camera" && c.onComputer,
              ].filter(Boolean).join(" + ")}{" "}
              · {a.seconds}s
              {a.playOn === "cloud" && a.sirenFirst > 0 && ` · ${tr("cameras.mixLine", { s: String(a.sirenFirst), n: String(a.rounds) })}`}
              {a.collect && ` · ${{ late: c.collectLate, study: c.collectStudy, both: c.collectBoth }[a.collect]} (${cameras.find((cam) => cam.id === a.collectCameraId)?.name ?? "–"}, ${a.collectMinutes} ${c.minutesShort})`}
              {a.pauseFrom && ` · ${c.alarmPaused}: ${a.pauseFrom}${a.pauseTo ? ` – ${a.pauseTo}` : ""}`}
            </div>
            {a.playOn !== "camera" && here?.rang[a.id] && (
              <div className="class-post__meta">
                {here.rang[a.id].failed ? c.alarmHereFailed : c.alarmHereLast}: {here.rang[a.id].at}
              </div>
            )}
            {here?.rang[a.id]?.why && (
              <div className="alert alert--amber">
                {c.voiceFailed} {whyNot(here.rang[a.id].why ?? "")}
              </div>
            )}
            {a.playOn !== "computer" && a.playOn !== "voice" && a.lastNote && !a.lastError && (
              <div className="alert alert--amber">
                {c.soundSirenInstead}: {a.lastNote}
              </div>
            )}
            {a.playOn !== "computer" && a.playOn !== "voice" && a.lastRunKey && !a.lastError && (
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
