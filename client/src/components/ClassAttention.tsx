// Reading time and calls (docs/CLASS_ATTENTION.md): who came late to their seat,
// who looked elsewhere for long. The alarms say when (CameraAlarms.tsx), a
// teacher decides about doubts, and each child has a page of their own times.
import { useCallback, useEffect, useState } from "react";
import { ClassClip } from "./ClassClip";
import { ClassSeats } from "./ClassSeats";
import { Enlarged } from "./Enlarged";
import { Button, Card, Field, Select } from "./ui";
import { useLanguage } from "../context/AppSettingsContext";
import { recognition } from "../lib/peopleRecognition";
import type { ClassEvent, ClassOverview, ClassReport, Part, WatchedCamera } from "../lib/peopleRecognition";

const EVERY_MS = 3000;
const minutes = (seconds: number) => String(Math.round(seconds / 6) / 10);

export function ClassAttention({ cameras, isAdmin, onError }: { cameras: WatchedCamera[]; isAdmin: boolean; onError: (err: unknown) => void }) {
  const { t, tr, lang } = useLanguage();
  const p = t.classAttention;
  const say = (key: string, values: Record<string, string>) => tr(`classAttention.${key}`, values);
  const [view, setView] = useState<ClassOverview | null>(null);
  const [editing, setEditing] = useState<WatchedCamera | null>(null);
  const [clip, setClip] = useState<{ id: string; title: string } | null>(null);
  const [zoom, setZoom] = useState<{ cameraId: number; box: Part; title: string } | null>(null);
  const [child, setChild] = useState("");
  const [report, setReport] = useState<ClassReport | null>(null);
  const [note, setNote] = useState("");

  const load = useCallback(() => recognition.classes().then(setView).catch(onError), [onError]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => !document.hidden && void load(), EVERY_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  const waiting = view?.waitingCount;
  useEffect(() => {
    if (!child) return;
    let over = false;
    recognition
      .classReport(child)
      .then((r) => !over && setReport(r))
      .catch(onError);
    return () => {
      over = true;
    };
  }, [child, waiting, onError]);

  if (!view) return <p className="page-subtitle">{t.common.loading}</p>;
  if (editing) {
    return (
      <ClassSeats
        camera={editing}
        room={view.rooms.find((r) => r.camera.id === editing.id)}
        onError={onError}
        onDone={() => {
          setEditing(null);
          void load();
        }}
      />
    );
  }

  const locale = lang === "bn" ? "bn-BD" : "en-GB";
  const clock = (at: number) => new Date(at).toLocaleTimeString(locale, { timeStyle: "medium" });
  const day = (at: number) => new Date(at).toLocaleDateString(locale, { dateStyle: "medium" });
  const act = (work: Promise<unknown>) => void work.then(load).catch(onError);
  const what = (e: ClassEvent) => (e.kind === "talk" ? say("talkWith", { name: e.with ?? "–" }) : e.kind === "late" ? (e.never ? p.never : say("lateBy", { n: minutes((e.to - e.from) / 1000) })) : p.kinds[e.kind]);
  const when = (e: ClassEvent) => (e.kind === "late" ? `${e.title}, ${e.camera}` : `${clock(e.from)} – ${clock(e.to)} (${say("seconds", { n: String(Math.round((e.to - e.from) / 1000)) })}), ${e.camera}`);
  const show = (e: ClassEvent) => e.clip > 0 && <Button onClick={() => setClip({ id: e.id, title: `${e.who.name}: ${what(e)}` })}>{p.showClip}</Button>;

  const judged = Object.entries(view.score) as [ClassEvent["kind"], [number, number]][];
  const events = report?.events ?? [];
  const read = report?.days.filter((d) => d.seconds) ?? [];
  const calls = report?.days.filter((d) => typeof d.satAfter === "number" && !d.unsure) ?? [];
  const sum = (key: "book" | "away" | "up" | "gone" | "unclear") => read.reduce((all, d) => all + (d.seconds?.[key] ?? 0), 0);
  const most = (list: string[]) => {
    const counts = new Map<string, number>();
    for (const x of list) counts.set(x, (counts.get(x) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0];
  };
  const hour = most(events.filter((e) => e.kind !== "late").map((e) => new Date(e.from).toLocaleTimeString(locale, { hour: "numeric" })));
  const partner = most(events.flatMap((e) => (e.with ? [e.with] : [])));
  const days = [...new Set(events.map((e) => day(e.from)))];

  return (
    <div className="people-page">
      {clip && <ClassClip key={clip.id} {...clip} onError={onError} onClose={() => setClip(null)} />}
      {zoom && <Enlarged {...zoom} onClose={() => setZoom(null)} />}

      <Card>
        <h3 className="page-header__title">{p.roomsTitle}</h3>
        <p className="page-subtitle">{p.roomsHint}</p>
        {view.rooms.map((room) => {
          const live = room.now.find((n) => n.kind === "study") ?? room.now[0];
          return (
            <div key={room.camera.id} className="people-person">
              <div className="people-person__head">
                <strong>{room.camera.name}</strong>
                <span>{live ? say("onNow", { name: live.title, time: clock(live.end) }) : say("seatCount", { n: String(room.seats.length) })}</span>
                {live?.kind === "study" && (
                  <Button
                    variant="emerald"
                    onClick={() => act(recognition.classReading(room.camera.id).then((n) => setNote(say("readingDone", { n: String(n), all: String(room.seats.length) }))))}
                  >
                    {p.allReading}
                  </Button>
                )}
                {isAdmin && (
                  <>
                    <Button onClick={() => setEditing(room.camera)}>{p.changeSeats}</Button>
                    <Button variant="rose" onClick={() => window.confirm(p.removeConfirm) && act(recognition.removeRoom(room.camera.id))}>
                      {p.removeRoom}
                    </Button>
                  </>
                )}
              </div>
              {live && (
                <div className="class-now">
                  {live.seats.map((s) => {
                    const seat = room.seats.find((x) => x.id === s.id);
                    if (!seat) return null;
                    const state = live.kind === "wake" ? (s.sat ? "sat" : "notYet") : !s.known && s.state === "unclear" ? "learning" : s.state;
                    return (
                      <button type="button" key={s.id} className={`class-now__seat class-now__seat--${state}`} onClick={() => setZoom({ cameraId: room.camera.id, box: seat.box, title: seat.who.name })}>
                        <strong>{seat.who.name}</strong>
                        <span>{p.states[state]}</span>
                        {s.width !== null && <small>{say("faceWidth", { px: String(s.width) })}</small>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        {note && <p className="page-subtitle" role="status">{note}</p>}
        {isAdmin && (
          <div className="people-cameras">
            {cameras
              .filter((c) => !view.rooms.some((r) => r.camera.id === c.id))
              .map((c) => (
                <Button key={c.id} variant="sky" onClick={() => setEditing(c)}>
                  {say("addRoom", { name: c.name })}
                </Button>
              ))}
          </div>
        )}
      </Card>

      <Card>
        <h3 className="page-header__title">{p.waitingTitle}</h3>
        <p className="page-subtitle">{p.waitingHint}</p>
        <div className="people-score">
          {judged.map(([kind, [right, wrong]]) => (
            <span key={kind}>{say("score", { kind: p.kinds[kind], right: String(right), all: String(right + wrong), percent: String(Math.round((right / (right + wrong)) * 100)) })}</span>
          ))}
        </div>
        {view.waiting.length === 0 && <p className="page-subtitle">{p.nothingWaiting}</p>}
        <div className="people-list">
          {view.waiting.map((e) => (
            <div key={e.id} className="people-answer">
              <div className="people-answer__text">
                <strong>
                  {e.who.name} {e.who.group && `(${e.who.group})`}
                </strong>
                <span>{what(e)}</span>
                <span>
                  {day(e.from)}, {when(e)}
                </span>
                <span>{e.sure ? p.clear : p.doubt}</span>
              </div>
              <div className="people-answer__actions">
                {show(e)}
                <Button variant="emerald" solid onClick={() => act(recognition.classJudge(e.id, true))}>
                  {t.peopleRecognition.right}
                </Button>
                <Button variant="rose" onClick={() => act(recognition.classJudge(e.id, false))}>
                  {t.peopleRecognition.wrong}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <h3 className="page-header__title">{p.reportTitle}</h3>
        <p className="page-subtitle">{p.reportHint}</p>
        <Field label={p.whichChild}>
          <Select
            value={child}
            onChange={(e) => {
              setReport(null);
              setChild(e.target.value);
            }}
          >
            <option value="">{t.peopleRecognition.choose}</option>
            {view.people.map((x) => (
              <option key={x.key} value={x.key}>
                {x.name} {x.group && `(${x.group})`}
              </option>
            ))}
          </Select>
        </Field>
        {child && report && (
          <>
            <div className="people-score mt-18">
              {read.length > 0 && <span>{say("sumRead", { book: minutes(sum("book")), away: minutes(sum("away")), gone: minutes(sum("gone")), unclear: minutes(sum("unclear") + sum("up")) })}</span>}
              {calls.length > 0 && <span>{say("sumLate", { n: String(calls.length), average: minutes(calls.reduce((all, d) => all + (d.satAfter ?? 0), 0) / calls.length) })}</span>}
              {hour && <span>{say("mostHour", { hour: hour[0], n: String(hour[1]) })}</span>}
              {partner && <span>{say("mostWith", { name: partner[0], n: String(partner[1]) })}</span>}
            </div>
            <p className="page-subtitle">{p.talkHint}</p>
            {events.length === 0 && <p className="page-subtitle">{p.noEvents}</p>}
            {days.map((d) => (
              <div key={d}>
                <h4 className="people-book__part">{d}</h4>
                <div className="people-list">
                  {events
                    .filter((e) => day(e.from) === d)
                    .map((e) => (
                      <div key={e.id} className="people-answer">
                        <div className="people-answer__text">
                          <strong>{what(e)}</strong>
                          <span>{when(e)}</span>
                          <span>{e.answer ? say("confirmedBy", { name: e.answer.by }) : p.notChecked}</span>
                        </div>
                        <div className="people-answer__actions">{show(e)}</div>
                      </div>
                    ))}
                </div>
              </div>
            ))}
            {isAdmin && (
              <Button
                variant="rose"
                onClick={() => {
                  if (!window.confirm(p.forgetConfirm)) return;
                  act(recognition.classForget(child));
                  setChild("");
                }}
              >
                {p.forget}
              </Button>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
