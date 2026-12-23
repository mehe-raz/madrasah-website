import { useEffect, useState, type CSSProperties } from "react";
import { Badge } from "../components/Badge";
import { ReceiptModal } from "../components/ReceiptModal";
import { RecordCard, RecordCardList } from "../components/RecordCard";
import { SkeletonCardList, SkeletonTableRows } from "../components/Skeleton";
import { StatCard } from "../components/StatCard";
import { StudentPicker } from "../components/StudentPicker";
import { Button } from "../components/ui/Button";
import { useAppSettings, useLanguage } from "../context/AppSettingsContext";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { FlaggedPayments } from "../components/FlaggedPayments";
import { useChoice } from "../components/ChoiceDialog";
import { ConflictError, api } from "../lib/api";
import { classTreeLeafLabel } from "../lib/classTree";
import { todayInDhaka } from "../lib/dhakaDate";
import { fmt } from "../lib/fmt";
import { describeMismatch } from "../lib/syncPolicy";
import { useQueuedChanges } from "../hooks/useQueuedChanges";
import { QueuedBadge } from "../components/QueuedBadge";
import { getOutboxEntriesFor } from "../lib/offlineDb";
import { C } from "../theme/colors";
import type { IncomeEntry, Payment, Student } from "../types";

const METHODS = ["Cash", "bKash", "Nagad", "Bank"];

