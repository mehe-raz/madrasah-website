// What a watched camera sees, with a frame and a name around everybody.
import { useEffect, useRef, useState } from "react";
import { Enlarged } from "./Enlarged";
import { useLanguage } from "../context/AppSettingsContext";
import { recognition } from "../lib/peopleRecognition";
import type { Part, RecognitionPicture, RecognitionStatus } from "../lib/peopleRecognition";

const EVERY_MS = 700;
const GOOD_FACE = 60; // pixels
const ZOOM = 0.25; // that part of the picture

export function RecognitionLive({ camera }: { camera: RecognitionStatus["cameras"][number] }) {
  const { t, tr } = useLanguage();
  const p = t.peopleRecognition;
  const [seen, setSeen] = useState<RecognitionPicture | null>(null);
  const [zoom, setZoom] = useState<Part | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const on = camera.state === "ON";

  useEffect(() => {
    if (!on) return;
    let timer = 0;
    let over = false;
    const next = async () => {
      const latest = document.hidden ? null : await recognition.look(camera.id).catch(() => null);
      if (over) return;
      if (latest) setSeen(latest);
      timer = window.setTimeout(() => void next(), EVERY_MS);
    };
    void next();
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [on, camera.id]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!seen || !canvas) return;
    let over = false;
    const image = new Image();
    image.onload = () => {
      const pen = canvas.getContext("2d");
      if (over || !pen) return;
      canvas.width = image.width;
      canvas.height = image.height;
      pen.drawImage(image, 0, 0);
      const k = image.width / seen.width;
      pen.font = "600 16px sans-serif";
      for (const { box, who } of seen.people) {
        const color = !who ? "#64748b" : who.level === "sure" ? "#047857" : "#b45309"; // C.muted, C.emeraldD, C.amberD
        const label = !who ? p.stranger : who.level === "sure" ? who.name : tr("peopleRecognition.maybeName", { name: who.name });
        const [x, y] = [box.x * k, Math.max(box.y * k, 22)];
        pen.strokeStyle = pen.fillStyle = color;
        pen.lineWidth = 3;
        pen.strokeRect(x, y, box.w * k, box.h * k);
        pen.fillRect(x - 1, y - 22, pen.measureText(label).width + 12, 22);
        pen.fillStyle = "#ffffff";
        pen.fillText(label, x + 5, y - 5);
      }
    };
    image.src = seen.picture;
    return () => {
      over = true;
    };
  }, [seen, p, tr]);

  const largest = Math.max(0, ...(seen?.people.map((x) => x.faceWidth) ?? []));
  const enlarge = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const from = (v: number) => Math.min(1 - ZOOM, Math.max(0, v - ZOOM / 2));
    setZoom({ x: from((e.clientX - r.left) / r.width), y: from((e.clientY - r.top) / r.height), w: ZOOM, h: ZOOM });
  };

  return (
    <div className="camera-feed">
      {zoom && <Enlarged cameraId={camera.id} box={zoom} title={camera.name} onClose={() => setZoom(null)} />}
      <div className="camera-feed__header">
        <span className="camera-feed__name">{camera.name}</span>
        {on && camera.took !== null && <span className="camera-feed__location">{tr("peopleRecognition.took", { ms: String(camera.took) })}</span>}
      </div>
      <div className="camera-feed__stage">
        {on ? <canvas ref={canvasRef} className="camera-feed__video" onClick={enlarge} /> : <div className="camera-feed__overlay">{p.states[camera.state]}</div>}
      </div>
      {on && (
        <div className="camera-feed__controls">
          <p className="camera-feed__note">{t.classAttention.tapToEnlarge}</p>
          <p className="camera-feed__note">
            {largest === 0 ? p.faceNone : tr(largest >= GOOD_FACE ? "peopleRecognition.faceGood" : "peopleRecognition.faceSmall", { px: String(largest) })}
          </p>
          {camera.quality === "sd" && <p className="camera-feed__note">{p.onlySmall}</p>}
        </div>
      )}
    </div>
  );
}
