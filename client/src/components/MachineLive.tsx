// One machine while somebody is trying it: contact, the last punches, the file
// from its USB stick and a card reader plugged into this phone or computer.
import { useEffect, useRef, useState } from "react";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import { readAttlog } from "../lib/machineApp";
import type { AttendanceDevice, MachineRecent } from "../types";
import { Field, Input } from "./ui";

const ASK_MS = 3000;
const CLOCK_WRONG_MS = 2 * 60 * 1000;
const PART = 200; // most punches in one request

const clock = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dhaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function MachineLive({ device }: { device: AttendanceDevice }) {
  const { t, tr } = useLanguage();
  const c = t.attendanceDevices;
  const [recent, setRecent] = useState<MachineRecent | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState("");
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let stopped = false;
    const ask = () => {
      if (document.hidden) return;
      api.attendanceDevices.recent(device.id).then((r) => !stopped && setRecent(r), () => {});
    };
    ask();
    const timer = setInterval(ask, ASK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [device.id]);

  const failed = (err: unknown) => setMessage({ ok: false, text: err instanceof Error ? err.message : c.loadFailed });

  const readFile = async (chosen?: File) => {
    if (!chosen) return;
    setBusy(true);
    setMessage(null);
    try {
      const punches = readAttlog(await chosen.text());
      if (!punches.length) return setMessage({ ok: false, text: c.fileEmpty });
      if (!device.testMode && !window.confirm(tr("attendanceDevices.fileConfirm", { n: String(punches.length) }))) return;
      const sum = { saved: 0, unknown: 0, skipped: 0 };
      for (let i = 0; i < punches.length; i += PART) {
        const got = await api.attendanceDevices.addPunches(device.id, { punches: punches.slice(i, i + PART) });
        sum.saved += got.saved;
        sum.unknown += got.unknown;
        sum.skipped += got.skipped;
        setMessage({ ok: true, text: tr("attendanceDevices.fileDone", { saved: String(sum.saved), unknown: String(sum.unknown), skipped: String(sum.skipped) }) });
      }
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };

  // A USB reader types the card's number and Enter, like a keyboard.
  const readCard = async () => {
    const identifier = card.trim();
    setCard("");
    if (!identifier) return;
    try {
      const got = await api.attendanceDevices.addPunches(device.id, { type: "card", punches: [{ identifier }] });
      setMessage(got.saved ? { ok: true, text: `${c.cardDone}: ${identifier}` } : { ok: false, text: `${c.cardUnknown}: ${identifier}` });
    } catch (err) {
      failed(err);
    }
  };

  return (
    <div className="class-post__meta">
      <div className={`alert ${recent?.connection === "online" ? "alert--emerald" : "alert--amber"}`} role="status">
        {recent?.connection === "online" ? c.liveOnline : c.liveWaiting}
      </div>
      {recent?.punches.map((p) => (
        <div key={p.id}>
          {clock(p.receivedAt ?? p.punchAt)} · {c.liveNumber} <strong>{p.identifier}</strong>
          {p.name ? ` · ${p.name}` : device.testMode ? "" : ` · ${c.liveNobody}`}
          {p.receivedAt && Math.abs(Date.parse(p.receivedAt) - Date.parse(p.punchAt)) > CLOCK_WRONG_MS && ` · ${c.liveClock}: ${clock(p.punchAt)}`}
        </div>
      ))}
      {message && <div className={`alert ${message.ok ? "alert--emerald" : "alert--rose"}`}>{message.text}</div>}
      <div className="machine-live__more">
        <Field label={c.fileLabel}>
          <input ref={file} type="file" disabled={busy} onChange={(e) => void readFile(e.target.files?.[0])} />
        </Field>
        <Field label={c.cardLabel}>
          <Input
            value={card}
            autoComplete="off"
            placeholder={c.cardPlaceholder}
            onChange={(e) => setCard(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void readCard();
            }}
          />
        </Field>
      </div>
    </div>
  );
}
