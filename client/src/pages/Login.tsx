import { useState, type CSSProperties, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useAppSettings, useLanguage } from "../context/AppSettingsContext";
import { useMadrasaBranding } from "../hooks/useMadrasaBranding";
import { api } from "../lib/api";
import { C } from "../theme/colors";
import { Icons } from "../lib/icons";
import { PasswordInput } from "../components/ui/PasswordInput";
import { Input } from "../components/ui";
import { HudSpinner } from "../components/HudSpinner";
import { wasStaffSession } from "../lib/offlineSession";

type Mode = "login" | "code" | "register" | "forgot" | "reset";

const inputStyle: CSSProperties = {
  width: "100%",
  border: `1px solid ${C.border}`,
  borderRadius: 8,
  padding: "10px 12px",
  fontSize: 14,
  boxSizing: "border-box",
  background: C.card,
  color: C.text,
};

const linkBtn: CSSProperties = {
  background: "none",
  border: "none",
  color: C.link,
  cursor: "pointer",
  fontSize: 13,
  marginTop: 6,
};

export function Login() {
  const { user, loading: checking, login, register } = useAuth();
  const { settings } = useAppSettings();
  const { t } = useLanguage();
  const { name: madrasaName } = useMadrasaBranding();
  const navigate = useNavigate();
  // Creating the very first account: only for whoever installs the system, at /login?setup=1.
  const firstSetup = useSearchParams()[0].has("setup");
  const [mode, setMode] = useState<Mode>("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [loading, setLoading] = useState(false);

  if (user) return <Navigate to="/" replace />;
  // The Windows app starts on this page: someone still logged in must not see the form first.
  if (checking && wasStaffSession()) return <div className="full-page-loader"><HudSpinner size={56} /></div>;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    setLoading(true);
    try {
      if (mode === "login") {
        if (await login(email, password)) setMode("code");
        else navigate("/");
      } else if (mode === "code") {
        // Asked again only if the password was changed in the meantime.
        if (!(await login(email, password, code))) navigate("/");
      } else if (mode === "register") {
        await register(name, email, password);
        navigate("/");
      } else if (mode === "forgot") {
        await api.forgotPassword(email);
        setInfo(t.auth.otpSentHint);
        setMode("reset");
      } else if (mode === "reset") {
        await api.resetPassword(resetToken, password);
        setInfo(t.auth.passwordUpdated);
        setMode("login");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t.common.requestFailed;
      setError(message === "UNAUTHORIZED" ? t.auth.wrongLogin : message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page" style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg)", padding: 16 }}>
      <div style={{ width: "100%", maxWidth: 400, background: C.card, borderRadius: 16, border: `1px solid ${C.border}`, padding: 28, boxShadow: "0 8px 32px rgba(0,0,0,0.08)" }}>
        <div style={{ textAlign: "center", marginBottom: 24 }}>
          {settings.logo ? (
            <img src={settings.logo} alt="" loading="eager" decoding="async" style={{ width: 56, height: 56, borderRadius: 10, objectFit: "cover", marginBottom: 4 }} />
          ) : (
            <span style={{ display: "inline-flex", color: C.text }}><Icons.brand size={40} /></span>
          )}
          <h1 style={{ fontSize: 20, fontWeight: 700, color: C.text, margin: "8px 0 4px" }}>{madrasaName}</h1>
          <p style={{ fontSize: 13, color: C.muted }}>
            {mode === "login" && t.auth.signInSubtitle}
            {mode === "code" && (useRecovery ? t.auth.recoverySubtitle : t.auth.codeSubtitle)}
            {mode === "register" && t.auth.registerSubtitle}
            {mode === "forgot" && t.auth.forgotSubtitle}
            {mode === "reset" && t.auth.resetSubtitle}
          </p>
        </div>

        <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {mode === "register" && (
            <input required placeholder={t.auth.fullName} value={name} onChange={(e) => setName(e.target.value)} style={inputStyle} />
          )}
          {(mode === "login" || mode === "register" || mode === "forgot") && (
            <input required type="email" placeholder={t.auth.email} value={email} onChange={(e) => setEmail(e.target.value)} style={inputStyle} />
          )}
          {mode === "code" && (
            <Input
              key={String(useRecovery)}
              required
              autoFocus
              className="login-code"
              inputMode={useRecovery ? "text" : "numeric"}
              autoComplete="one-time-code"
              aria-label={useRecovery ? t.auth.recoveryCode : t.auth.resetToken}
              placeholder={useRecovery ? "XXXX-XXXX-XXXX" : "••••••"}
              maxLength={useRecovery ? 16 : 7}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
          {mode === "forgot" && (
            <p style={{ fontSize: 12, color: C.muted, margin: 0, lineHeight: 1.6 }}>{t.auth.otpEmailNote}</p>
          )}
          {mode === "reset" && (
            <input
              required
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              autoComplete="one-time-code"
              placeholder={t.auth.resetToken}
              value={resetToken}
              onChange={(e) => setResetToken(e.target.value.replace(/\D/g, "").slice(0, 6))}
              style={{ ...inputStyle, textAlign: "center", fontSize: 22, fontWeight: 800, letterSpacing: 10, fontFamily: "monospace" }}
            />
          )}
          {(mode === "login" || mode === "register" || mode === "reset") && (
            <PasswordInput required placeholder={t.auth.passwordMin} value={password} onChange={(e) => setPassword(e.target.value)} style={inputStyle} minLength={8} />
          )}
          {error && <p style={{ color: C.rose, fontSize: 13, margin: 0 }}>{error}</p>}
          {info && <p style={{ color: C.teal, fontSize: 13, margin: 0 }}>{info}</p>}
          <button type="submit" disabled={loading} style={{ background: C.teal, color: "#fff", border: "none", borderRadius: 8, padding: "11px", fontWeight: 700, cursor: "pointer", fontSize: 15 }}>
            {loading ? t.common.pleaseWait : mode === "login" || mode === "code" ? t.auth.signIn : mode === "register" ? t.auth.register : mode === "forgot" ? t.auth.sendReset : t.auth.updatePassword}
          </button>
        </form>

        <div style={{ marginTop: 16, fontSize: 13, color: C.muted, textAlign: "center" }}>
          {mode === "login" && (
            <>
              <button type="button" onClick={() => setMode("forgot")} style={linkBtn}>{t.auth.forgotPassword}</button>
              <br />
              {firstSetup && <><button type="button" onClick={() => setMode("register")} style={linkBtn}>{t.auth.firstSetup}</button><br /></>}
              <button type="button" onClick={() => navigate("/?clearTenant=1")} style={linkBtn}>{t.auth.publicSite}</button>
            </>
          )}
          {mode === "code" && (
            <>
              <button type="button" onClick={() => { setUseRecovery((v) => !v); setCode(""); setError(""); }} style={linkBtn}>
                {useRecovery ? t.auth.useAppCode : t.auth.useRecovery}
              </button>
              <br />
            </>
          )}
          {mode !== "login" && (
            <button type="button" onClick={() => { setMode("login"); setError(""); setCode(""); setUseRecovery(false); }} style={linkBtn}>{t.auth.backToSignIn}</button>
          )}
        </div>
      </div>
    </div>
  );
}
