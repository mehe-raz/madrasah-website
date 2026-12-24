import { useLanguage } from "../context/AppSettingsContext";
import type { Measured, UnnamedPerson } from "./peopleRecognition";

const percent = (v: number | null | undefined) => (v === null || v === undefined ? "–" : String(Math.round(Math.max(v, 0) * 100)));

/** The program's measurements as plain sentences: why this name, why this number. */
export function useDecisionWords() {
  const { t, tr } = useLanguage();
  const w = t.peopleRecognition.why;
  const say = (key: string, values: Record<string, string>) => tr(`peopleRecognition.why.${key}`, values);

  /** Why this name. */
  const name = (m: Measured): string[] => {
    const said = [m.by === "body" ? say("body", { percent: percent(m.clothes) }) : say("face", { percent: percent(m.face) })];
    if (m.second) said.push(say("second", { name: m.second.name, percent: percent(m.second.face) }));
    if (m.by === "face" && m.clothes !== null) said.push((m.clothes ?? 0) >= 0.7 ? w.clothesSame : w.clothesOther);
    if (m.heightOff !== null) said.push(say("height", { cm: String(m.heightOff) }));
    return [...said, ...seen(m)];
  };

  const seen = (m: { width?: number | null; looks?: number | null }) => [
    ...(m.width ? [say("width", { px: String(m.width) })] : []),
    ...(m.looks ? [say("looks", { n: String(m.looks) })] : []),
  ];

  /** Why a number of their own. */
  const group = ({ why, back }: UnnamedPerson): string[] => {
    if (!why) return [];
    const said =
      why.number === null || why.fit === null
        ? w.firstOne
        : why.fit >= 0.5
          ? say("twoFit", { n: String(why.number), percent: percent(why.fit), other: percent(why.second) })
          : say("nobodyFits", { n: String(why.number), percent: percent(why.fit) });
    return [said, ...seen(why), ...(back.times ? [say("cameBack", { times: String(back.times), percent: percent(back.fit) })] : [])];
  };

  return { name, group, seen, percent };
}
