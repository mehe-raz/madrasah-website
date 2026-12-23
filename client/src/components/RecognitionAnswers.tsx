// The program's answers, for a teacher to say right or wrong. It learns from these only.
import { useCallback, useEffect, useState } from "react";
import { Button, Card, Select } from "./ui";
import { useLanguage } from "../context/AppSettingsContext";
import { recognition } from "../lib/peopleRecognition";
import type { RecognitionStatus, WaitingAnswer } from "../lib/peopleRecognition";

const percent = (v: number | null) => (v === null ? "–" : String(Math.round(Math.max(v, 0) * 100)));

export function RecognitionAnswers({ status, onError }: { status: RecognitionStatus; onError: (err: unknown) => void }) {
  const { t, tr, lang } = useLanguage();
  const p = t.peopleRecognition;
  const [answers, setAnswers] = useState<WaitingAnswer[]>([]);
  const [names, setNames] = useState<{ id: string; name: string; group: string }[]>([]);
  const [wrong, setWrong] = useState<string | null>(null);
  const [really, setReally] = useState("");

  const load = useCallback(() => {
    Promise.all([recognition.waiting(), recognition.names()])
      .then(([waiting, all]) => {
        setAnswers(waiting);
        setNames(all);
      })
      .catch(onError);
  }, [onError]);
  useEffect(load, [load, status.waiting, status.people]);

  const say = async (id: string, personId: string | null) => {
    try {
      await recognition.answer(id, personId);
      setWrong(null);
      setReally("");
      load();
    } catch (err) {
      onError(err);
    }
  };

  const { sure, maybe } = status.score;
  const line = (label: string, [right, bad]: [number, number]) =>
    right + bad > 0 && <span>{tr("peopleRecognition.scoreLine", { label, right: String(right), all: String(right + bad), percent: String(Math.round((right / (right + bad)) * 100)) })}</span>;

  return (
    <Card>
      <h3 className="page-header__title">{p.answersTitle}</h3>
      <p className="page-subtitle">{p.answersHint}</p>
      <div className="people-score">
        {line(p.levelSure, sure)}
        {line(p.levelMaybe, maybe)}
        {status.missed > 0 && <span>{tr("peopleRecognition.missed", { n: String(status.missed) })}</span>}
      </div>
      {answers.length === 0 && <p className="page-subtitle">{p.noAnswers}</p>}
      <div className="people-answers">
        {answers.map((a) => (
          <div key={a.id} className="people-answer">
            <img src={a.crop} alt="" className="people-answer__face" />
            <div className="people-answer__text">
              <strong>{a.name}</strong>
              <span>{a.level === "sure" ? p.levelSure : p.levelMaybe}</span>
              <span>{tr(a.by === "face" ? "peopleRecognition.byFace" : "peopleRecognition.byBody", { percent: percent(a.by === "face" ? a.face : a.clothes) })}</span>
              {a.heightOff !== null && <span>{tr("peopleRecognition.heightOff", { cm: String(a.heightOff) })}</span>}
              <span>
                {a.camera.name}, {new Date(a.at).toLocaleString(lang === "bn" ? "bn-BD" : "en-GB", { dateStyle: "short", timeStyle: "short" })}
              </span>
            </div>
            {wrong === a.id ? (
              <div className="people-answer__actions">
                <Select aria-label={p.whoReally} value={really} onChange={(e) => setReally(e.target.value)}>
                  <option value="">{p.nobodyOfThem}</option>
                  {names
                    .filter((n) => n.id !== a.personId)
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} {n.group && `(${n.group})`}
                      </option>
                    ))}
                </Select>
                <Button variant="emerald" solid onClick={() => void say(a.id, really || null)}>
                  {t.common.save}
                </Button>
                <Button onClick={() => setWrong(null)}>{p.back}</Button>
              </div>
            ) : (
              <div className="people-answer__actions">
                <Button variant="emerald" solid onClick={() => void say(a.id, a.personId)}>
                  {p.right}
                </Button>
                <Button
                  variant="rose"
                  onClick={() => {
                    setWrong(a.id);
                    setReally("");
                  }}
                >
                  {p.wrong}
                </Button>
              </div>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}
