// The book of decisions: why the program decided so, what kind of mistakes it
// makes and where, and what other limits would have done.
import { useCallback, useEffect, useState } from "react";
import { Button, Card } from "./ui";
import { useLanguage } from "../context/AppSettingsContext";
import { useDecisionWords } from "../lib/decisionWords";
import { recognition } from "../lib/peopleRecognition";
import type { Decision, DecisionBook, RecognitionStatus } from "../lib/peopleRecognition";

const SHORT = 10;

export function RecognitionLog({ status, isAdmin, onError }: { status: RecognitionStatus; isAdmin: boolean; onError: (err: unknown) => void }) {
  const { t, tr, lang } = useLanguage();
  const p = t.peopleRecognition.book;
  const words = useDecisionWords();
  const [book, setBook] = useState<DecisionBook | null>(null);
  const [onlyWrong, setOnlyWrong] = useState(false);
  const [all, setAll] = useState(false);
  const say = (key: string, values: Record<string, string>) => tr(`peopleRecognition.book.${key}`, values);

  const load = useCallback(() => void recognition.log().then(setBook).catch(onError), [onError]);
  useEffect(load, [load, status.decisions, status.people]);

  if (!book) return null;
  const { limits } = book;
  const nobody = t.peopleRecognition.nobodyOfThem;

  const headline = (e: Decision) => {
    if (e.kind === "name") return e.right ? say("nameRight", { name: e.who ?? "–" }) : say("nameWrong", { name: e.who ?? "–", real: e.real ?? nobody });
    if (e.kind === "missed") return say("missed", { name: e.who ?? "–" });
    if (e.kind === "split") return say("split", { a: String(e.numbers?.[0]), b: String(e.numbers?.[1]) });
    return e.right ? say("numberRight", { n: String(e.number), name: e.who ?? "–", count: String(e.pictures) }) : say("numberWrong", { n: String(e.number), name: e.who ?? "–", count: String(e.left) });
  };
  const reasons = (e: Decision) => {
    if (e.kind === "name") return words.name(e);
    if (e.kind === "number") return [];
    const fit = e.kind === "split" ? e.fit : e.face;
    return [
      fit === null || fit === undefined ? p.noFit : say(e.kind === "split" ? "splitFit" : "missedFit", { percent: words.percent(fit) }),
      ...(e.second ? [tr("peopleRecognition.why.second", { name: e.second.name, percent: words.percent(e.second.face) })] : []),
      ...words.seen(e),
    ];
  };

  const shown = book.entries.filter((e) => !onlyWrong || !e.right);
  const change = (strict: number) => void recognition.setStrict(strict).then(load).catch(onError);

  return (
    <Card>
      <h3 className="page-header__title">{p.title}</h3>
      <p className="page-subtitle">{p.hint}</p>
      {book.total === 0 ? (
        <p className="page-subtitle">{p.empty}</p>
      ) : (
        <>
          {book.causes.length > 0 && (
            <>
              <h4 className="people-book__part">{p.causesTitle}</h4>
              <ul className="people-causes">
                {book.causes.map(({ cause, count }) => (
                  <li key={cause}>
                    <strong>
                      {p.causes[cause]}: {say("times", { n: String(count) })}
                    </strong>
                    <span>{p.advice[cause]}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="people-score">
            {book.cameras.map((c) => (
              <span key={c.id}>{say("camera", { name: c.name, right: String(c.right), wrong: String(c.wrong) })}</span>
            ))}
          </div>

          <h4 className="people-book__part">{p.lastTitle}</h4>
          <label className="people-permission">
            <input type="checkbox" checked={onlyWrong} onChange={(e) => setOnlyWrong(e.target.checked)} />
            <span>{p.onlyWrong}</span>
          </label>
          <div className="people-list">
            {(all ? shown : shown.slice(0, SHORT)).map((e, i) => (
              <div key={`${e.at} ${i}`} className={`people-decision ${e.right ? "" : "people-decision--wrong"}`}>
                <strong>{headline(e)}</strong>
                {reasons(e).length > 0 && (
                  <span>
                    {p.because} {reasons(e).join(" ")}
                  </span>
                )}
                {e.cause && (
                  <span>
                    {p.likelyCause} {p.causes[e.cause]}
                  </span>
                )}
                <small>
                  {e.camera.name}, {new Date(e.at).toLocaleString(lang === "bn" ? "bn-BD" : "en-GB", { dateStyle: "short", timeStyle: "short" })}
                </small>
              </div>
            ))}
          </div>
          {!all && shown.length > SHORT && <Button onClick={() => setAll(true)}>{p.showAll}</Button>}

          {limits.answers > 0 && (
            <>
              <h4 className="people-book__part">{p.limitsTitle}</h4>
              <p className="page-subtitle">{p.limitsHint}</p>
              <div className="people-limits">
                {limits.steps.map((s) => (
                  <div key={s.strict} className={`people-decision ${s.strict === limits.now ? "people-decision--now" : ""}`}>
                    <strong>
                      {p.steps[String(s.strict) as keyof typeof p.steps]} {s.strict === limits.now && `(${p.now})`}
                    </strong>
                    <span>{say("stepRight", { n: String(s.right) })}</span>
                    <span>{say("stepWrong", { n: String(s.wrong), sure: String(s.sureWrong) })}</span>
                    <span>{say("stepUnnamed", { n: String(s.unnamed) })}</span>
                    {isAdmin && s.strict !== limits.now && (
                      <Button variant="sky" disabled={!limits.enough} onClick={() => change(s.strict)}>
                        {p.use}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
              {!limits.enough && <p className="page-subtitle">{say("fewAnswers", { n: String(limits.answers) })}</p>}
            </>
          )}
        </>
      )}
    </Card>
  );
}
