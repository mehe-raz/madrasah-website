import { useCallback, useEffect, useState } from "react";
import { useAppSettings, useLanguage } from "../context/AppSettingsContext";
import { classTreeLabel } from "../lib/classTree";
import { api } from "../lib/api";
import { forceOutboxEntry, getAllOutboxEntries, removeOutboxEntry, requeueOutboxEntry, type OutboxEntry } from "../lib/offlineDb";
import { flushOutbox } from "../lib/offlineSync";
import { EDIT_PATH, MARKS_PATH, PARA_PATH, describeMismatch, isEditConflict, sortOldestFirst } from "../lib/syncPolicy";

interface EntryBody {
  name?: string;
  class?: string;
  date?: string;
  records?: unknown[];
  studentId?: number;
  amount?: number;
  cat?: string;
  category?: string;
  note?: string;
  examName?: string;
  subjectName?: string;
  entries?: unknown[];
  para?: number;
  sabaq?: string;
  title?: string;
  designation?: string;
  status?: string;
}

/** Refused only because someone else entered it too: "mine is right" sends it anyway. */
const canForce = (e: OutboxEntry) => e.status === "failed" && (isEditConflict(e) || !!e.mismatches?.length || e.code === "possible_duplicate");

const MONEY_PATHS = ["/payments", "/income", "/expenses"];

