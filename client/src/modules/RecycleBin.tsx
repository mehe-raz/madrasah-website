import { useCallback, useEffect, useMemo, useState } from "react";
import { ConfirmModal } from "../components/ConfirmModal";
import { SkeletonTableRows } from "../components/Skeleton";
import { Button } from "../components/ui";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import type { RecycleBinEntityType, RecycleBinItem } from "../types";

// docs/COMPANY_BACKUP_PLAN.md, ধাপ ৪-খ — মোছা তথ্য ৩০ দিন এখানে থাকে; Admin +
// Super Admin ফেরাতে পারেন, চিরতরে মুছতে পারেন শুধু Super Admin.
type Pending = { kind: "restore" | "purge"; item: RecycleBinItem } | null;
type Notice = { tone: "emerald" | "amber" | "rose"; text: string } | null;

export function RecycleBin() {
  const { t, tr, lang } = useLanguage();
  const { user } = useAuth();
  const isSuperAdmin = user?.role === "Super Admin";

  const [items, setItems] = useState<RecycleBinItem[]>([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [type, setType] = useState<RecycleBinEntityType | "">("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [pending, setPending] = useState<Pending>(null);

  const typeNames = t.recycleBin.types as Record<string, string>;
  const partNames = t.recycleBin.parts as Record<string, string>;
  const locale = lang === "en" ? "en-US" : "bn-BD";

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api.recycleBin.list(type || undefined);
      setItems(result.items);
      setRetentionDays(result.retentionDays);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [type]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() sets loading=true right away so the table shows a skeleton; the rest lands after the request resolves
    load();
  }, [load]);

  const typeOptions = useMemo(() => Object.keys(typeNames) as RecycleBinEntityType[], [typeNames]);

  const describeParts = (summary: Record<string, number>) =>
    Object.entries(summary)
      .map(([table, count]) => `${partNames[table] || table}: ${count}`)
      .join(", ");

  const confirm = async () => {
    if (!pending) return;
    const { kind, item } = pending;
    setBusy(true);
    setNotice(null);
    try {
      if (kind === "restore") {
        const result = await api.recycleBin.restore(item.id);
        const partial = Object.keys(result.skipped || {}).length > 0;
        setNotice({
          tone: partial ? "amber" : "emerald",
          text: `${partial ? t.recycleBin.restoredPartial : t.recycleBin.restored}: ${item.label}`,
        });
      } else {
        await api.recycleBin.purge(item.id);
        setNotice({ tone: "emerald", text: `${t.recycleBin.purged}: ${item.label}` });
      }
      setPending(null);
      await load();
    } catch (e) {
      setPending(null);
      setNotice({ tone: "rose", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const confirmTitle = pending?.kind === "purge" ? t.recycleBin.purgeTitle : t.recycleBin.restoreTitle;
  const confirmMessage = pending
    ? tr(pending.kind === "purge" ? "recycleBin.purgeMessage" : "recycleBin.restoreMessage", { label: pending.item.label })
    : "";

  return (
    <div>
      <h2 className="page-title">{t.recycleBin.title}</h2>
      <p className="page-subtitle">{tr("recycleBin.subtitle", { days: retentionDays })}</p>

      <div className="recycle-toolbar">
        <select
          className="ds-select recycle-toolbar__type"
          value={type}
          onChange={(e) => setType(e.target.value as RecycleBinEntityType | "")}
          aria-label={t.recycleBin.type}
        >
          <option value="">{t.recycleBin.allTypes}</option>
          {typeOptions.map((key) => (
            <option key={key} value={key}>
              {typeNames[key]}
            </option>
          ))}
        </select>
        <Button onClick={() => load()} disabled={loading || busy}>
          {t.recycleBin.refresh}
        </Button>
      </div>

      {error && <div className="alert alert--rose">{error}</div>}
      {notice && <div className={`alert alert--${notice.tone}`}>{notice.text}</div>}

      <div className="table-wrap">
        <table className="data-table data-table--wide">
          <thead>
            <tr>
              <th>{t.recycleBin.item}</th>
              <th>{t.recycleBin.type}</th>
              <th>{t.recycleBin.deletedBy}</th>
              <th>{t.recycleBin.deletedAt}</th>
              <th>{t.recycleBin.daysLeft}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading && items.length === 0 && <SkeletonTableRows rows={6} columns={6} />}
            {!loading && items.length === 0 && (
              <tr>
                <td colSpan={6} className="recycle-empty">
                  {t.recycleBin.empty}
                </td>
              </tr>
            )}
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  <div className="recycle-item__label">{item.label}</div>
                  {Object.keys(item.summary || {}).length > 0 && (
                    <div className="recycle-item__parts">
                      {t.recycleBin.includes}: {describeParts(item.summary)}
                    </div>
                  )}
                </td>
                <td>{typeNames[item.entityType] || item.entityType}</td>
                <td>{item.deletedByName || "—"}</td>
                <td>{new Date(item.deletedAt).toLocaleString(locale)}</td>
                <td>
                  <span className={item.daysLeft <= 3 ? "recycle-days recycle-days--low" : "recycle-days"}>{item.daysLeft}</span>
                </td>
                <td className="recycle-actions">
                  <Button variant="emerald" disabled={busy} onClick={() => setPending({ kind: "restore", item })}>
                    {t.recycleBin.restore}
                  </Button>
                  {isSuperAdmin && (
                    <Button variant="rose" disabled={busy} onClick={() => setPending({ kind: "purge", item })}>
                      {t.recycleBin.purge}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ConfirmModal
        open={pending !== null}
        title={confirmTitle}
        message={confirmMessage}
        confirmLabel={pending?.kind === "purge" ? t.recycleBin.purgeConfirm : t.recycleBin.restoreConfirm}
        cancelLabel={t.recycleBin.cancel}
        onConfirm={confirm}
        onCancel={() => (busy ? undefined : setPending(null))}
      />
    </div>
  );
}
