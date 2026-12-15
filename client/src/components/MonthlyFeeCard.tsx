import { useEffect, useState } from "react";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import { Button, Card, Field, Input, Select } from "./ui";

// Next month (Bangladesh time) is the safe default: this month's dues may
// already have been added by hand.
function nextMonth() {
  const [y, m] = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }).split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export function MonthlyFeeCard() {
  const { t } = useLanguage();
  const [enabled, setEnabled] = useState(false);
  const [startMonth, setStartMonth] = useState(nextMonth);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // Stays disabled until the real setting has loaded, so a failed load can
  // never be saved over it.
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    api
      .getMonthlyFee()
      .then((config) => {
        setEnabled(config.enabled);
        if (config.startMonth) setStartMonth(config.startMonth);
        setLoaded(true);
      })
      .catch(() => undefined);
  }, []);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await api.saveMonthlyFee({ enabled, startMonth });
      setMessage({ ok: true, text: t.fees.monthlyFeeSaved });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : t.common.requestFailed });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="class-post-form">
      <h3 className="section-title">{t.fees.monthlyFeeTitle}</h3>
      <p className="page-subtitle">{t.fees.monthlyFeeHint}</p>
      <div className="form-grid">
        <Field label={t.fees.monthlyFeeStatus}>
          <Select value={enabled ? "on" : "off"} onChange={(e) => setEnabled(e.target.value === "on")}>
            <option value="off">{t.fees.monthlyFeeOff}</option>
            <option value="on">{t.fees.monthlyFeeOn}</option>
          </Select>
        </Field>
        <Field label={t.fees.monthlyFeeStart}>
          <Input type="month" value={startMonth} onChange={(e) => setStartMonth(e.target.value)} />
        </Field>
      </div>
      {message && <div className={`alert ${message.ok ? "alert--emerald" : "alert--rose"}`}>{message.text}</div>}
      <Button variant="teal" solid onClick={save} disabled={saving || !loaded}>
        {t.common.save}
      </Button>
    </Card>
  );
}