export function Income() {
  const { ask, dialog } = useChoice();
  const { t, classTree } = useAppSettings();
  const isMobile = useMediaQuery("(max-width: 768px)");
  const { tr } = useLanguage();
  const [reviewKey, setReviewKey] = useState(0);
  const [tab, setTab] = useState<"list" | "add" | "student">("list");
  const [entries, setEntries] = useState<IncomeEntry[]>([]);
  // Full, uncapped class list (server-side distinct query) for the class
  // filter — previously derived from a students fetch capped at 100 rows,
  // which could silently hide classes only used by later students.
  const [classes, setClasses] = useState<string[]>([]);
  const [selectedStudent, setSelectedStudent] = useState<Student | null>(null);
  const [filterCat, setFilterCat] = useState("All");
  const [page, setPage] = useState(1);
  const [pageSize] = useState(25);
  const [totalEntries, setTotalEntries] = useState(0);
  const [summaryTotal, setSummaryTotal] = useState(0);
  const [summaryByCategory, setSummaryByCategory] = useState<{ cat: string; total: number }[]>([]);
  const [showReceipt, setShowReceipt] = useState<Payment | null>(null);
  const [editRow, setEditRow] = useState<IncomeEntry | null>(null);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  // Fees for the chosen student that are still only on this phone.
  const [waitingFee, setWaitingFee] = useState(0);
  const pickStudent = async (s: Student) => {
    const queued = await getOutboxEntriesFor("/payments", "POST").catch(() => []);
    const waiting = queued.reduce((sum, e) => {
      const b = e.body as { studentId?: number; amount?: number };
      return b.studentId === s.id ? sum + Number(b.amount || 0) : sum;
    }, 0);
    setWaitingFee(waiting);
    setSelectedStudent(s);
    const due = Math.max(0, s.due - waiting);
    setStudentForm((f) => ({ ...f, studentId: s.id, amount: String(due > 0 ? due : waiting ? "" : s.fee) }));
  };
  const [loading, setLoading] = useState(true);
  // Phase 8D fee-due-reminder (manual/on-demand — see api.sendDueReminders).
  const [sendingReminders, setSendingReminders] = useState(false);

  const [form, setForm] = useState({
    category: "Donation",
    amount: "",
    note: "",
    method: "Cash",
    date: todayInDhaka(),
  });

  const [categories, setCategories] = useState<string[]>([]);
  const [catEdit, setCatEdit] = useState<string[]>([]);
  const [catDraft, setCatDraft] = useState("");
  const [showCategoryEditor, setShowCategoryEditor] = useState(false);

  const [studentForm, setStudentForm] = useState({
    className: "",
    studentId: 0,
    amount: "",
    method: "Cash",
  });

  const load = async () => {
    setLoading(true);
    try {
      const [summary, pageData, categoryData, classesData] = await Promise.all([
        api.getIncomeSummary(),
        api.getIncomePage({ page, limit: pageSize, category: filterCat !== "All" ? filterCat : undefined }),
        api.getIncomeCategories(),
        api.getClasses(),
      ]);

      setSummaryTotal(Number(summary?.total) || 0);
      setSummaryByCategory(Array.isArray(summary?.byCategory) ? summary.byCategory : []);
      setEntries(Array.isArray(pageData?.items) ? pageData.items : []);
      setTotalEntries(Number(pageData?.total) || 0);

      const safeCategories = Array.isArray(categoryData) ? categoryData : [];
      setCategories(safeCategories);
      setCatEdit(safeCategories);
      if (safeCategories.length) {
        setForm((f) => (safeCategories.includes(f.category) ? f : { ...f, category: safeCategories.find((x) => x !== "Student Fee") || safeCategories[0] }));
      }

      const safeClasses = Array.isArray(classesData) ? classesData : [];
      setClasses(safeClasses);
      if (safeClasses.length) {
        setStudentForm((f) => (f.className ? f : { ...f, className: safeClasses[0] }));
      }
    } catch (err) {
      console.error("Failed to load income screen", err);
      setSummaryTotal(0);
      setSummaryByCategory([]);
      setEntries([]);
      setTotalEntries(0);
      setCategories([]);
      setCatEdit([]);
      setClasses([]);
    } finally {
      setLoading(false);
    }
  };

  const saveCategories = async () => {
    try {
      const saved = await api.saveIncomeCategories(catEdit);
      setCategories(saved);
      setCatEdit(saved);
      setMsg(t.income.categoriesSaved);
      if (!saved.includes(form.category)) setForm((f) => ({ ...f, category: saved.find((x) => x !== "Student Fee") || saved[0] }));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t.income.categorySaveFailed);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() intentionally sets loading=true immediately so the table shows a spinner right away; the rest of its state updates land after the request resolves
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load is a plain (non-memoized) function redefined every render; only page/filterCat should trigger a refetch, not every render
  }, [page, filterCat]);

  const { changes, withChanges, refresh } = useQueuedChanges("income", () => void load());
  const rows = entries.map(withChanges);

  const totalIncome = summaryTotal;
  const byCategory = summaryByCategory.length ? summaryByCategory : categories.map((cat) => ({
    cat,
    total: 0,
  }));

  const handleAdd = async () => {
    const amount = Number(form.amount);
    if (!amount) {
      setMsg(t.income.amountRequired);
      return;
    }
    if (!Number.isInteger(amount)) {
      setMsg("পরিমাণ পূর্ণ সংখ্যা হতে হবে (দশমিক ছাড়া)");
      return;
    }
    setSaving(true);
    setMsg("");
    try {
      const result = await api.createIncomeOrQueue({
        category: form.category,
        amount,
        note: form.note,
        method: form.method,
        date: form.date,
      });
      const entry = result.data;
      const emptyForm = { category: categories.find((x) => x !== "Student Fee") || "Donation", amount: "", note: "", method: "Cash", date: todayInDhaka() };
      if (!entry) {
        // Saved on this phone; a receipt exists only after the server has it.
        setForm(emptyForm);
        setTab("list");
        setMsg(t.offline.queuedForSync);
        return;
      }
      setShowReceipt({
        id: entry.id,
        student: entry.note || entry.category,
        roll: "-",
        category: entry.category,
        amount: entry.amount,
        date: entry.date,
        receipt: entry.receipt,
        method: entry.method,
        status: entry.status,
      });
      setForm(emptyForm);
      setTab("list");
      setMsg(t.income.incomeSaved);
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t.income.incomeSaveFailed);
    } finally {
      setSaving(false);
    }
  };

  const handleStudentFee = async () => {
    const amount = Number(studentForm.amount);
    const student = selectedStudent;
    if (!student || !amount) {
      setMsg(t.income.studentAmountRequired);
      return;
    }
    if (!Number.isInteger(amount)) {
      setMsg("পরিমাণ পূর্ণ সংখ্যা হতে হবে (দশমিক ছাড়া)");
      return;
    }
    // More than the known due: usually a second collection or a wrong amount.
    const due = Math.max(0, student.due - waitingFee);
    if (amount > due && !confirm(tr("income.feeOverDue", { due: fmt(due), amount: fmt(amount) }))) return;
    setSaving(true);
    setMsg("");
    try {
      // /payments, not /income: it can be queued offline, and a fee for a due
      // that is already 0 goes to the admin's review list instead of being lost.
      const fee = { studentId: student.id, amount, method: studentForm.method };
      let saved;
      try {
        saved = await api.createPaymentOrQueue(fee);
      } catch (e) {
        if (!(e instanceof ConflictError) || e.code !== "duplicate_payment") throw e;
        // The same amount was taken from this student today, maybe by someone else.
        const separate = await ask({
          title: t.duplicates.feeTitle,
          message: [`${student.name}: ${e.message}।`, e.by && t.duplicates.by.replace("{name}", e.by), t.duplicates.feeAsk].filter(Boolean).join(" "),
          yes: t.duplicates.feeYes,
          no: t.duplicates.feeNo,
        });
        if (!separate) {
          setMsg(t.duplicates.feeSkipped);
          return;
        }
        saved = await api.createPaymentOrQueue({ ...fee, confirmDuplicate: true });
      }
      const { data: entry } = saved;
      setStudentForm({ ...studentForm, studentId: 0, amount: "" });
      setSelectedStudent(null);
      setWaitingFee(0);
      if (!entry) {
        setMsg(t.offline.queuedForSync);
        return;
      }
      if (entry.status === "Flagged") {
        setMsg(t.income.feeFlagged);
        setReviewKey((k) => k + 1);
        return;
      }
      setShowReceipt({
        id: entry.id,
        student: student.name,
        roll: student.roll,
        amount,
        date: entry.date,
        receipt: entry.receipt,
        method: studentForm.method,
        status: "Completed",
        category: "Student Fee",
      });
      setMsg(t.income.studentFeeSaved);
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : t.income.studentFeeSaveFailed);
    } finally {
      setSaving(false);
    }
  };

  // null = someone else changed the entry, and theirs stays.
  const orAsk = async <T,>(send: (keepMine: boolean) => Promise<T>): Promise<T | null> => {
    try {
      return await send(false);
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
      const mine = await ask({
        title: t.duplicates.differTitle,
        message: [t.duplicates.editDiffer, e.by && t.duplicates.by.replace("{name}", e.by)].filter(Boolean).join(" "),
        lines: e.mismatches.map((m) => describeMismatch(m, t.duplicates)),
        yes: t.duplicates.keepMine,
        no: t.duplicates.keepTheirs,
      });
      return mine ? send(true) : null;
    }
  };

  const handleUpdate = async () => {
    const original = editRow && entries.find((e) => e.id === editRow.id);
    if (!editRow || !original) return;
    if (!Number.isInteger(editRow.amount) || editRow.amount <= 0 || !editRow.date) {
      alert(t.income.amountRequired);
      return;
    }
    setSaving(true);
    setMsg("");
    try {
      const { category, amount, note, method, date } = editRow;
      const next = { category, amount, note, method, date };
      const result = await orAsk((mine) => api.updateIncomeOrQueue(original, withChanges(original), next, mine));
      setEditRow(null);
      await refresh();
      if (result?.queued) setMsg(t.offline.queuedForSync);
      else void load();
    } catch (e) {
      alert(e instanceof Error ? e.message : t.income.incomeSaveFailed);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (row: IncomeEntry) => {
    if (!confirm(t.income.deleteConfirm)) return;
    setMsg("");
    try {
      const result = await orAsk((mine) => api.deleteIncomeOrQueue(row, mine));
      await refresh();
      if (result?.queued) {
        setMsg(t.offline.queuedForSync);
        return;
      }
      if (result?.data?.pendingApproval) alert(t.expenses.deleteApprovalSent);
      void load();
    } catch (e) {
      alert(e instanceof Error ? e.message : t.common.requestFailed);
    }
  };

  // Phase 8D fee-due-reminder: manual/on-demand SMS to every guardian whose
  // student currently has due > 0. Best-effort on the server (never fails
  // per-student — no phone on file, plan/wallet not SMS-enabled, provider
  // error all just count as "not sent"), so this only needs to show the
  // returned summary, not handle a partial-failure case.
  const handleSendDueReminders = async () => {
    if (!confirm("সব বকেয়া শিক্ষার্থীর গার্ডিয়ানকে SMS reminder পাঠাবেন?")) return;
    setSendingReminders(true);
    setMsg("");
    try {
      const result = await api.sendDueReminders();
      setMsg(
        `বকেয়া শিক্ষার্থী ${result.totalDue} জন — ${result.sent} জন গার্ডিয়ানকে SMS পাঠানো হয়েছে` +
          (result.noPhone ? `, ${result.noPhone} জনের ফোন নম্বর নেই` : "") +
          (result.notSent ? `, ${result.notSent} জন পাঠানো যায়নি (প্ল্যান/ব্যালেন্স)` : "")
      );
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Reminder send failed");
    } finally {
      setSendingReminders(false);
    }
  };

  const openReceipt = (e: IncomeEntry) => {
    setShowReceipt({
      id: e.id,
      student: e.student || e.note || e.category,
      roll: e.roll || "-",
      category: e.category,
      amount: e.amount,
      date: e.date,
      receipt: e.receipt,
      method: e.method,
      status: e.status,
    });
  };
  return (
    <div>
      {dialog}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 20 }}>
        <h2 style={{ fontSize: 22, fontWeight: 700, color: C.text, margin: 0 }}>{t.income.title}</h2>
        <Button variant="amber" disabled={sendingReminders} onClick={handleSendDueReminders}>
          {sendingReminders ? t.income.sendingReminders : t.income.sendDueReminders}
        </Button>
      </div>
      {msg && <p style={{ color: msg.toLowerCase().includes("fail") || msg.toLowerCase().includes("invalid") || msg.includes("ব্যর্থ") || msg.includes("আবশ্যক") ? C.rose : C.teal, fontSize: 13, marginTop: -8, marginBottom: 12 }}>{msg}</p>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12, marginBottom: 20 }}>
        <StatCard label={t.income.total} value={fmt(totalIncome)} icon="income" color={C.emerald} />
        {byCategory.filter((b) => b.total > 0).slice(0, 3).map((b) => (
          <StatCard key={b.cat} label={t.income.categoryNames[b.cat] || b.cat} value={fmt(b.total)} icon="clipboard" color={C.teal} />
        ))}
      </div>

      <FlaggedPayments key={reviewKey} onResolved={() => void load()} />

      <div style={{ display: "flex", gap: 4, background: C.slateL, borderRadius: 10, padding: 4, marginBottom: 16, flexWrap: "wrap", width: "fit-content" }}>
        {(["list", "add", "student"] as const).map((id) => (
          <button key={id} type="button" onClick={() => setTab(id)} style={{ padding: "7px 16px", borderRadius: 8, border: "none", cursor: "pointer", fontSize: 13, fontWeight: tab === id ? 600 : 400, background: tab === id ? C.card : "transparent", color: tab === id ? C.text : C.muted }}>
            {id === "list" ? t.income.allEntries : id === "add" ? t.income.addIncome : t.income.studentFee}
          </button>
        ))}
      </div>

      {tab === "list" && (
        <>
          <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            {["All", ...categories].map((c) => (
              <button key={c} type="button" onClick={() => { setFilterCat(c); setPage(1); }} style={{ border: `1px solid ${filterCat === c ? C.teal : C.border}`, background: filterCat === c ? C.tealL : C.card, color: filterCat === c ? C.tealD : C.muted, borderRadius: 8, padding: "6px 12px", fontSize: 12, cursor: "pointer" }}>
                {c === "All" ? t.common.all : t.income.categoryNames[c] || c}
              </button>
            ))}
          </div>
          {isMobile ? (
            loading && entries.length === 0 ? (
              <SkeletonCardList count={4} lines={3} />
            ) : (
            <RecordCardList>
              {rows.map((e) => (
                <RecordCard
                  key={e.id}
                  title={<Badge label={t.income.categoryNames[e.category] || e.category} color={C.emerald} />}
                  subtitle={<span style={{ fontFamily: "monospace", color: C.teal, fontWeight: 600 }}>{e.receipt} <QueuedBadge change={changes.get(e.id)} /></span>}
                  headerRight={<div style={{ fontWeight: 700, color: C.emerald, fontSize: 15 }}>{fmt(e.amount)}</div>}
                  fields={[
                    { label: t.common.date, value: e.date },
                    { label: t.common.method, value: t.income.methodNames[e.method] || e.method },
                    { label: t.common.note, value: e.note || "—", fullWidth: true },
                  ]}
                  actions={
                    <>
                      <button type="button" onClick={() => openReceipt(e)} style={{ flex: 1, background: C.tealL, color: C.tealD, border: "none", borderRadius: 6, padding: "8px 8px", fontSize: 12, cursor: "pointer" }}>{t.common.receipt}</button>
                      {!changes.get(e.id)?.deleted && <>
                      <button type="button" onClick={() => setEditRow({ ...e })} style={{ flex: 1, background: C.amberL, color: C.amberD, border: "none", borderRadius: 6, padding: "8px 8px", fontSize: 12, cursor: "pointer" }}>{t.common.edit}</button>
                      <button type="button" onClick={() => handleDelete(entries.find((r) => r.id === e.id) ?? e)} style={{ flex: 1, background: C.roseL, color: C.rose, border: "none", borderRadius: 6, padding: "8px 8px", fontSize: 12, cursor: "pointer" }}>{t.common.delete}</button>
                      </>}
                    </>
                  }
                />
              ))}
              {!entries.length && (
                <div style={{ background: C.card, borderRadius: 12, border: `1px solid ${C.border}`, padding: 20, textAlign: "center", color: C.muted, fontSize: 13 }}>{t.common.noEntries}</div>
              )}
            </RecordCardList>
            )
          ) : (
          <div className="table-wrap" style={{ background: C.card, borderRadius: 12, border: `1px solid ${C.border}`, overflow: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, minWidth: 640 }}>
              <thead>
                <tr style={{ background: C.slateL }}>
                  {[t.common.receipt, t.common.category, t.common.amount, t.common.date, t.common.method, t.common.note, ""].map((h) => (
                    <th key={h} style={{ padding: "10px 14px", textAlign: "left", color: C.muted, fontWeight: 600, fontSize: 12, borderBottom: `1px solid ${C.border}` }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading && entries.length === 0 && <SkeletonTableRows rows={6} columns={7} />}
                {rows.map((e, i) => (
                  <tr key={e.id} style={{ borderBottom: `1px solid ${C.border}`, background: i % 2 === 0 ? C.card : "var(--row-alt)" }}>
                    <td style={{ padding: "10px 14px", fontFamily: "monospace", color: C.teal, fontWeight: 600 }}>{e.receipt} <QueuedBadge change={changes.get(e.id)} /></td>
                    <td style={{ padding: "10px 14px" }}><Badge label={t.income.categoryNames[e.category] || e.category} color={C.emerald} /></td>
                    <td style={{ padding: "10px 14px", fontWeight: 700, color: C.emerald }}>{fmt(e.amount)}</td>
                    <td style={{ padding: "10px 14px", color: C.muted }}>{e.date}</td>
                    <td style={{ padding: "10px 14px" }}>{t.income.methodNames[e.method] || e.method}</td>
                    <td style={{ padding: "10px 14px", color: C.muted }}>{e.note || "—"}</td>
                    <td style={{ padding: "10px 14px", whiteSpace: "nowrap" }}>
                      <button type="button" onClick={() => openReceipt(e)} style={{ background: C.tealL, color: C.tealD, border: "none", borderRadius: 6, padding: "4px 8px", fontSize: 11, cursor: "pointer", marginRight: 4 }}>{t.common.receipt}</button>
                      {!changes.get(e.id)?.deleted && <>
                      <button type="button" onClick={() => setEditRow({ ...e })} style={{ background: C.amberL, color: C.amberD, border: "none", borderRadius: 6, padding: "4px 8px", fontSize: 11, cursor: "pointer", marginRight: 4 }}>{t.common.edit}</button>
                      <button type="button" onClick={() => handleDelete(entries.find((r) => r.id === e.id) ?? e)} style={{ background: C.roseL, color: C.rose, border: "none", borderRadius: 6, padding: "4px 8px", fontSize: 11, cursor: "pointer" }}>{t.common.delete}</button>
                      </>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 12, flexWrap: "wrap" }}>
            <div style={{ color: C.muted, fontSize: 12 }}>{tr("common.showingOf", { shown: entries.length, total: totalEntries })}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} style={{ border: `1px solid ${C.border}`, background: C.card, color: page <= 1 ? C.muted : C.text, borderRadius: 6, padding: "6px 10px", cursor: page <= 1 ? "not-allowed" : "pointer", fontSize: 12 }}>{t.common.prev}</button>
              <span style={{ color: C.muted, fontSize: 12 }}>{page} / {Math.max(1, Math.ceil(totalEntries / pageSize))}</span>
              <button type="button" onClick={() => setPage((p) => p + 1)} disabled={page >= Math.max(1, Math.ceil(totalEntries / pageSize))} style={{ border: `1px solid ${C.border}`, background: C.card, color: page >= Math.max(1, Math.ceil(totalEntries / pageSize)) ? C.muted : C.text, borderRadius: 6, padding: "6px 10px", cursor: page >= Math.max(1, Math.ceil(totalEntries / pageSize)) ? "not-allowed" : "pointer", fontSize: 12 }}>{t.common.next}</button>
            </div>
          </div>
        </>
      )}

      {tab === "add" && (
        <div style={{ maxWidth: 520, background: C.card, borderRadius: 12, border: `1px solid ${C.border}`, padding: 24 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16 }}>
            <h3 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>{t.income.addByCategory}</h3>
            <button type="button" onClick={() => setShowCategoryEditor((v) => !v)} title={t.income.editCategories} aria-label={t.income.editCategories} style={{ width: 34, height: 34, border: `1px solid ${C.border}`, borderRadius: 8, background: C.card, color: C.text, cursor: "pointer", fontSize: 18, lineHeight: 1 }}>...</button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8, marginBottom: 16 }}>
            {categories.filter((c) => c !== "Student Fee").map((cat) => (
              <button key={cat} type="button" onClick={() => setForm({ ...form, category: cat })} style={{ border: `2px solid ${form.category === cat ? C.teal : C.border}`, background: form.category === cat ? C.tealL : C.card, color: form.category === cat ? C.tealD : C.text, borderRadius: 8, padding: "10px", cursor: "pointer", fontSize: 12, fontWeight: form.category === cat ? 700 : 400 }}>
                {t.income.categoryNames[cat] || cat}
              </button>
            ))}
          </div>
          {showCategoryEditor && (
          <div style={{ marginBottom: 16, padding: 12, background: C.slateL, borderRadius: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>{t.income.editCategories}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
              {catEdit.map((cat, i) => (
                <input key={i} value={cat} onChange={(e) => setCatEdit(catEdit.map((c, j) => (j === i ? e.target.value : c)))} style={{ border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 8px", fontSize: 12, minWidth: 100 }} />
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input value={catDraft} onChange={(e) => setCatDraft(e.target.value)} placeholder={t.income.newCategory} style={{ flex: 1, minWidth: 120, border: `1px solid ${C.border}`, borderRadius: 6, padding: "6px 8px", fontSize: 12 }} />
              <button type="button" onClick={() => { if (catDraft.trim()) { setCatEdit([...catEdit, catDraft.trim()]); setCatDraft(""); } }} style={{ background: C.teal, color: "#fff", border: "none", borderRadius: 6, padding: "6px 12px", fontSize: 12, cursor: "pointer" }}>+ {t.common.add}</button>
              <button type="button" onClick={saveCategories} style={{ background: C.emerald, color: "#fff", border: "none", borderRadius: 6, padding: "6px 12px", fontSize: 12, cursor: "pointer" }}>{t.income.saveCategories}</button>
            </div>
          </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <input type="number" step="1" min="1" placeholder={t.income.amountBdt} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} style={fieldStyle} />
            <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} style={fieldStyle} />
            <input placeholder={t.common.note} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} style={fieldStyle} />
            <select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })} style={fieldStyle}>
              {METHODS.map((m) => <option key={m} value={m}>{t.income.methodNames[m] || m}</option>)}
            </select>
            <button type="button" disabled={saving} onClick={handleAdd} style={{ background: C.emerald, color: "#fff", border: "none", borderRadius: 8, padding: "11px", fontWeight: 700, cursor: saving ? "wait" : "pointer", opacity: saving ? 0.75 : 1 }}>{saving ? t.common.saving : t.common.save}</button>
          </div>
        </div>
      )}

      {tab === "student" && (
        <div style={{ maxWidth: 480, background: C.card, borderRadius: 12, border: `1px solid ${C.border}`, padding: 24 }}>
          <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>{t.income.collectStudentFee}</h3>
          <label style={{ fontSize: 12, color: C.muted }}>{t.income.class}</label>
          <select
            value={studentForm.className}
            onChange={(e) => {
              const cls = e.target.value;
              setSelectedStudent(null);
              setStudentForm({ ...studentForm, className: cls, studentId: 0, amount: "" });
            }}
            style={{ ...fieldStyle, marginBottom: 12 }}
          >
            {classes.map((c) => (
              <option key={c} value={c}>{classTreeLeafLabel(classTree, c)}</option>
            ))}
          </select>
          <label style={{ fontSize: 12, color: C.muted }}>{t.income.student}</label>
          <div style={{ marginBottom: 12 }}>
            <StudentPicker
              value={selectedStudent}
              classFilter={studentForm.className || undefined}
              onSelect={(s) => void pickStudent(s)}
            />
          </div>
          {selectedStudent && (
            <div className={`alert ${waitingFee > 0 ? "alert--amber" : "alert--sky"}`}>
              {t.fees.currentDue}: {fmt(Math.max(0, selectedStudent.due - waitingFee))}
              {waitingFee > 0 && <div>{tr("income.feeWaiting", { amount: fmt(waitingFee) })}</div>}
            </div>
          )}
          <label style={{ fontSize: 12, color: C.muted }}>{t.common.amount}</label>
          <input type="number" step="1" min="1" placeholder={t.common.amount} value={studentForm.amount} onChange={(e) => setStudentForm({ ...studentForm, amount: e.target.value })} style={{ ...fieldStyle, marginBottom: 12 }} />
          <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            {METHODS.map((m) => (
              <button key={m} type="button" onClick={() => setStudentForm({ ...studentForm, method: m })} style={{ flex: 1, minWidth: 70, border: `1px solid ${studentForm.method === m ? C.teal : C.border}`, borderRadius: 8, padding: 8, background: studentForm.method === m ? C.tealL : C.card, color: studentForm.method === m ? C.tealD : C.text, cursor: "pointer", fontSize: 12 }}>
                {t.income.methodNames[m] || m}
              </button>
            ))}
          </div>
          <button type="button" disabled={saving} onClick={handleStudentFee} style={{ width: "100%", background: C.teal, color: "#fff", border: "none", borderRadius: 8, padding: "11px", fontWeight: 700, cursor: saving ? "wait" : "pointer", opacity: saving ? 0.75 : 1 }}>
            {saving ? t.common.saving : t.income.collectCreateReceipt}
          </button>
        </div>
      )}

      {editRow && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={() => setEditRow(null)}>
          <div style={{ background: C.card, borderRadius: 12, padding: 24, width: 400, maxWidth: "100%" }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginBottom: 12 }}>{t.income.editIncome}</h3>
            <select value={editRow.category} onChange={(e) => setEditRow({ ...editRow, category: e.target.value })} style={{ ...fieldStyle, marginBottom: 8 }}>
              {categories.map((c) => <option key={c} value={c}>{t.income.categoryNames[c] || c}</option>)}
            </select>
            <input type="number" value={editRow.amount} onChange={(e) => setEditRow({ ...editRow, amount: +e.target.value })} style={{ ...fieldStyle, marginBottom: 8 }} />
            <input value={editRow.note} onChange={(e) => setEditRow({ ...editRow, note: e.target.value })} style={{ ...fieldStyle, marginBottom: 8 }} />
            <input type="date" value={editRow.date} onChange={(e) => setEditRow({ ...editRow, date: e.target.value })} style={{ ...fieldStyle, marginBottom: 12 }} />
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" disabled={saving} onClick={handleUpdate} style={{ flex: 1, background: C.emerald, color: "#fff", border: "none", borderRadius: 8, padding: 10, cursor: "pointer" }}>{t.common.save}</button>
              <button type="button" onClick={() => setEditRow(null)} style={{ flex: 1, background: C.slateL, border: "none", borderRadius: 8, padding: 10, cursor: "pointer" }}>{t.common.cancel}</button>
            </div>
          </div>
        </div>
      )}

      {showReceipt && <ReceiptModal payment={showReceipt} onClose={() => setShowReceipt(null)} />}
    </div>
  );
}

const fieldStyle: CSSProperties = {
  width: "100%",
  border: `1px solid ${C.border}`,
  borderRadius: 8,
  padding: "9px 12px",
  fontSize: 14,
  boxSizing: "border-box",
  background: C.card,
  color: C.text,
};





