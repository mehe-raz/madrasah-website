import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ConfirmModal } from "../components/ConfirmModal";
import { SkeletonTableRows } from "../components/Skeleton";
import { Button, Input } from "../components/ui";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import type { PromotionClassStudent, PromotionPreview } from "../types";

// শিক্ষাবর্ষের ক্লাস প্রমোশন — Admin + Super Admin. The server enforces the
// same rule (routes/promotion.js); the role check here only hides the screen.
const STAY = "__stay__";
const GRADUATE = "__graduate__";

type Notice = { tone: "emerald" | "amber" | "rose"; text: string } | null;

export function Promotion() {
  const { t, tr } = useLanguage();
  const { user } = useAuth();
  const allowed = user?.role === "Super Admin" || user?.role === "Admin";

  const [data, setData] = useState<PromotionPreview | null>(null);
  const [mappings, setMappings] = useState<Record<string, string>>({});
  const [year, setYear] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [confirm, setConfirm] = useState<"run" | "undo" | null>(null);
  const [openClass, setOpenClass] = useState("");
  const [rosters, setRosters] = useState<Record<string, PromotionClassStudent[]>>({});
  const [held, setHeld] = useState<Record<number, boolean>>({});

  const load = useCallback(async () => {
    try {
      const preview = await api.promotion.preview();
      setData(preview);
      setYear(preview.academicYear);
      setMappings(Object.fromEntries(preview.classes.map((c) => [c.en, c.suggestedNext || STAY])));
      setRosters({});
      setHeld({});
      setOpenClass("");
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : t.promotion.loadFailed);
    } finally {
      setLoading(false);
    }
  }, [t.promotion.loadFailed]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() only sets state after its request resolves (initial `loading` is already true); same pattern as RecycleBin.tsx
    if (allowed) load();
  }, [allowed, load]);

  const toggleRoster = async (cls: string) => {
    if (openClass === cls) {
      setOpenClass("");
      return;
    }
    setOpenClass(cls);
    if (rosters[cls]) return;
    try {
      const rows = await api.promotion.classStudents(cls);
      setRosters((prev) => ({ ...prev, [cls]: rows }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t.promotion.loadFailed);
    }
  };

  const holdIds = useMemo(
    () => Object.entries(held).filter(([, on]) => on).map(([id]) => Number(id)),
    [held]
  );

  const heldByClass = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [cls, rows] of Object.entries(rosters)) out[cls] = rows.filter((r) => held[r.id]).length;
    return out;
  }, [rosters, held]);

  const counts = useMemo(() => {
    const result = { promoted: 0, graduated: 0, stayed: 0 };
    for (const c of data?.classes || []) {
      const target = mappings[c.en] || STAY;
      const keep = heldByClass[c.en] || 0;
      result.stayed += keep;
      const moving = c.count - keep;
      if (target === STAY || target === c.en) result.stayed += moving;
      else if (target === GRADUATE) result.graduated += moving;
      else result.promoted += moving;
    }
    return result;
  }, [data, mappings, heldByClass]);

  const summaryText = tr("promotion.summary", counts);

  const run = async () => {
    setConfirm(null);
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.promotion.apply({ academicYear: year.trim(), mappings, holdBackIds: holdIds });
      setNotice({ tone: "emerald", text: tr("promotion.done", { summary: tr("promotion.summary", result.counts) }) });
      await load();
    } catch (e) {
      setNotice({ tone: "rose", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    setConfirm(null);
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.promotion.undo();
      setNotice({
        tone: result.skipped > 0 ? "amber" : "emerald",
        text: tr("promotion.undone", { reverted: result.reverted, skipped: result.skipped }),
      });
      await load();
    } catch (e) {
      setNotice({ tone: "rose", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  if (!allowed) {
    return (
      <div>
        <h2 className="page-title">{t.promotion.title}</h2>
        <div className="alert alert--amber">{t.promotion.adminOnly}</div>
      </div>
    );
  }

  const lastRun = data?.lastRun;
  const targets = data?.targets || [];

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-header__title">{t.promotion.title}</h2>
          <p className="page-header__subtitle">{t.promotion.subtitle}</p>
        </div>
        <Link to="/students" className="ds-btn ds-btn--outline">
          {t.promotion.back}
        </Link>
      </div>

      {error && <div className="alert alert--rose">{error}</div>}
      {notice && <div className={`alert alert--${notice.tone}`}>{notice.text}</div>}

      {lastRun && (
        <div className="alert alert--amber promo-lastrun">
          <span>
            {tr("promotion.lastRun", {
              year: lastRun.academicYear,
              summary: tr("promotion.summary", lastRun.counts),
              by: lastRun.by.name || "—",
            })}
          </span>
          <Button variant="rose" disabled={busy} onClick={() => setConfirm("undo")}>
            {t.promotion.undo}
          </Button>
        </div>
      )}

      {data && data.unknownClasses.length > 0 && (
        <div className="alert alert--amber">
          {tr("promotion.unknown", {
            list: data.unknownClasses.map((u) => `${u.class} (${u.count})`).join(", "),
          })}
        </div>
      )}

      <div className="promo-year">
        <label htmlFor="promo-year-input">{t.promotion.newYear}</label>
        <Input
          id="promo-year-input"
          value={year}
          onChange={(e) => setYear(e.target.value)}
          placeholder={t.promotion.yearHelp}
          maxLength={20}
        />
      </div>

      <div className="table-wrap">
        <table className="data-table data-table--wide">
          <thead>
            <tr>
              <th>{t.promotion.class}</th>
              <th>{t.promotion.students}</th>
              <th>{t.promotion.destination}</th>
              <th>{t.promotion.holdBack}</th>
            </tr>
          </thead>
          <tbody>
            {loading && <SkeletonTableRows rows={5} columns={4} />}
            {!loading && data && data.classes.length === 0 && (
              <tr>
                <td colSpan={4} className="recycle-empty">
                  {t.promotion.empty}
                </td>
              </tr>
            )}
            {(data?.classes || []).flatMap((c) => {
              const rows = [
                <tr key={c.en}>
                  <td>{c.bnPath}</td>
                  <td>{c.count}</td>
                  <td>
                    <select
                      className="ds-select"
                      value={mappings[c.en] || STAY}
                      onChange={(e) => setMappings((prev) => ({ ...prev, [c.en]: e.target.value }))}
                      aria-label={`${c.bnPath} — ${t.promotion.destination}`}
                    >
                      <option value={STAY}>{t.promotion.stay}</option>
                      <option value={GRADUATE}>{t.promotion.graduate}</option>
                      {targets
                        .filter((x) => x.en !== c.en)
                        .map((x) => (
                          <option key={x.en} value={x.en}>
                            {x.bnPath}
                          </option>
                        ))}
                    </select>
                  </td>
                  <td>
                    <Button onClick={() => toggleRoster(c.en)}>
                      {heldByClass[c.en] ? tr("promotion.holdCount", { count: heldByClass[c.en] }) : t.promotion.holdBack}
                    </Button>
                  </td>
                </tr>,
              ];
              if (openClass === c.en) {
                rows.push(
                  <tr key={`${c.en}-roster`}>
                    <td colSpan={4}>
                      <p className="promo-roster__hint">{t.promotion.pickHold}</p>
                      <div className="promo-roster">
                        {(rosters[c.en] || []).map((s) => (
                          <label key={s.id} className="promo-roster__item">
                            <input
                              type="checkbox"
                              checked={Boolean(held[s.id])}
                              onChange={(e) => setHeld((prev) => ({ ...prev, [s.id]: e.target.checked }))}
                            />
                            <span>
                              {s.roll} — {s.name}
                            </span>
                          </label>
                        ))}
                        {rosters[c.en] && rosters[c.en].length === 0 && <span>{t.promotion.noStudents}</span>}
                      </div>
                    </td>
                  </tr>
                );
              }
              return rows;
            })}
          </tbody>
        </table>
      </div>

      {data && data.classes.length > 0 && (
        <div className="promo-footer">
          <strong>{summaryText}</strong>
          <Button variant="emerald" solid disabled={busy || !year.trim()} onClick={() => setConfirm("run")}>
            {t.promotion.run}
          </Button>
        </div>
      )}

      <ConfirmModal
        open={confirm === "run"}
        title={tr("promotion.confirmTitle", { year: year.trim() })}
        message={tr("promotion.confirmMessage", { summary: summaryText })}
        confirmLabel={t.promotion.confirmYes}
        cancelLabel={t.promotion.cancel}
        onConfirm={run}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmModal
        open={confirm === "undo"}
        title={t.promotion.undoTitle}
        message={tr("promotion.undoMessage", { year: lastRun?.academicYear || "" })}
        confirmLabel={t.promotion.undoYes}
        cancelLabel={t.promotion.cancel}
        onConfirm={undo}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
