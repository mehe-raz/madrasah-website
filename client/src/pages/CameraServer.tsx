// The phone as camera server (docs/CAMERA_GUIDE.md). The Android app shows this
// page on its server screen, without a login: the app hands over the pass that
// the cameras page made. In a browser it does nothing.
import { useEffect, useState } from "react";
import { useLanguage } from "../context/AppSettingsContext";
import { serveCameras } from "../lib/cameraHost";
import type { HostState } from "../lib/cameraHost";
import { phoneCamera } from "../lib/phoneCamera";

export function CameraServer() {
  const { t, tr, lang } = useLanguage();
  const number = (n: number) => n.toLocaleString(lang === "bn" ? "bn-BD" : "en-GB");
  const c = t.cameras;
  const [phone] = useState(phoneCamera);
  const [state, setState] = useState<HostState | null>(null);

  useEffect(() => {
    if (!phone) return;
    return serveCameras(phone.camera, phone.pass, "phone", setState).stop;
  }, [phone]);

  if (!phone) return <p className="camera-server">{c.serverApp}</p>;
  const ok = !state?.problem && !!state?.cameras;
  const text =
    state?.problem === "EXPIRED"
      ? c.serverExpired
      : !state || state.cameras === null
        ? c.ownLooking
        : state.problem
          ? c.ownOffline
          : state.cameras
            ? tr("cameras.serverHere", { n: number(state.cameras) })
            : c.serverNoCode;
  return (
    <main className="camera-server">
      <h1 className="page-title">{c.serverTitle}</h1>
      <div role="status" className={`alert ${ok ? "alert--emerald" : "alert--amber"}`}>
        {text}
      </div>
      {ok && <p>{tr("cameras.serverViewers", { n: number(state.viewers) })}</p>}
      <p className="page-subtitle">{c.serverKeep}</p>
    </main>
  );
}
