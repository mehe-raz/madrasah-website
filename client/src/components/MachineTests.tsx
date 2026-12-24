// Machines tried in the shop with the Android app, side by side, the most
// suitable first (docs/MACHINE_SHOP_TEST.md, server/src/lib/machineTests.js),
// and one file to hand all of it on for advice.
import { useEffect, useState } from "react";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import { C } from "../theme/colors";
import type { MachineTest, MachineTestGrade } from "../types";
import { Badge } from "./Badge";
import { Button, Card, Field, Input } from "./ui";

const COLOR: Record<MachineTestGrade, string> = { BEST: C.emerald, HTTP: C.amber, DIRECT: C.amber, CHECK: C.sky, NONE: C.rose };
const FILE = "machine-tests.txt";

export function MachineTests() {
  const { t, tr, lang } = useLanguage();
  const c = t.machineTests;
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).has("tests"));
  const [rows, setRows] = useState<MachineTest[] | null>(null);
  const [text, setText] = useState("");
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<MachineTest | null>(null);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    if (!open) return;
    let left = false;
    // The text is fetched early: a browser copies only right after a press.
    Promise.all([api.attendanceDevices.machineTests(), api.attendanceDevices.machineTestsText()]).then(
      ([list, all]) => {
        if (left) return;
        setRows(list);
        setText(all.text);
      },
      (err) => !left && setMessage({ bad: true, text: err instanceof Error ? err.message : c.failed })
    );
    return () => {
      left = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- texts only
  }, [open, again]);

  const run = async (work: () => Promise<unknown>) => {
    setMessage(null);
    try {
      await work();
      setEditing(null);
      setAgain((n) => n + 1);
    } catch (err) {
      setMessage({ bad: true, text: err instanceof Error ? err.message : c.failed });
    }
  };

  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setMessage({ bad: false, text: c.copied }),
      () => setMessage({ bad: true, text: c.copyFailed })
    );
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = FILE;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setMessage({ bad: false, text: tr("machineTests.downloaded", { file: FILE }) });
  };

  const number = (n: number) => n.toLocaleString(lang === "bn" ? "bn-BD" : "en-GB");
  const checks = ({ facts: f }: MachineTest): [string, string | undefined][] => {
    const is = (v?: boolean) => (v === undefined ? undefined : v ? "yes" : "no");
    return [
      [c.internet, f.internet],
      [c.lan, f.ip === "yes" || f.url === "yes" ? "yes" : (f.url ?? f.ip)],
      [c.phone, is(f.connected)],
      [c.finger, f.finger],
      [c.live, is(f.live)],
      [c.door, f.door],
      [c.clock, is(f.clockOk)],
    ];
  };
  const mark = (v?: string) => (v === "yes" ? "✓" : v === "no" ? "✗" : "?");

  return (
    <Card className="class-post-form">
      <h3 className="page-header__title">{c.title}</h3>
      <p className="page-subtitle">{c.intro}</p>
      <div className="class-post__actions">
        <Button variant="sky" solid={!open} onClick={() => setOpen(!open)}>
          {open ? c.close : c.open}
        </Button>
        {open && !!rows?.length && (
          <>
            <Button variant="emerald" solid onClick={copy}>
              {c.copy}
            </Button>
            <Button onClick={download}>{c.download}</Button>
          </>
        )}
      </div>
      {message && (
        <div className={`alert ${message.bad ? "alert--rose" : "alert--emerald"}`} role="status">
          {message.text}
        </div>
      )}
      {open && rows?.length === 0 && <p className="page-subtitle">{c.none}</p>}
      {open &&
        rows?.map((row, i) => (
          <Card key={row.id} tight className="class-post">
            <div className="class-post__head">
              <Badge label={c.grades[row.grade]} color={COLOR[row.grade]} />
              <span className="class-post__meta">
                {new Date(row.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
              </span>
            </div>
            <div className="class-post__title">
              {number(i + 1)}. {row.model || c.noName}
              {row.price !== null && ` · ৳${number(row.price)}`}
            </div>
            <div className="class-post__meta">{[row.shop, row.serial && `${c.serial}: ${row.serial}`, row.note].filter(Boolean).join(" · ")}</div>
            <p>{c.means[row.grade]}</p>
            <div className="class-post__meta">
              {checks(row).map(([label, v]) => (
                <div key={label}>
                  {mark(v)} {label}
                </div>
              ))}
              {!!row.facts.mostPeople && (
                <div>{tr("machineTests.holds", { people: number(row.facts.mostPeople), fingers: number(row.facts.mostFingers ?? 0), punches: number(row.facts.mostPunches ?? 0) })}</div>
              )}
            </div>
            {editing?.id === row.id ? (
              <>
                <div className="form-grid">
                  <Field label={c.model}>
                    <Input value={editing.model} maxLength={80} onChange={(e) => setEditing({ ...editing, model: e.target.value })} />
                  </Field>
                  <Field label={c.shop}>
                    <Input value={editing.shop} maxLength={120} onChange={(e) => setEditing({ ...editing, shop: e.target.value })} />
                  </Field>
                  <Field label={c.price}>
                    <Input
                      inputMode="numeric"
                      value={editing.price ?? ""}
                      maxLength={7}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, "");
                        setEditing({ ...editing, price: digits ? Number(digits) : null });
                      }}
                    />
                  </Field>
                  <Field label={c.note}>
                    <Input value={editing.note} maxLength={500} onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
                  </Field>
                </div>
                <div className="class-post__actions">
                  <Button
                    variant="emerald"
                    solid
                    onClick={() =>
                      run(() => api.attendanceDevices.saveMachineTest(row.id, { model: editing.model, shop: editing.shop, price: editing.price, note: editing.note }))
                    }
                  >
                    {c.save}
                  </Button>
                  <Button onClick={() => setEditing(null)}>{c.cancel}</Button>
                </div>
              </>
            ) : (
              <div className="class-post__actions">
                <Button onClick={() => setEditing(row)}>{c.edit}</Button>
                <Button
                  variant="rose"
                  onClick={() => {
                    if (window.confirm(tr("machineTests.confirmDelete", { name: row.model || c.noName }))) void run(() => api.attendanceDevices.deleteMachineTest(row.id));
                  }}
                >
                  {c.remove}
                </Button>
              </div>
            )}
          </Card>
        ))}
    </Card>
  );
}
