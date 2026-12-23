import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useAppSettings } from "../context/AppSettingsContext";
import { api } from "../lib/api";
import { fmt } from "../lib/fmt";
import type { Payment } from "../types";
import { Button } from "./ui/Button";

/** Fees that look taken twice (due already 0, or the same amount twice in a day): an admin accepts or cancels each. */
export function FlaggedPayments({ onResolved }: { onResolved: () => void }) {
  const { t } = useAppSettings();
  const { user } = useAuth();
  const canReview = user?.role === "Super Admin" || user?.role === "Admin";
  const [items, setItems] = useState<Payment[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!canReview) return;
    api.getFlaggedPayments().then(setItems).catch(() => {});
  }, [canReview]);

  const resolve = async (id: number, action: "confirm" | "void") => {
    setError("");
    try {
      await api.resolvePaymentFlag(id, action);
      setItems((prev) => prev.filter((p) => p.id !== id));
      onResolved();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.fees.resolveFailed);
    }
  };

  if (!canReview || items.length === 0) return null;
  return (
    <div className="alert alert--rose">
      <div className="sync-panel__title">
        {t.fees.flaggedPaymentsTitle} ({items.length})
      </div>
      <div className="sync-panel__hint">{t.fees.flaggedPaymentHint}</div>
      {items.map((p) => (
        <div key={p.id} className="row row--gap-8 row--wrap sync-panel__row">
          <strong>{p.student}</strong>
          <span className="table-pagination__info">
            {fmt(p.amount)} — {p.receipt} ({p.date})
          </span>
          {p.flagReason && <span className="table-pagination__info">{p.flagReason}</span>}
          <Button variant="teal" onClick={() => void resolve(p.id, "confirm")}>{t.fees.confirmFlag}</Button>
          <Button variant="rose" onClick={() => void resolve(p.id, "void")}>{t.fees.voidFlag}</Button>
        </div>
      ))}
      {error && <div>{error}</div>}
    </div>
  );
}
