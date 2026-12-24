// The institution's own computer or phone as the camera server, on the cameras
// page (docs/CAMERA_GUIDE.md): what serves now, and how to make this one serve.
import { useEffect, useState, useSyncExternalStore } from "react";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import { isHostOn, onHostState, readHostState, renewHost, setHostOn } from "../lib/cameraHost";
import { androidApp, desktopCamera, openAndroidServer } from "../lib/localCamera";
import { Button, Card } from "./ui";

const ASK_MS = 15_000;
const ASK_TIMES = 12; // a page left open all day must not keep the database awake

/** cameras: serial numbers of the Imou cameras in use. */
export function OwnCameraServer({ cameras }: { cameras: string[] }) {
  const { t, tr, lang } = useLanguage();
  const c = t.cameras;
  const [servers, setServers] = useState<{ name: string; cameras: string[] }[] | null>(null);
  const [on, setOn] = useState(isHostOn);
  const [error, setError] = useState("");
  const mine = useSyncExternalStore(onHostState, readHostState);
  const inProgram = !!desktopCamera();
  const list = cameras.join();
  const oldApp = new URLSearchParams(window.location.search).has("oldserver");

  useEffect(() => {
    let left = false;
    let asked = 0;
    const ask = () => {
      if (document.hidden || asked++ >= ASK_TIMES) return;
      api.cameras.ownServers().then((r) => !left && setServers(r.servers), () => {});
    };
    ask();
    const timer = window.setInterval(ask, ASK_MS);
    return () => {
      left = true;
      window.clearInterval(timer);
    };
  }, [mine?.cameras]);

  useEffect(() => {
    if (inProgram && on) renewHost(list.split(",")).catch(() => {}); // tried again at the next visit
  }, [inProgram, on, list]);

  const openPhone = async () => {
    setError("");
    try {
      const pass = await api.cameras.ownToken();
      openAndroidServer(pass.token, pass.cameras);
    } catch (err) {
      setError(err instanceof Error ? err.message : c.loadFailed);
    }
  };

  const names = [...new Set((servers ?? []).map((s) => (s.name === "phone" ? c.ownPhone : c.ownComputer)))].join(", ");
  const mineText = !mine || mine.cameras === null ? c.ownLooking : mine.problem ? c.ownOffline : mine.cameras ? tr("cameras.ownHere", { n: mine.cameras.toLocaleString(lang === "bn" ? "bn-BD" : "en-GB") }) : c.ownNoCode;

  return (
    <Card className="class-post-form mt-18">
      <h3 className="page-header__title">{c.ownTitle}</h3>
      <p className="page-subtitle">{c.ownIntro}</p>
      {servers && <div className={`alert ${names ? "alert--emerald" : "alert--amber"}`}>{names ? `${c.ownNow} ${names}` : c.ownNone}</div>}
      {error && <div className="alert alert--rose">{error}</div>}
      {inProgram && (
        <>
          <label className="events-filter-toggle">
            <input
              type="checkbox"
              checked={on}
              onChange={(e) => {
                setOn(e.target.checked);
                setHostOn(e.target.checked);
              }}
            />
            <span>{c.ownSwitch}</span>
          </label>
          {on && (
            <p className="page-subtitle" role="status">
              {mineText}
            </p>
          )}
        </>
      )}
      {androidApp() && (
        <Button variant="emerald" solid onClick={openPhone}>
          {c.ownPhoneButton}
        </Button>
      )}
      {oldApp && <div className="alert alert--amber">{c.ownOldApp}</div>}
      {!inProgram && !androidApp() && <p className="page-subtitle">{c.ownHow}</p>}
    </Card>
  );
}
