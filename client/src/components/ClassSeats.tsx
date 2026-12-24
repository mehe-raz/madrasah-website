// Who sits where in front of a camera (docs/CLASS_ATTENTION.md): an admin draws a
// frame around each place and says whose it is.
import { useEffect, useRef, useState } from "react";
import { Button, Card, Field, Input, Select } from "./ui";
import { useLanguage } from "../context/AppSettingsContext";
import { recognition } from "../lib/peopleRecognition";
import { usePersonChoices } from "../lib/usePersonChoices";
import type { ClassRoom, Part, WatchedCamera, WatchState } from "../lib/peopleRecognition";

const EVERY_MS = 1500;
const SEATS_MAX = 12;
type Seat = Omit<ClassRoom["seats"][number], "id"> & { id?: string };

export function ClassSeats({ camera, room, onDone, onError }: { camera: WatchedCamera; room?: ClassRoom; onDone: () => void; onError: (err: unknown) => void }) {
  const { t, tr } = useLanguage();
  const p = t.classAttention;
  const [picture, setPicture] = useState<string | null>(null);
  const [state, setState] = useState<WatchState>("CONNECTING");
  const [seats, setSeats] = useState<Seat[]>(room?.seats ?? []);
  const [drawn, setDrawn] = useState<Part | null>(null);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState("");
  const [minSeconds, setMinSeconds] = useState(room?.minSeconds ?? 20);
  const [lateMinutes, setLateMinutes] = useState(room?.lateMinutes ?? 2);
  const [turned, setTurned] = useState(room?.turned ?? 0.35);
  const [permission, setPermission] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const from = useRef<[number, number] | null>(null);
  const choices = usePersonChoices("student", search, onError).filter((c) => !seats.some((s) => s.who.refId === c.refId));

  useEffect(() => {
    let timer = 0;
    let over = false;
    const next = async () => {
      try {
        const now = await recognition.classCamera(camera);
        if (over) return;
        setState(now.state);
        if (now.picture) setPicture(now.picture);
      } catch (err) {
        if (!over) onError(err);
      }
      if (!over) timer = window.setTimeout(() => void next(), EVERY_MS);
    };
    void next();
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [camera, onError]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!picture || !canvas) return;
    let over = false;
    const image = new Image();
    image.onload = () => {
      const pen = canvas.getContext("2d");
      if (over || !pen) return;
      canvas.width = image.width;
      canvas.height = image.height;
      pen.drawImage(image, 0, 0);
      pen.lineWidth = 3;
      pen.font = "600 16px sans-serif";
      for (const { box, label, color } of [...seats.map((s) => ({ box: s.box, label: s.who.name, color: "#047857" })), ...(drawn ? [{ box: drawn, label: "?", color: "#b45309" }] : [])]) {
        const [x, y] = [box.x * image.width, box.y * image.height];
        pen.strokeStyle = pen.fillStyle = color; // C.emeraldD, C.amberD
        pen.strokeRect(x, y, box.w * image.width, box.h * image.height);
        pen.fillRect(x, y, pen.measureText(label).width + 12, 22);
        pen.fillStyle = "#ffffff";
        pen.fillText(label, x + 6, y + 17);
      }
    };
    image.src = picture;
    return () => {
      over = true;
    };
  }, [picture, seats, drawn]);

  const at = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    const part = (v: number) => Math.min(1, Math.max(0, v));
    return [part((e.clientX - r.left) / r.width), part((e.clientY - r.top) / r.height)];
  };
  const draw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!from.current) return;
    const [[x1, y1], [x2, y2]] = [from.current, at(e)];
    setDrawn({ x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) });
  };
  const large = !!drawn && drawn.w >= 0.02 && drawn.h >= 0.02;

  const add = () => {
    const who = choices.find((c) => String(c.refId) === chosen);
    if (!who || !drawn) return;
    setSeats([...seats, { box: drawn, who: { kind: "student", ...who } }]);
    setDrawn(null);
    setChosen("");
  };
  const save = () => void recognition.saveRoom({ camera, seats, minSeconds, lateMinutes, turned, permission }).then(onDone).catch(onError);

  return (
    <Card>
      <h3 className="page-header__title">{tr("classAttention.seatsOf", { name: camera.name })}</h3>
      <p className="page-subtitle">{p.seatsHint}</p>
      <div className="class-seats">
        {picture ? (
          <canvas
            ref={canvasRef}
            onPointerDown={(e) => {
              if (seats.length >= SEATS_MAX) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              from.current = at(e);
            }}
            onPointerMove={draw}
            onPointerUp={(e) => {
              draw(e);
              from.current = null;
            }}
          />
        ) : (
          <p className="page-subtitle">{t.peopleRecognition.states[state === "ON" ? "CONNECTING" : state]}</p>
        )}
      </div>
      {large && (
        <div className="form-grid">
          <Field label={t.common.search}>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} />
          </Field>
          <Field label={p.whoSits}>
            <Select value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <option value="">{t.peopleRecognition.choose}</option>
              {choices.map((c) => (
                <option key={c.refId} value={c.refId}>
                  {c.name} {c.group && `(${c.group})`}
                </option>
              ))}
            </Select>
          </Field>
          <div className="people-cameras">
            <Button variant="emerald" solid disabled={!chosen} onClick={add}>
              {p.addSeat}
            </Button>
            <Button onClick={() => setDrawn(null)}>{t.peopleRecognition.back}</Button>
          </div>
        </div>
      )}
      <div className="people-cameras">
        {seats.map((s) => (
          <Button key={s.who.refId} onClick={() => setSeats(seats.filter((x) => x !== s))}>
            {s.who.name} ✕
          </Button>
        ))}
      </div>
      <div className="form-grid mt-18">
        <Field label={p.minSeconds}>
          <Input type="number" min={10} max={120} value={minSeconds} onChange={(e) => setMinSeconds(Number(e.target.value))} />
        </Field>
        <Field label={p.lateMinutes}>
          <Input type="number" min={1} max={60} value={lateMinutes} onChange={(e) => setLateMinutes(Number(e.target.value))} />
        </Field>
        <Field label={p.turned}>
          <Select value={turned} onChange={(e) => setTurned(Number(e.target.value))}>
            <option value={0.25}>{p.turnedLittle}</option>
            <option value={0.35}>{p.turnedMiddle}</option>
            <option value={0.5}>{p.turnedMuch}</option>
          </Select>
        </Field>
      </div>
      <label className="people-permission">
        <input type="checkbox" checked={permission} onChange={(e) => setPermission(e.target.checked)} />
        <span>{p.permission}</span>
      </label>
      <div className="people-cameras">
        <Button variant="emerald" solid disabled={!permission || seats.length === 0} onClick={save}>
          {t.common.save}
        </Button>
        <Button onClick={onDone}>{t.peopleRecognition.back}</Button>
      </div>
    </Card>
  );
}
