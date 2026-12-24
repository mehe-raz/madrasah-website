// docs/PEOPLE_RECOGNITION.md: recognising people with the cameras, a trial.
// Works only in the Windows program; an admin sets it up, teachers check it.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ClassAttention } from "../components/ClassAttention";
import { RecognitionAnswers } from "../components/RecognitionAnswers";
import { RecognitionGroups } from "../components/RecognitionGroups";
import { RecognitionLive } from "../components/RecognitionLive";
import { RecognitionLog } from "../components/RecognitionLog";
import { RecognitionPeople } from "../components/RecognitionPeople";
import { Button, Card } from "../components/ui";
import { useLanguage } from "../context/AppSettingsContext";
import { useAuth } from "../context/AuthContext";
import { api } from "../lib/api";
import { canAccess } from "../lib/permissions";
import { canRecognise, recognition } from "../lib/peopleRecognition";
import type { RecognitionStatus, WatchedCamera } from "../lib/peopleRecognition";
import type { Camera } from "../types";

const STATUS_MS = 2000;
const CAMERAS_MAX = 4;

export function PeopleRecognition() {
  const { t } = useLanguage();
  const p = t.peopleRecognition;
  const { user } = useAuth();
  const isAdmin = !!user && canAccess(user.role, "cameras");
  const here = canRecognise();

  const [status, setStatus] = useState<RecognitionStatus | null>(null);
  const [error, setError] = useState("");
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [chosen, setChosen] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"people" | "classes">("people");

  const onError = useCallback(
    (err: unknown) => {
      const said = err instanceof Error ? err.message : "";
      const words: Record<string, string> = p.errors;
      // The program answers with codes, the server with sentences.
      setError(words[said] ?? (/^[A-Z_]*$/.test(said) ? p.errors.FAILED : said));
    },
    [p]
  );

  const load = useCallback(() => recognition.status().then(setStatus).catch(onError), [onError]);
  useEffect(() => {
    if (!here) return;
    void load();
    const timer = window.setInterval(() => void load(), STATUS_MS);
    return () => window.clearInterval(timer);
  }, [here, load]);

  useEffect(() => {
    if (!here || !isAdmin) return;
    api.cameras
      .list()
      .then((all) => setCameras(all.filter((c) => c.active && c.source === "imou")))
      .catch(onError);
  }, [here, isAdmin, onError]);

  const watching = status?.cameras.map((c) => c.id) ?? [];
  const ticked = chosen ?? watching;

  const usable = useMemo<WatchedCamera[]>(() => cameras.map((c) => ({ id: c.id, name: c.name, deviceId: c.imouDeviceId ?? "", channel: c.imouChannelId || "0" })), [cameras]);

  const watch = async (ids: number[]) => {
    setBusy(true);
    setError("");
    try {
      await recognition.watch(
        usable.filter((c) => ids.includes(c.id))
      );
      setChosen(null);
    } catch (err) {
      onError(err);
    }
    await load();
    setBusy(false);
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">{p.title}</h2>
          <p className="page-subtitle">{p.subtitle}</p>
        </div>
      </div>

      {!here && (
        <Card>
          <p>{p.onlyWindows}</p>
        </Card>
      )}
      {error && (
        <p role="alert" className="people-error">
          {error}
        </p>
      )}
      {status?.failed && <p className="people-error">{p.errors.ENGINE_FAILED}</p>}

      {here && !status && !error && <p className="page-subtitle">{t.common.loading}</p>}

      {here && status && (
        <div className="people-cameras class-tabs">
          {(["people", "classes"] as const).map((key) => (
            <Button
              key={key}
              variant={tab === key ? "sky" : "outline"}
              aria-pressed={tab === key}
              onClick={() => {
                setError("");
                setTab(key);
              }}
            >
              {t.classAttention.tabs[key]}
            </Button>
          ))}
        </div>
      )}
      {here && status && tab === "classes" && <ClassAttention cameras={usable} isAdmin={isAdmin} onError={onError} />}
      {here && status && tab === "people" && (
        <div className="people-page">
          {isAdmin && (
            <Card>
              <h3 className="page-header__title">{p.camerasTitle}</h3>
              <p className="page-subtitle">{p.camerasHint}</p>
              {cameras.length === 0 && <p className="page-subtitle">{p.noCameras}</p>}
              <div className="people-cameras">
                {cameras.map((c) => (
                  <label key={c.id}>
                    <input
                      type="checkbox"
                      checked={ticked.includes(c.id)}
                      disabled={!ticked.includes(c.id) && ticked.length >= CAMERAS_MAX}
                      onChange={(e) => setChosen(e.target.checked ? [...ticked, c.id] : ticked.filter((id) => id !== c.id))}
                    />
                    <span>{c.name}</span>
                  </label>
                ))}
              </div>
              <div className="people-cameras">
                <Button variant="emerald" solid disabled={busy || ticked.length === 0} onClick={() => void watch(ticked)}>
                  {busy ? p.starting : p.start}
                </Button>
                {watching.length > 0 && (
                  <Button variant="rose" disabled={busy} onClick={() => void watch([])}>
                    {p.stop}
                  </Button>
                )}
              </div>
            </Card>
          )}

          {status.cameras.length > 0 ? (
            <div className="camera-grid people-live">
              {status.cameras.map((c) => (
                <RecognitionLive key={c.id} camera={c} />
              ))}
            </div>
          ) : (
            !isAdmin && <p className="page-subtitle">{p.notRunning}</p>
          )}

          <RecognitionGroups status={status} isAdmin={isAdmin} onChange={load} onError={onError} />
          <RecognitionAnswers status={status} onError={onError} />
          <RecognitionLog status={status} isAdmin={isAdmin} onError={onError} />
          {isAdmin && <RecognitionPeople status={status} onError={onError} />}
        </div>
      )}
    </div>
  );
}
