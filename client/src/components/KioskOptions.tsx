import { useState } from "react";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import type { AttendanceDevice } from "../types";
import { Button, Field, Input, Select } from "./ui";

export function KioskOptions({ device }: { device: AttendanceDevice }) {
  const { t } = useLanguage();
  const c = t.attendanceDevices;
  const [hideMeta, setHideMeta] = useState(Boolean(device.kioskHideMeta));
  const [from, setFrom] = useState(device.kioskFrom || "");
  const [to, setTo] = useState(device.kioskTo || "");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await api.attendanceDevices.kioskOptions(device.id, { hideMeta, from, to });
      setMessage({ ok: true, text: c.kioskSaved });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : t.common.requestFailed });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="form-grid">
        <Field label={c.kioskShow}>
          <Select value={hideMeta ? "name" : "all"} onChange={(e) => setHideMeta(e.target.value === "name")}>
            <option value="all">{c.kioskShowAll}</option>
            <option value="name">{c.kioskShowName}</option>
          </Select>
        </Field>
        <Field label={c.kioskFrom}>
          <Input type="time" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={c.kioskTo}>
          <Input type="time" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      {message && <div className={`alert ${message.ok ? "alert--emerald" : "alert--rose"}`}>{message.text}</div>}
      <Button variant="outline" onClick={save} disabled={saving}>
        {c.kioskSave}
      </Button>
    </div>
  );
}
