// A small part of a camera's picture, large: from the camera's full size, not from the preview.
import { useEffect, useState } from "react";
import { Button } from "./ui";
import { useLanguage } from "../context/AppSettingsContext";
import { recognition } from "../lib/peopleRecognition";
import type { Part } from "../lib/peopleRecognition";

const EVERY_MS = 700;

export function Enlarged({ cameraId, box, title, onClose }: { cameraId: number; box: Part; title: string; onClose: () => void }) {
  const { t } = useLanguage();
  const [photo, setPhoto] = useState<string | null>(null);

  useEffect(() => {
    let timer = 0;
    let over = false;
    const next = async () => {
      const now = await recognition.zoom(cameraId, box).catch(() => null);
      if (over) return;
      if (now) setPhoto(now);
      timer = window.setTimeout(() => void next(), EVERY_MS);
    };
    void next();
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [cameraId, box]);

  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="modal-backdrop" onClick={onClose}>
      <div className="soft-panel-strong modal-content modal-content--wide class-clip" onClick={(e) => e.stopPropagation()}>
        <h3 className="page-header__title">{title}</h3>
        {photo ? <img src={photo} alt={title} /> : <p className="page-subtitle">{t.common.loading}</p>}
        <p className="page-subtitle">{t.classAttention.enlargedHint}</p>
        <Button onClick={onClose}>{t.classAttention.close}</Button>
      </div>
    </div>
  );
}
