// The pictures of one moment, played one after another.
import { useEffect, useState } from "react";
import { Button } from "./ui";
import { useLanguage } from "../context/AppSettingsContext";
import { recognition } from "../lib/peopleRecognition";

const FRAME_MS = 500;

export function ClassClip({ id, title, onClose, onError }: { id: string; title: string; onClose: () => void; onError: (err: unknown) => void }) {
  const { t, lang } = useLanguage();
  const p = t.classAttention;
  const [frames, setFrames] = useState<{ t: number; photo: string }[]>([]);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    recognition.classClip(id).then(setFrames).catch(onError);
  }, [id, onError]);
  useEffect(() => {
    if (!playing || frames.length < 2) return;
    const timer = window.setInterval(() => setAt((i) => (i + 1) % frames.length), FRAME_MS);
    return () => window.clearInterval(timer);
  }, [playing, frames.length]);

  const frame = frames[at];
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="modal-backdrop" onClick={onClose}>
      <div className="soft-panel-strong modal-content modal-content--wide class-clip" onClick={(e) => e.stopPropagation()}>
        <h3 className="page-header__title">{title}</h3>
        {frame && <img src={frame.photo} alt={title} />}
        {frames.length > 1 && (
          <input
            type="range"
            aria-label={title}
            min={0}
            max={frames.length - 1}
            value={at}
            onChange={(e) => {
              setPlaying(false);
              setAt(Number(e.target.value));
            }}
          />
        )}
        <div className="people-cameras">
          {frame && <span>{new Date(frame.t).toLocaleTimeString(lang === "bn" ? "bn-BD" : "en-GB")}</span>}
          {frames.length > 1 && <Button onClick={() => setPlaying(!playing)}>{playing ? p.pause : p.play}</Button>}
          <Button onClick={onClose}>{p.close}</Button>
        </div>
      </div>
    </div>
  );
}
