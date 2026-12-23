// How much of Imou's free monthly limit is used, kept small under the cameras
// (server/src/lib/imouUsage.js counts it).

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useLanguage } from "../context/AppSettingsContext";
import type { ImouUsage } from "../types";

function Meter({ label, used, free, text }: { label: string; used: number; free: number; text: string }) {
  const level = used >= free ? "over" : used >= free * 0.8 ? "near" : "ok";
  return (
    <span className="imou-usage__item">
      {label}
      <progress className={`imou-usage__bar imou-usage__bar--${level}`} aria-label={label} max={free} value={Math.min(used, free)} />
      <span>{text}</span>
    </span>
  );
}

/** changes: a number that grows whenever some of the limit may have been used. */
export function ImouUsageBar({ changes }: { changes: number }) {
  const { t, tr, lang } = useLanguage();
  const c = t.cameras;
  const [usage, setUsage] = useState<ImouUsage | null>(null);

  useEffect(() => {
    let left = false;
    api.cameras
      .imouUsage()
      .then((next) => !left && setUsage(next))
      .catch(() => {}); // only information: the cameras work without it
    return () => {
      left = true;
    };
  }, [changes]);

  if (!usage) return null;
  const locale = lang === "bn" ? "bn-BD" : "en-GB";
  const number = (n: number, digits = 0) => n.toLocaleString(locale, { maximumFractionDigits: digits });
  const reset = new Date(`${usage.resetsOn}T00:00:00`).toLocaleDateString(locale, { day: "numeric", month: "long" });
  const over = usage.usedBytes >= usage.freeBytes || usage.usedRequests >= usage.freeRequests;

  return (
    <div className="imou-usage" title={c.usageNote}>
      <strong>{c.usageTitle}</strong>
      <Meter
        label={c.usageVideo}
        used={usage.usedBytes}
        free={usage.freeBytes}
        text={`${number(usage.usedBytes / 1e9, 2)} / ${number(usage.freeBytes / 1e9)} GB`}
      />
      <Meter
        label={c.usageRequests}
        used={usage.usedRequests}
        free={usage.freeRequests}
        text={`${number(usage.usedRequests)} / ${number(usage.freeRequests)}`}
      />
      <span>{tr(over ? "cameras.usageOver" : "cameras.usageReset", { reset })}</span>
    </div>
  );
}
