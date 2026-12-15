import { useCallback, useEffect, useState } from "react";
import { SkeletonTableRows } from "../components/Skeleton";
import { Button, Field, Input, Select, Textarea } from "../components/ui";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import type { SupportCategory, SupportStatus, SupportThread, SupportThreadDetail } from "../types";

// docs/COMPANY_BACKUP_PLAN.md, ধাপ ৩-৩ — প্রতিষ্ঠানের Admin/Super Admin এখান থেকে
// প্ল্যাটফর্ম সুপার অ্যাডমিনকে সমস্যা জানায়; উত্তর এখানেই আসে (সাথে নোটিফিকেশন)।
// সার্ভার: routes/support.js. একটাই পাতায় তালিকা + খোলা কথোপকথন।
const CATEGORIES: SupportCategory[] = ["data", "billing", "technical", "other"];
const STATUS_CLASS: Record<SupportStatus, string> = {
  open: "support-pill support-pill--open",
  answered: "support-pill support-pill--answered",
  closed: "support-pill support-pill--closed",
};
type Notice = { tone: "emerald" | "rose"; text: string } | null;

export function Support() {
  const { t, lang } = useLanguage();
  const locale = lang === "en" ? "en-US" : "bn-BD";
  const categoryNames = t.support.categories as Record<string, string>;
  const statusNames = t.support.status as Record<string, string>;

  const [enabled, setEnabled] = useState(true);
  const [items, setItems] = useState<SupportThread[]>([]);
  const [detail, setDetail] = useState<SupportThreadDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const [composing, setComposing] = useState(false);
  const [category, setCategory] = useState<SupportCategory>("data");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [reply, setReply] = useState("");

  const fail = (e: unknown) => setNotice({ tone: "rose", text: e instanceof Error ? e.message : String(e) });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const status = await api.support.status();
      setEnabled(status.enabled);
      if (status.enabled) setItems((await api.support.list()).items);
    } catch (e) {
      setNotice({ tone: "rose", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() flips loading=true first so the list shows a skeleton; the rest lands after the request resolves
    load();
  }, [load]);

  const open = async (id: number) => {
    setBusy(true);
    setNotice(null);
    try {
      setDetail(await api.support.get(id));
      setReply("");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const backToList = async () => {
    setDetail(null);
    setNotice(null);
    await load();
  };

  const submitNew = async () => {
    if (busy || !subject.trim() || !body.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const created = await api.support.create({ subject: subject.trim(), category, body: body.trim() });
      setSubject("");
      setBody("");
      setComposing(false);
      setDetail(created);
      setNotice({ tone: "emerald", text: t.support.sent });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const submitReply = async () => {
    if (busy || !detail || !reply.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      setDetail(await api.support.send(detail.thread.id, reply.trim()));
      setReply("");
      setNotice({ tone: "emerald", text: t.support.sent });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const closeThread = async () => {
    if (busy || !detail) return;
    setBusy(true);
    setNotice(null);
    try {
      setDetail(await api.support.close(detail.thread.id));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const when = (iso: string) => new Date(iso).toLocaleString(locale);

  if (!loading && !enabled) {
    return (
      <div>
        <h2 className="page-title">{t.support.title}</h2>
        <p className="page-subtitle">{t.support.disabled}</p>
      </div>
    );
  }

  return (
    <div>
      <h2 className="page-title">{t.support.title}</h2>
      <p className="page-subtitle">{t.support.subtitle}</p>

      {notice && <div className={`alert alert--${notice.tone}`}>{notice.text}</div>}

      {detail ? (
        <div className="support-thread">
          <div className="support-toolbar">
            <Button onClick={backToList} disabled={busy}>
              {t.support.back}
            </Button>
            <Button onClick={() => open(detail.thread.id)} disabled={busy}>
              {t.support.refresh}
            </Button>
          </div>

          <div className="support-head">
            <strong>{detail.thread.subject}</strong>
            <span className={STATUS_CLASS[detail.thread.status]}>{statusNames[detail.thread.status]}</span>
            <span className="support-pill support-pill--closed">{categoryNames[detail.thread.category]}</span>
          </div>

          <div className="support-messages">
            {detail.messages.map((m) => (
              <div key={m.id} className={`support-msg support-msg--${m.sender}`}>
                <div className="support-msg__meta">
                  {m.sender === "platform" ? t.support.platform : m.senderName || t.support.you} · {when(m.createdAt)}
                </div>
                <div className="support-msg__body">{m.body}</div>
              </div>
            ))}
          </div>

          {detail.thread.status === "closed" && <p className="support-note">{t.support.closedNote}</p>}

          <Field label={t.support.reply}>
            <Textarea
              rows={4}
              maxLength={4000}
              value={reply}
              placeholder={t.support.replyPlaceholder}
              onChange={(e) => setReply(e.target.value)}
            />
          </Field>
          <div className="support-actions">
            {detail.thread.status !== "closed" && (
              <Button onClick={closeThread} disabled={busy}>
                {t.support.close}
              </Button>
            )}
            <Button variant="sky" solid onClick={submitReply} disabled={busy || !reply.trim()}>
              {busy ? t.support.sending : t.support.send}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="support-toolbar">
            <Button variant="sky" solid onClick={() => setComposing((v) => !v)} disabled={busy}>
              {t.support.newMessage}
            </Button>
            <Button onClick={load} disabled={loading || busy}>
              {t.support.refresh}
            </Button>
          </div>

          {composing && (
            <div className="support-compose">
              <Field label={t.support.category}>
                <Select value={category} onChange={(e) => setCategory(e.target.value as SupportCategory)}>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {categoryNames[c]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t.support.subject}>
                <Input value={subject} maxLength={120} placeholder={t.support.subjectPlaceholder} onChange={(e) => setSubject(e.target.value)} />
              </Field>
              <Field label={t.support.message}>
                <Textarea
                  rows={6}
                  maxLength={4000}
                  value={body}
                  placeholder={t.support.messagePlaceholder}
                  onChange={(e) => setBody(e.target.value)}
                />
              </Field>
              <div className="support-actions">
                <Button onClick={() => setComposing(false)} disabled={busy}>
                  {t.support.cancel}
                </Button>
                <Button variant="sky" solid onClick={submitNew} disabled={busy || subject.trim().length < 3 || !body.trim()}>
                  {busy ? t.support.sending : t.support.send}
                </Button>
              </div>
            </div>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <tbody>
                {loading && items.length === 0 && <SkeletonTableRows rows={4} columns={3} />}
                {!loading && items.length === 0 && (
                  <tr>
                    <td className="support-empty">{t.support.empty}</td>
                  </tr>
                )}
                {items.map((it) => (
                  <tr key={it.id} className="support-row" onClick={() => open(it.id)}>
                    <td>
                      <div className="support-row__subject">
                        {it.institutionUnread > 0 && <span className="support-new">{t.support.newReply}</span>} {it.subject}
                      </div>
                      <div className="support-row__preview">{it.lastBody}</div>
                    </td>
                    <td>
                      <span className={STATUS_CLASS[it.status]}>{statusNames[it.status]}</span>
                      <div className="support-row__preview">{categoryNames[it.category]}</div>
                    </td>
                    <td className="support-row__when">{when(it.lastMessageAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
