// The institution's own alarm sounds: record a voice or choose a file, listen, keep.

import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { MAX_SECONDS, cutSound, readSound, toBase64 } from "../lib/alarmSounds";
import { useLanguage } from "../context/AppSettingsContext";
import { Button, Card, Field, Input } from "./ui";
import type { AlarmSound } from "../types";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

interface Props {
  sounds: AlarmSound[];
  /** A ready call: its name, and what to read aloud. */
  suggested?: { name: string; say: string } | null;
  onListen: (key: string) => void;
  /** After a change; the new sound's key when one was added. */
  onChange: (added?: string) => Promise<void>;
}

export function AlarmSounds({ sounds, suggested, onListen, onChange }: Props) {
  const { t, tr } = useLanguage();
  const c = t.cameras;
  const [name, setName] = useState(suggested?.name ?? "");
  const [ready, setReady] = useState<{ sound: AudioBuffer; from: number; bytes: Uint8Array; url: string } | null>(null);
  const [left, setLeft] = useState<number | null>(null); // seconds, while recording
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const recorder = useRef<MediaRecorder | null>(null);

  const recording = left !== null;
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setLeft((s) => (s === null ? null : Math.max(0, s - 1))), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);
  useEffect(() => {
    if (left === 0) recorder.current?.stop();
  }, [left]);
  useEffect(() => () => recorder.current?.stream.getTracks().forEach((track) => track.stop()), []);
  useEffect(() => () => void (ready && URL.revokeObjectURL(ready.url)), [ready]);

  /** Which 20 seconds of it are kept. */
  const choose = (sound: AudioBuffer, from: number) => {
    const bytes = cutSound(sound, from);
    setReady({ sound, from, bytes, url: URL.createObjectURL(new Blob([bytes as BlobPart], { type: "audio/wav" })) });
  };

  const take = async (file: Blob) => {
    setError("");
    try {
      choose(await readSound(file), 0);
    } catch {
      setError(c.soundUnreadable);
    }
  };

  const record = async () => {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const made = new MediaRecorder(stream);
      const parts: Blob[] = [];
      made.ondataavailable = (e) => parts.push(e.data);
      made.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setLeft(null);
        void take(new Blob(parts, { type: made.mimeType }));
      };
      recorder.current = made;
      made.start();
      setReady(null);
      setLeft(MAX_SECONDS);
    } catch {
      setError(c.soundNoMicrophone);
    }
  };

  const act = async (work: () => Promise<string | undefined>) => {
    setBusy(true);
    setError("");
    try {
      await onChange(await work());
    } catch (err) {
      setError(err instanceof Error ? err.message : c.alarmSaveFailed);
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    act(async () => {
      if (!ready) return undefined;
      const added = await api.cameras.addAlarmSound({ name, data: toBase64(ready.bytes) });
      setName("");
      setReady(null);
      return `s${added.id}`;
    });

  const remove = (sound: AlarmSound) => {
    if (!window.confirm(tr("cameras.soundDeleteConfirm", { name: sound.name }))) return;
    void act(async () => {
      await api.cameras.deleteAlarmSound(sound.id);
      return undefined;
    });
  };

  return (
    <Card>
      <h3 className="page-header__title">{c.soundTitle}</h3>
      <p className="page-subtitle">{tr("cameras.soundHint", { n: String(MAX_SECONDS) })}</p>
      {suggested && (
        <div className="alert alert--amber">
          {c.callRead} <strong>{suggested.say}</strong>
        </div>
      )}
      <div className="form-grid">
        <Field label={c.soundName}>
          <Input value={name} maxLength={40} placeholder={c.soundNamePlaceholder} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={c.soundFile}>
          <Input
            type="file"
            accept="audio/*"
            disabled={recording}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void take(file);
            }}
          />
        </Field>
      </div>
      {ready && ready.sound.duration > MAX_SECONDS && (
        <label className="ds-label camera-alarm__cut mt-18">
          {tr("cameras.soundCut", { from: clock(ready.from), to: clock(ready.from + MAX_SECONDS), all: clock(ready.sound.duration) })}
          <input
            type="range"
            min={0}
            max={Math.floor(ready.sound.duration - MAX_SECONDS)}
            value={ready.from}
            onChange={(e) => choose(ready.sound, Number(e.target.value))}
          />
        </label>
      )}
      {ready && <audio className="mt-18" controls src={ready.url} />}
      <div className="camera-alarm__days mt-18">
        {recording ? (
          <Button variant="rose" solid onClick={() => recorder.current?.stop()}>
            {tr("cameras.soundRecordStop", { n: String(left) })}
          </Button>
        ) : (
          <Button variant="amber" disabled={busy} onClick={record}>
            {c.soundRecord}
          </Button>
        )}
        <Button variant="sky" solid disabled={busy || recording || !ready || !name.trim()} onClick={save}>
          {c.soundSave}
        </Button>
      </div>
      {error && <div className="alert alert--rose" role="alert">{error}</div>}
      {sounds.map((sound) => (
        <div key={sound.id} className="class-post__head mt-18">
          <span>
            {sound.name} ({sound.seconds}s)
          </span>
          <span className="camera-alarm__days">
            <Button onClick={() => onListen(`s${sound.id}`)}>{c.soundListen}</Button>
            <Button variant="rose" disabled={busy} onClick={() => remove(sound)}>
              {c.alarmDelete}
            </Button>
          </span>
        </div>
      ))}
    </Card>
  );
}