/** Every entry this user queued on this phone: waiting and failed. */
export function SyncCenter({ onClose }: { onClose: () => void }) {
  const { t, tr, lang } = useLanguage();
  const { classTree } = useAppSettings();
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  const [names, setNames] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    getAllOutboxEntries()
      .then((all) => setEntries(sortOldestFirst(all)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const interval = window.setInterval(load, 3000);
    return () => window.clearInterval(interval);
  }, [load]);

  // Names for queued fees (from the saved student list when offline), so
  // nobody discards money without knowing whose it is.
  const hasPayment = entries.some((e) => e.path === "/payments");
  useEffect(() => {
    if (!hasPayment) return;
    api
      .getStudentsBasic({ status: "Active" })
      .then((res) => setNames((prev) => ({ ...prev, ...Object.fromEntries(res.items.map((s) => [s.id, s.name])) })))
      .catch(() => {});
  }, [hasPayment]);

  const hasHifz = entries.some((e) => e.path.startsWith("/hifz/"));
  useEffect(() => {
    if (!hasHifz) return;
    api
      .getHifzStudents()
      .then((list) => setNames((prev) => ({ ...prev, ...Object.fromEntries(list.map((s) => [s.id, s.name])) })))
      .catch(() => {});
  }, [hasHifz]);

  const title = (e: OutboxEntry) => {
    const b = (e.body ?? {}) as EntryBody;
    const count = b.records?.length ?? 0;
    if (e.path === "/students") return `${t.syncCenter.admission}: ${b.name ?? ""} ${b.class ?? ""}`;
    if (e.path === "/staff") return `${t.syncCenter.staffAdd}: ${b.name ?? ""} ${b.designation ?? ""}`;
    if (e.path === "/assignments") return `${t.syncCenter.classPost}: ${b.title ?? ""} ${b.class ?? ""}`;
    const edit = EDIT_PATH.exec(e.path);
    if (edit) {
      if (edit[1] === "income" || edit[1] === "expenses") {
        const gone = e.method === "DELETE";
        const income = edit[1] === "income";
        const label = income
          ? gone ? t.syncCenter.incomeDelete : t.syncCenter.incomeEdit
          : gone ? t.syncCenter.expenseDelete : t.syncCenter.expenseEdit;
        // Old values first, so it is clear which entry this is.
        const { _base: was = {}, ...now } = b as Record<string, unknown> & { _base?: Record<string, unknown> };
        const show = (o: Record<string, unknown>) =>
          Object.entries(o).map(([k, v]) => (k === "amount" ? `৳${v}` : String(v || "—"))).join(", ");
        return `${label}: #${edit[2]} ${show(was)}${gone ? "" : ` → ${show(now)}`}`;
      }
      const label = edit[1] === "students" ? t.syncCenter.studentEdit : t.syncCenter.staffEdit;
      const fields = Object.keys(b).filter((k) => k !== "_base").join(", ");
      return `${label}: ${b.name ?? `#${edit[2]}`} (${fields})`;
    }
    if (e.path === "/payments") {
      const who = names[b.studentId ?? 0] ?? `#${b.studentId}`;
      return `${t.syncCenter.fee}: ${who}, ৳${b.amount}`;
    }
    if (e.path === "/income") return `${t.syncCenter.income}: ${b.category}, ৳${b.amount} ${b.note ?? ""} (${b.date})`;
    if (e.path === "/expenses") return `${t.syncCenter.expense}: ${b.cat}, ৳${b.amount} ${b.note ?? ""} (${b.date})`;
    if (e.path === MARKS_PATH) {
      const people = tr("syncCenter.people", { count: b.entries?.length ?? 0 });
      return `${t.syncCenter.marks}: ${classTreeLabel(classTree, b.class ?? "")}, ${b.subjectName}, ${b.examName} (${people})`;
    }
    if (e.path.startsWith("/hifz/")) {
      const id = Number(e.path.split("/")[2]);
      const who = names[id] ?? `#${id}`;
      return PARA_PATH.test(e.path)
        ? `${t.syncCenter.para}: ${who} → ${b.para}`
        : `${t.syncCenter.sabaq}: ${who}, ${b.sabaq} (${b.date})`;
    }
    const label = e.path === "/staff-attendance" ? t.syncCenter.staffAttendance : t.syncCenter.attendance;
    return `${label}: ${b.date ?? ""} (${tr("syncCenter.people", { count })})`;
  };

  const sendNow = async () => {
    setBusy(true);
    try {
      await flushOutbox();
    } catch {
      /* the list shows what happened */
    }
    setBusy(false);
    load();
  };

  const retry = async (e: OutboxEntry) => {
    const isSheet = ["/attendance", "/staff-attendance", MARKS_PATH].includes(e.path) || PARA_PATH.test(e.path);
    if (isSheet && !window.confirm(t.syncCenter.retrySheetConfirm)) return;
    await requeueOutboxEntry(e.clientRequestId, crypto.randomUUID());
    await sendNow();
  };

  const keepMine = async (e: OutboxEntry) => {
    if (!window.confirm(`${title(e)}\n\n${e.code ? t.duplicates.studentAsk + "\n" + (e.lastError ?? "") : t.syncCenter.keepMineConfirm}`)) return;
    await forceOutboxEntry(e.clientRequestId, crypto.randomUUID());
    await sendNow();
  };

  const discard = async (e: OutboxEntry) => {
    const warning = MONEY_PATHS.includes(e.path) ? t.syncCenter.discardFeeConfirm : t.syncCenter.discardConfirm;
    if (!window.confirm(`${title(e)}\n\n${warning}`)) return;
    await removeOutboxEntry(e.clientRequestId);
    load();
  };

  return (
    <div role="dialog" aria-modal="true" className="modal-backdrop" onClick={onClose}>
      <div className="soft-panel-strong modal-content sync-center" onClick={(ev) => ev.stopPropagation()}>
        <h3 className="confirm-modal__title">{t.syncCenter.title}</h3>
        {entries.length === 0 && <p>{t.syncCenter.empty}</p>}
        {entries.map((e) => (
          <div key={e.clientRequestId} className="sync-center__item">
            <strong>{title(e)}</strong>
            <span className="sync-center__meta">
              {new Date(e.createdAt).toLocaleString(lang === "bn" ? "bn-BD" : "en-GB")} ·{" "}
              {canForce(e) ? t.syncCenter.conflict : e.status === "failed" ? t.syncCenter.failed : t.syncCenter.waiting}
            </span>
            {e.lastError && <span className="sync-center__error">{e.lastError}</span>}
            {e.mismatches?.map((m, i) => (
              <span key={i} className="sync-center__meta">{describeMismatch(m, t.duplicates)}</span>
            ))}
            {canForce(e) && !e.code && <span className="sync-center__meta">{t.syncCenter.conflictHint}</span>}
            <div className="sync-center__actions">
              {canForce(e) && (
                <button type="button" className="pill nav-chip" disabled={busy} onClick={() => keepMine(e)}>
                  {e.code ? t.duplicates.studentYes : t.syncCenter.keepMine}
                </button>
              )}
              {e.status === "failed" && !canForce(e) && (
                <button type="button" className="pill nav-chip" disabled={busy} onClick={() => retry(e)}>
                  {t.syncCenter.retry}
                </button>
              )}
              <button type="button" className="pill nav-chip" disabled={busy} onClick={() => discard(e)}>
                {t.syncCenter.discard}
              </button>
            </div>
          </div>
        ))}
        <div className="confirm-modal__actions">
          <button type="button" className="pill nav-chip" onClick={onClose}>
            {t.common.close}
          </button>
          <button type="button" className="pill nav-chip" disabled={busy || !navigator.onLine} onClick={sendNow}>
            {busy ? t.syncCenter.sending : t.syncCenter.sendNow}
          </button>
        </div>
      </div>
    </div>
  );
}
