// Everything needed to try a fingerprint machine, also in the shop with only a
// phone (docs/MACHINE_SHOP_TEST.md): the app's own screen, machines on this
// internet that called us, and the server address for the machine's menu.
import { useEffect, useState } from "react";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import { androidApp } from "../lib/localCamera";
import { isOlderApp, openMachineScreen } from "../lib/machineApp";
import type { NearbyMachines } from "../types";
import { Button, Card } from "./ui";

const ASK_MS = 5000;

export function MachineTry({ registered, onAdd }: { registered: string[]; onAdd: (serial: string) => void }) {
  const { t } = useLanguage();
  const c = t.attendanceDevices;
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<NearbyMachines | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let stopped = false;
    const ask = () => {
      if (document.hidden) return;
      api.attendanceDevices.nearby().then((n) => !stopped && setFound(n), () => {});
    };
    ask();
    const timer = setInterval(ask, ASK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [open]);

  const openApp = async () => {
    setError("");
    try {
      openMachineScreen((await api.attendanceDevices.appPass()).token);
    } catch (err) {
      setError(err instanceof Error ? err.message : c.loadFailed);
    }
  };

  const why = { UNKNOWN: c.tryUnknown, OFF: c.tryOff, KEY: c.tryKey };

  return (
    <Card className="class-post-form">
      <h3 className="page-header__title">{c.tryTitle}</h3>
      <p className="page-subtitle">{c.tryIntro}</p>
      {error && <div className="alert alert--rose">{error}</div>}
      <div className="class-post__actions">
        {androidApp() && (
          <Button variant="emerald" solid onClick={openApp}>
            {c.tryApp}
          </Button>
        )}
        <Button variant="outline" onClick={() => setOpen(!open)}>
          {open ? c.tryClose : c.tryOpen}
        </Button>
      </div>
      {isOlderApp() ? <div className="alert alert--amber">{c.tryOldApp}</div> : !androidApp() && <p className="page-subtitle">{c.tryNoApp}</p>}
      {open && (
        <>
          <p className="page-subtitle">{c.tryNet}</p>
          <div className="ds-readonly ds-readonly--mono">
            {c.connectServerLabel}: {found?.serverHost || window.location.hostname}
            <br />
            {c.connectPortLabel}: 443 · HTTPS: {c.on} · Domain Name: {c.on}
          </div>
          {!found?.machines.length && (
            <p className="page-subtitle" role="status">
              {c.tryWaiting}
            </p>
          )}
          {found?.machines.map((m) => (
            <div key={m.serial} className="alert alert--amber">
              <strong>{m.serial}</strong>: {why[m.why]}{" "}
              {!registered.includes(m.serial) && (
                <Button variant="emerald" solid onClick={() => onAdd(m.serial)}>
                  {c.tryAdd}
                </Button>
              )}
            </div>
          ))}
        </>
      )}
    </Card>
  );
}
