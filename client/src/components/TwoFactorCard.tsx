import { useEffect, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { Button, Input } from "./ui";

// Turning on the second login code for one's own account (docs/TWO_FACTOR.md).

type Step =
  | { name: "idle" }
  | { name: "password"; to: "on" | "off" }
  | { name: "scan"; secret: string; uri: string; qr: { path: string; size: number } }
  | { name: "codes"; codes: string[] };

/** Drawn here on the device: the secret never goes to an outside QR service. */
async function drawQr(text: string) {
  const { default: qrcode } = await import("qrcode-generator");
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let path = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  return { path, size: n + 8 };
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : "কাজটা হয়নি। আবার চেষ্টা করুন।");

export function TwoFactorCard({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState<{ enabled: boolean; recoveryLeft: number } | null>(null);
  const [step, setStep] = useState<Step>({ name: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let gone = false;
    api.getTwoFactor().then((s) => !gone && setStatus(s)).catch(() => !gone && setError("অবস্থা জানা যায়নি। নেট আছে কিনা দেখুন।"));
    return () => {
      gone = true;
    };
  }, []);

  const reset = (next: Step) => {
    setStep(next);
    setPassword("");
    setCode("");
    setError("");
  };

  const run = (work: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const start = run(async () => {
    const { secret, uri } = await api.setupTwoFactor(password);
    reset({ name: "scan", secret, uri, qr: await drawQr(uri) });
  });

  const turnOn = run(async () => {
    const { recoveryCodes } = await api.enableTwoFactor(code);
    setStatus({ enabled: true, recoveryLeft: recoveryCodes.length });
    setCopied(false);
    reset({ name: "codes", codes: recoveryCodes });
    onChange();
  });

  const turnOff = run(async () => {
    await api.disableTwoFactor(password, code);
    setStatus({ enabled: false, recoveryLeft: 0 });
    reset({ name: "idle" });
    onChange();
  });

  const cancel = <Button onClick={() => reset({ name: "idle" })}>বাতিল</Button>;

  return (
    <div className="two-factor">
      {status && (
        <p className={status.enabled ? "hint-text" : "hint-text hint-text--error"}>
          {status.enabled
            ? `চালু আছে। লগইনে পাসওয়ার্ডের পর মোবাইলের কোড লাগবে। রিকভারি কোড বাকি: ${status.recoveryLeft}টি।`
            : "বন্ধ আছে। কেউ আপনার পাসওয়ার্ড জেনে গেলে ঢুকে যেতে পারবে।"}
        </p>
      )}

      {step.name === "idle" && status && (
        status.enabled
          ? <Button variant="rose" onClick={() => reset({ name: "password", to: "off" })}>বন্ধ করুন</Button>
          : <Button variant="teal" solid onClick={() => reset({ name: "password", to: "on" })}>চালু করুন</Button>
      )}

      {step.name === "password" && (
        <form onSubmit={step.to === "on" ? start : turnOff} className="two-factor__form">
          <Input type="password" required autoFocus autoComplete="current-password" placeholder="আপনার পাসওয়ার্ড" value={password} onChange={(e) => setPassword(e.target.value)} />
          {step.to === "off" && (
            <Input required autoComplete="one-time-code" placeholder="মোবাইলের কোড বা রিকভারি কোড" maxLength={16} value={code} onChange={(e) => setCode(e.target.value)} />
          )}
          <div className="row row--gap-8">
            <Button type="submit" variant={step.to === "on" ? "teal" : "rose"} solid disabled={busy}>{step.to === "on" ? "পরের ধাপ" : "বন্ধ করুন"}</Button>
            {cancel}
          </div>
        </form>
      )}

      {step.name === "scan" && (
        <form onSubmit={turnOn} className="two-factor__form">
          <p className="hint-text">১. মোবাইলে Google Authenticator অ্যাপ খুলে + চেপে এই ছবি স্ক্যান করুন।</p>
          <svg className="two-factor__qr" viewBox={`0 0 ${step.qr.size} ${step.qr.size}`} role="img" aria-label="স্ক্যান করার QR কোড" shapeRendering="crispEdges">
            <path d={step.qr.path} />
          </svg>
          {/Android|iPhone|iPad/i.test(navigator.userAgent) && <a href={step.uri}>এই মোবাইলেই অ্যাপ থাকলে এখানে চাপুন</a>}
          <p className="hint-text">স্ক্যান না হলে অ্যাপে "Enter a setup key" বেছে এটা লিখুন: <code className="two-factor__key">{step.secret.match(/.{4}/g)?.join(" ")}</code></p>
          <p className="hint-text">২. অ্যাপে যে ৬ সংখ্যার কোড দেখাচ্ছে সেটা দিন।</p>
          <Input required autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="৬ সংখ্যার কোড" value={code} onChange={(e) => setCode(e.target.value)} />
          <div className="row row--gap-8">
            <Button type="submit" variant="teal" solid disabled={busy}>চালু করুন</Button>
            {cancel}
          </div>
        </form>
      )}

      {step.name === "codes" && (
        <div className="two-factor__form">
          <p className="hint-text hint-text--error">
            এই রিকভারি কোডগুলো এখনই কাগজে লিখে রাখুন, আর দেখানো হবে না। মোবাইল হারালে একটা কোড দিয়ে একবার ঢোকা যাবে। কাউকে দেবেন না, ছবি তুলে পাঠাবেন না।
          </p>
          <ul className="two-factor__codes">{step.codes.map((c) => <li key={c}>{c}</li>)}</ul>
          <div className="row row--gap-8">
            <Button onClick={() => void navigator.clipboard.writeText(step.codes.join("\n")).then(() => setCopied(true), () => setError("কপি হয়নি, হাতে লিখে রাখুন।"))}>{copied ? "কপি হয়েছে" : "কপি"}</Button>
            <Button variant="teal" solid onClick={() => reset({ name: "idle" })}>লিখে রেখেছি</Button>
          </div>
        </div>
      )}

      {error && <p className="hint-text hint-text--error" role="alert">{error}</p>}
    </div>
  );
}

/** User list, Super Admin only: for someone who lost both the phone and the recovery codes. */
export function TwoFactorReset({ userId, onDone }: { userId: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  if (!open) return <button type="button" onClick={() => setOpen(true)} className="btn-xs btn-xs--cancel">দ্বিতীয় কোড বন্ধ</button>;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.resetTwoFactor(userId, password);
      onDone();
    } catch (err) {
      setError(messageOf(err));
    }
  };

  return (
    <form onSubmit={submit} className="row row--gap-8 row--wrap">
      <Input type="password" required autoFocus autoComplete="current-password" placeholder="আপনার নিজের পাসওয়ার্ড" value={password} onChange={(e) => setPassword(e.target.value)} />
      <button type="submit" className="btn-xs btn-xs--delete">বন্ধ করুন</button>
      <button type="button" onClick={() => { setOpen(false); setPassword(""); setError(""); }} className="btn-xs btn-xs--cancel">বাতিল</button>
      {error && <span className="hint-text hint-text--error" role="alert">{error}</span>}
    </form>
  );
}
