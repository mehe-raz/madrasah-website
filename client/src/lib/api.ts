import type {
  PromotionClassStudent,
  PromotionPreview,
  AdmissionApplication,
  AdmissionApplicationInput,
  AttendanceDevice,
  DeviceCommandRow,
  AttendanceDeviceCreateResponse,
  AttendanceDeviceLatestScanResponse,
  MachineRecent,
  MachineTest,
  NearbyMachines,
  AttendanceDeviceProtocol,
  AttendanceDeviceSecretResponse,
  AttendanceResponse,
  AuditLog,
  AuditLogMeta,
  AuthUser,
  BackupConfig,
  BackupStatus,
  BangladeshLocationsData,
  ClassOption,
  ClassPost,
  ClassTreeNode,
  DashboardData,
  DeleteRequest,
  Expense,
  GoogleDriveFile,
  GoogleDriveSlot,
  GoogleDriveStatus,
  GuardianAttendanceResponse,
  GuardianChild,
  GuardianDashboardData,
  GuardianMessage,
  GuardianReminder,
  GuardianUser,
  IncomeEntry,
  IncomeSummary,
  InstitutionBillingStatus,
  KioskLatestPunchResponse,
  Notification,
  PaginatedResult,
  Payment,
  PrayerTimesData,
  RecycleBinEntityType,
  RecycleBinList,
  RecycleBinRestoreResult,
  SupportCategory,
  SupportThread,
  SupportThreadDetail,
  PublicResult,
  PublicSettings,
  ResultStudentOption,
  AdmitCardStudent,
  ExamCoverStudent,
  ResultSubjectBatchResponse,
  ResultSubjectMark,
  Settings,
  Shift,
  ClassShiftAssignment,
  GateAccessRow,
  GateLeavePass,
  GateMode,
  GateRules,
  GateSchedule,
  GateState,
  GateStatus,
  SiteContent,
  Staff,
  StaffAttendanceResponse,
  BkashCheckoutStart,
  OwnSmsGatewayStatus,
  PaymentGatewayStatus,
  SmsNotificationPrefs,
  SmsBroadcastResult,
  SmsContact,
  SmsBroadcastStudent,
  SmsWallet,
  Student,
  StudentResult,
  User,
  CameraBridge,
  CameraBridgeCreateResponse,
  CameraBridgeRegenResponse,
  Camera,
  AlarmSound,
  CameraAlarm,
  CameraAlarmInput,
  CameraDirection,
  CameraEvent,
  CameraQuality,
  ImouAccount,
  ImouDevice,
  ImouUsage,
} from "../types";
import { cacheGetResponse, getCachedGetResponse } from "./offlineCache";
import { enqueueOutboxEntry, findPendingEntries, getOutboxEntriesFor, removeOutboxEntry, removeSupersededEntries } from "./offlineDb";
import { isServerDown, noteDataChanged } from "./offlineFallback";
import { noteFreshRead, noteStaleRead } from "./staleData";
import { todayInDhaka } from "./dhakaDate";
import { deleteAfterEdit, deleteBody, diffForEdit, mergeQueued, mismatchesIn, sortOldestFirst, type Mismatch } from "./syncPolicy";

const API = import.meta.env.VITE_API_URL || "/api";

// Defense-in-depth CSRF protection (double-submit cookie) — see
// server/src/middleware/csrf.js. The server sets a readable `csrfToken`
// cookie on every response; we just echo its current value back as a
// header on every request that carries the auth cookie. A cross-site
// attacker can trigger the request but, per same-origin policy, can't read
// this cookie to forge a matching header.
function readCsrfToken(): string | null {
  const match = document.cookie.match(/(?:^|; )csrfToken=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

// Phase 0 of the offline-first work: every mutating request now carries a
// client-generated id, whether or not the offline queue (a later phase)
// ever touches it. The server's idempotency middleware
// (server/src/middleware/idempotency.js) uses this to recognize "this exact
// request was already processed" if a flaky connection causes a retry — so
// wiring it in now, before any form actually queues offline, means later
// phases only have to add the enqueue call, not touch this plumbing.
function generateClientRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// Thrown only when fetch() itself failed to complete a round trip (offline,
// DNS failure, connection refused) — never for an HTTP error response that
// did reach the server. requestOrQueue() below relies on this distinction
// to decide whether a failed mutation is safe to queue for later retry: an
// HTTP 400/403/etc is a definitive answer already, so queuing it would just
// fail again identically once synced.
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "NetworkError";
  }
}

/** 409: the server has the same thing already, or something else than what was on screen. Nothing was saved. */
export class ConflictError extends Error {
  readonly code?: string;
  readonly mismatches: Mismatch[];
  /** Who saved the other one, when known. */
  readonly by: string;
  /** Students that look like the one being admitted. */
  readonly matches: { id: number; name: string; roll: string; class: string; fatherName: string }[];
  constructor(body: { error?: string; code?: string; by?: string; matches?: ConflictError["matches"] }) {
    super(body.error || "HTTP 409");
    this.name = "ConflictError";
    this.code = body.code;
    this.mismatches = mismatchesIn(body);
    this.by = body.by || "";
    this.matches = body.matches ?? [];
  }
}

/** A save on a very weak signal waits this long, then goes to the outbox (same request id). */
const SAVE_TIMEOUT_MS = 25_000;
/** A screen waits this long for the server before showing the saved copy, if there is one. */
const READ_PATIENCE_MS = 12_000;

/** GETs go through here: a slow server must not leave a screen empty when the phone has the data. */
async function request<T>(path: string, options?: RequestInit & { clientRequestId?: string }): Promise<T> {
  const method = (options?.method || "GET").toUpperCase();
  if (method !== "GET") return send<T>(path, options);
  const live = send<T>(path, options);
  let timer: number | undefined;
  const saved = new Promise<T>((resolve) => {
    timer = window.setTimeout(async () => {
      const cached = await getCachedGetResponse<T>(path).catch(() => undefined);
      if (!cached) return; // nothing saved: keep waiting for the server
      noteStaleRead(path, cached.cachedAt);
      resolve(cached.value);
    }, READ_PATIENCE_MS);
  });
  try {
    return await Promise.race([live, saved]);
  } finally {
    window.clearTimeout(timer);
    live.catch(() => {}); // a late failure after the saved copy was shown
  }
}

async function send<T>(path: string, options?: RequestInit & { clientRequestId?: string }): Promise<T> {
  // Pulled out separately (rather than left inside the spread below) so a
  // caller-supplied id — used by requestOrQueue() to keep the SAME id
  // between the live attempt and the outbox entry — always wins, and so it
  // never leaks into the native fetch() call as a stray RequestInit key.
  const { clientRequestId: explicitClientRequestId, ...fetchOptions } = options ?? {};
  const csrfToken = readCsrfToken();
  const method = (fetchOptions.method || "GET").toUpperCase();
  const isMutation = method !== "GET" && method !== "HEAD";

  // No usable answer from the server (no connection, or the hosting layer
  // says it is down): reads use the saved copy, saves can be queued.
  const unreachable = async (cause: unknown): Promise<T> => {
    if (!isMutation) {
      const cached = await getCachedGetResponse<T>(path);
      if (cached) {
        // So the status bar can say how old what is on screen is.
        noteStaleRead(path, cached.cachedAt);
        return cached.value;
      }
    }
    throw new NetworkError(cause);
  };

  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      ...fetchOptions,
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
        ...(isMutation ? { "X-Client-Request-Id": explicitClientRequestId ?? generateClientRequestId() } : {}),
        ...fetchOptions.headers,
      },
    });
  } catch (networkError) {
    // fetch() itself throwing (as opposed to resolving with a non-ok
    // status) means there was no round trip at all — offline, DNS failure,
    // connection refused. A real error answer from our server is never masked
    // by saved data (see the res.ok check below).
    return unreachable(networkError);
  }

  if (res.status === 401) {
    throw new Error("UNAUTHORIZED");
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    if (isServerDown(res.status, err.error)) return unreachable(new Error(`HTTP ${res.status}`));
    if (res.status === 409 && (err.conflicts || err.code)) throw new ConflictError(err);
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  let data: T;
  try {
    data = (await res.json()) as T;
  } catch (e) {
    // The connection broke halfway through the answer. A resend is safe: same request id.
    return unreachable(e);
  }
  if (isMutation) noteDataChanged(path);
  else {
    // Fire-and-forget: caching is a courtesy for the next offline visit,
    // never something the current request should wait on or fail over.
    cacheGetResponse(path, data).catch(() => {});
    noteFreshRead(path);
  }
  return data;
}

export interface QueuedResult<T> {
  /** null when queued — nothing came back from the server yet. */
  data: T | null;
  /** true if this was saved to the offline outbox instead of reaching the
   *  server; the caller (see modules/Attendance.tsx) should show a "pending
   *  sync" state rather than treating it as a normal success. */
  queued: boolean;
}

/**
 * Offline-first Phase 3: for mutations where losing connectivity mid-submit
 * shouldn't be a hard failure — currently only attendance, since its
 * ON CONFLICT upsert makes a retried save safe to resend as-is (see
 * server/src/routes/attendance.js). Admission and payment forms still call
 * `request()` directly and fail normally offline; they need their own
 * conflict-handling (temporary numbers, 409 review flagging — Phases 4/5)
 * before it's safe to queue them the same way.
 *
 * The SAME clientRequestId is used for the live attempt and, if that fails
 * with a NetworkError, the outbox entry — so when offlineSync.ts resends it
 * later, the server's idempotency middleware recognizes it as the same
 * request rather than creating a duplicate, even if the live attempt had
 * actually reached the server before the connection dropped.
 */
// Phase 6 kill-switch: set VITE_OFFLINE_QUEUE_ENABLED=false (and redeploy)
// to instantly revert every screen that calls requestOrQueue back to
// "fails normally when offline, nothing queues" — the pre-Phase-3
// behavior — without a code change. Meant for the staged rollout in
// docs/OFFLINE_FIRST_TESTING.md: if the sync/flag mechanism itself turns
// out to have a problem, this is the fast rollback lever while a real fix
// is prepared.
const OFFLINE_QUEUE_ENABLED = import.meta.env.VITE_OFFLINE_QUEUE_ENABLED !== "false";

// queuedBody: what to store if there is no connection, when it must say more
// than the live request (e.g. the day an expense was entered).
async function requestOrQueue<T>(
  path: string,
  method: string,
  body: unknown,
  queuedBody: unknown = body
): Promise<QueuedResult<T>> {
  const clientRequestId = generateClientRequestId();
  const startedAt = new Date().toISOString();
  try {
    const data = await request<T>(path, {
      method,
      body: JSON.stringify(body),
      clientRequestId,
      signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
    });
    // A sheet saved live replaces any older queued copy of it.
    await removeSupersededEntries(path, body, startedAt).catch(() => {});
    if (method === "DELETE") await dropUnsentEdits(path).catch(() => {});
    return { data, queued: false };
  } catch (e) {
    if (!(e instanceof NetworkError)) throw e;
    if (!OFFLINE_QUEUE_ENABLED) throw e;
    let stored = queuedBody;
    if (method === "DELETE") {
      const edit = sortOldestFirst(await findPendingEntries(path, "PATCH").catch(() => []))[0];
      if (edit) stored = deleteAfterEdit(edit.body, stored);
    }
    // A second offline save of the same thing joins the unsent first one.
    const joined: string[] = [];
    for (const earlier of sortOldestFirst(await findPendingEntries(path, method).catch(() => []))) {
      const merged = mergeQueued(path, method, earlier.body, stored);
      if (!merged) continue;
      stored = merged;
      joined.push(earlier.clientRequestId);
    }
    await enqueueOutboxEntry({ clientRequestId, path, method, body: stored });
    for (const id of joined) await removeOutboxEntry(id);
    if (method === "DELETE") await dropUnsentEdits(path);
    return { data: null, queued: true };
  }
}

/** The entry is being deleted: edits of it that were never sent have no use any more. */
async function dropUnsentEdits(path: string): Promise<void> {
  for (const e of await getOutboxEntriesFor(path, "PATCH")) {
    if (e.status !== "syncing") await removeOutboxEntry(e.clientRequestId);
  }
}

type Deleted = { ok: boolean; pendingApproval?: boolean; request?: DeleteRequest };

type StaffCreateBody = { name: string; phone?: string; designation: string; class?: string; joiningDate?: string; note?: string; userId?: number | null; fingerprintId?: string; cardUid?: string; shiftId?: number | null };
type StaffUpdateBody = Partial<{ name: string; phone: string; designation: string; class: string; joiningDate: string; note: string; userId: number | null; status: "Active" | "Inactive"; fingerprintId: string; cardUid: string; shiftId: number | null }>;
type ClassPostBody = {
    type: ClassPost["type"];
    class: string;
    title: string;
    body?: string;
    // Multi-target audience (ad-hoc, docs/CURRENT_TASK.md) — Admin/Super
    // Admin only; ClassPosts.tsx only ever sends these when the signed-in
    // user can access the extended checkbox picker (see canAccess(role,
    // "website"/"websiteNotices") there). Server re-enforces this — see
    // routes/assignments.js's `req.teacherClasses` branch.
    targetClasses?: string[];
    allClasses?: boolean;
    publicSite?: boolean;
    guardianStudentIds?: number[];
  };

let publicSettingsRequest: Promise<PublicSettings> | null = null;

export const api = {
  health: () => request<{ ok: boolean }>("/health"),

  /** needCode: the password was right, but this account also needs its second code. */
  login: (email: string, password: string, code?: string) =>
    request<{ user: AuthUser; needCode?: false } | { needCode: true }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, code }),
    }),

  getTwoFactor: () => request<{ enabled: boolean; recoveryLeft: number }>("/two-factor"),
  setupTwoFactor: (password: string) =>
    request<{ secret: string; uri: string }>("/two-factor/setup", { method: "POST", body: JSON.stringify({ password }) }),
  enableTwoFactor: (code: string) =>
    request<{ recoveryCodes: string[] }>("/two-factor/enable", { method: "POST", body: JSON.stringify({ code }) }),
  disableTwoFactor: (password: string, code: string) =>
    request<{ ok: boolean }>("/two-factor/disable", { method: "POST", body: JSON.stringify({ password, code }) }),
  /** Super Admin: turn it off for someone who lost their phone. */
  resetTwoFactor: (userId: number, password: string) =>
    request<{ ok: boolean }>(`/two-factor/reset/${userId}`, { method: "POST", body: JSON.stringify({ password }) }),

  register: (name: string, email: string, password: string) =>
    request<{ user: AuthUser }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    }),

  logout: () => request<{ ok: boolean }>("/auth/logout", { method: "POST" }),

  me: () => request<{ user: AuthUser }>("/auth/me"),

  forgotPassword: (email: string) =>
    request<{ ok: boolean; message: string }>("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),

  resetPassword: (token: string, password: string) =>
    request<{ ok: boolean }>("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ token, password }),
    }),

  getDashboard: () => request<DashboardData>("/dashboard"),

  getStudents: (params?: { dept?: string; search?: string; status?: string; class?: string; riskOnly?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.dept) qs.set("dept", params.dept);
    if (params?.search) qs.set("search", params.search);
    if (params?.status) qs.set("status", params.status);
    if (params?.class) qs.set("class", params.class);
    // riskOnly: "রিস্ক জোন" — server-side FLOOR(due/fee) >= 2 filter (see
    // server/src/routes/students.js), reused by CallListView's "risk" kind
    // and exportReports.ts instead of re-deriving the threshold in JS.
    if (params?.riskOnly) qs.set("riskOnly", "1");
    const q = qs.toString();
    return request<Student[]>(`/students${q ? `?${q}` : ""}`);
  },

  getClasses: () => request<string[]>("/students/classes/list"),

  // Lightweight, paginated student list (LIST_COLUMNS only, no documents
  // JSONB) for screens like Fees/Income that just need id/name/roll/class
  // for a dropdown rather than the full admission record.
  // dueOnly + the returned totalDue are for the Fees "Due" tab: filters to
  // due>0 in SQL and returns the SUM(due) across every matching row (not
  // just the current page), so a school with hundreds of students gets an
  // accurate total instead of one summed from a single capped page.
  getStudentsBasic: (params?: { dept?: string; search?: string; status?: string; class?: string; page?: number; limit?: number; dueOnly?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.dept) qs.set("dept", params.dept);
    if (params?.search) qs.set("search", params.search);
    if (params?.status) qs.set("status", params.status);
    if (params?.class) qs.set("class", params.class);
    if (params?.dueOnly) qs.set("dueOnly", "1");
    qs.set("page", String(params?.page ?? 1));
    qs.set("limit", String(params?.limit ?? 100));
    return request<PaginatedResult<Student> & { totalDue?: number }>(`/students?${qs.toString()}`);
  },

  getStudent: (id: number) => request<Student>(`/students/${id}`),

  getStudentAttendance: (id: number, params?: { month?: string; from?: string; to?: string; all?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.month) qs.set("month", params.month);
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    if (params?.all) qs.set("all", "true");
    const q = qs.toString();
    return request<{
      from: string;
      to: string;
      records: { date: string; status: string }[];
      summary: { present: number; absent: number; late: number };
    }>(`/students/${id}/attendance${q ? `?${q}` : ""}`);
  },

  createStudent: (body: Partial<Student>) =>
    request<Student>("/students", { method: "POST", body: JSON.stringify(body) }),

  // Offline-first Phase 4: admission can be queued when there's no
  // connection, unlike createStudent above. Safe to queue because the
  // server (a) assigns the real roll/admission number itself rather than
  // trusting one from the client, and (b) re-runs its duplicate check at
  // sync time and returns 409 rather than silently overwriting — see
  // server/src/routes/students.js and offlineSync.ts's 4xx handling, which
  // keeps a 409'd entry around as "failed" for modules/Students.tsx's
  // review panel instead of discarding it.
  createStudentOrQueue: (body: Partial<Student> & { confirmDuplicate?: boolean }) => requestOrQueue<Student>("/students", "POST", body),

  updateStudent: (id: number, body: Partial<Student>) =>
    request<Student>(`/students/${id}`, { method: "PATCH", body: JSON.stringify(body) }),

  // A student edit, online or waiting for a connection: only the changed fields
  // plus their old values (`_base`), so the server can refuse the edit if
  // someone else changed the same field meanwhile (server/src/lib/editConflict.js).
  // shown = what the form displayed for the untouched record, original = the
  // record as loaded.
  updateStudentOrQueue: (
    id: number,
    body: Partial<Student>,
    shown: Record<string, unknown>,
    original: Record<string, unknown>,
    keepMine = false
  ) => {
    const { changes, base } = diffForEdit(shown, body as Record<string, unknown>, original);
    return requestOrQueue<Student>(`/students/${id}`, "PATCH", keepMine ? changes : { ...changes, _base: base });
  },

  uploadStudentDocuments: (id: number, documents: NonNullable<Student["documents"]>) =>
    request<Student>(`/students/${id}/documents`, { method: "PATCH", body: JSON.stringify({ documents }) }),

  deleteStudent: (id: number) =>
    request<{ ok: boolean }>(`/students/${id}`, { method: "DELETE" }),

  // Reports > কল-লিস্ট ফিচার (docs/CALL_LIST_PLAN.md, Phase 1 backend
  // already done — this is the client wiring for Phase 2). `month` is
  // always 'YYYY-MM'.
  getCallLog: (month: string) =>
    request<{ studentId: number; calledBy: number | null; calledAt: string }[]>(
      `/students/call-log?month=${encodeURIComponent(month)}`
    ),

  markStudentCalled: (id: number, month: string) =>
    request<{ studentId: number; callMonth: string; called: boolean }>(`/students/${id}/call-log`, {
      method: "POST",
      body: JSON.stringify({ month }),
    }),

  unmarkStudentCalled: (id: number, month: string) =>
    request<{ studentId: number; callMonth: string; called: boolean }>(
      `/students/${id}/call-log?month=${encodeURIComponent(month)}`,
      { method: "DELETE" }
    ),

  createGuardianAccountForStudent: (id: number) =>
    request<{ ok: boolean; mobile: string; password: string | null; message: string }>(
      `/students/${id}/guardian-account`,
      { method: "POST" }
    ),

  downloadStudentPdf: async (id: number, name: string) => {
    const res = await fetch(`${API}/students/${id}/pdf`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error("PDF generation failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `student-${id}-${name.replace(/\s+/g, "-")}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  },

  getAttendance: (params?: { date?: string; dept?: string }) => {
    const qs = new URLSearchParams();
    if (params?.date) qs.set("date", params.date);
    if (params?.dept) qs.set("dept", params.dept);
    const q = qs.toString();
    return request<AttendanceResponse>(`/attendance${q ? `?${q}` : ""}`);
  },

  // Only the changed rows, each with `base` = what the sheet showed before.
  saveAttendance: (records: { studentId: number; status: string; base?: string; entryTime?: string; exitTime?: string }[], date?: string) =>
    requestOrQueue<{ ok: boolean; date?: string; conflicts?: Mismatch[] }>("/attendance", "POST", { date, records }),

  // docs/STAFF_ATTENDANCE_PLAN.md, Phase 6 — daily staff attendance,
  // structurally identical to getAttendance/saveAttendance above (same
  // ON CONFLICT-safe upsert on the server, so reusing requestOrQueue's
  // offline outbox here is safe the same way it is for student attendance).
  getStaffAttendance: (date?: string) => {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return request<StaffAttendanceResponse>(`/staff-attendance${qs}`);
  },

  saveStaffAttendance: (records: { staffId: number; status: string; base?: string; entryTime?: string; exitTime?: string }[], date?: string) =>
    requestOrQueue<{ ok: boolean; date?: string; conflicts?: Mismatch[] }>("/staff-attendance", "POST", { date, records }),

  getPayments: () => request<Payment[]>("/payments"),

  // Paginated payments list for the Fees screen's history table.
  getPaymentsPage: (params?: { page?: number; limit?: number }) => {
    const qs = new URLSearchParams();
    qs.set("page", String(params?.page ?? 1));
    qs.set("limit", String(params?.limit ?? 25));
    return request<PaginatedResult<Payment>>(`/payments?${qs.toString()}`);
  },

  createPayment: (body: { studentId: number; amount: number; method: string }) =>
    request<Payment>("/payments", { method: "POST", body: JSON.stringify(body) }),

  // Offline-first Phase 5: fee collection can be queued the same way as
  // admission (Phase 4, see createStudentOrQueue). The client only queues
  // and later re-fetches — server/src/routes/payments.js decides at sync
  // time whether the payment is safe to auto-process or needs Super
  // Admin/Admin review (see its isConflict check).
  createPaymentOrQueue: (body: { studentId: number; amount: number; method: string; confirmDuplicate?: boolean }) =>
    requestOrQueue<Payment>("/payments", "POST", body),

  getMonthlyFee: () => request<{ enabled: boolean; startMonth: string }>("/payments/monthly-fee"),
  saveMonthlyFee: (body: { enabled: boolean; startMonth: string }) =>
    request<{ enabled: boolean; startMonth: string }>("/payments/monthly-fee", { method: "PUT", body: JSON.stringify(body) }),
  getFlaggedPayments: () => request<Payment[]>("/payments/flagged"),

  // Manual/on-demand fee-due-reminder (BUSINESS_READINESS_ROADMAP.md Phase
  // 8D) — SMSes every student's guardian who currently has due > 0.
  // Best-effort on the server (never fails per-student), so this just
  // reports how many were attempted/sent for the caller to show a summary.
  sendDueReminders: () =>
    request<{ totalDue: number; sent: number; noPhone: number; notSent: number }>(
      "/payments/send-due-reminders",
      { method: "POST" }
    ),

  resolvePaymentFlag: (id: number, action: "confirm" | "void") =>
    request<{ ok: boolean; status: string }>(`/payments/${id}/resolve-flag`, {
      method: "POST",
      body: JSON.stringify({ action }),
    }),

  getIncomeCategories: () => request<string[]>("/income/categories"),

  saveIncomeCategories: (categories: string[]) =>
    request<string[]>("/income/categories", { method: "PUT", body: JSON.stringify({ categories }) }),

  getIncome: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    const q = qs.toString();
    return request<IncomeEntry[]>(`/income${q ? `?${q}` : ""}`);
  },

  // Totals + by-category breakdown for the Income screen's summary cards.
  getIncomeSummary: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    const q = qs.toString();
    return request<IncomeSummary>(`/income/summary${q ? `?${q}` : ""}`);
  },

  // Paginated income list for the Income screen's table (supports the same
  // category filter as getIncome, plus page/limit).
  getIncomePage: (params?: { page?: number; limit?: number; category?: string; from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    qs.set("page", String(params?.page ?? 1));
    qs.set("limit", String(params?.limit ?? 25));
    if (params?.category) qs.set("category", params.category);
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    return request<PaginatedResult<IncomeEntry>>(`/income?${qs.toString()}`);
  },

  createIncome: (body: {
    category: string;
    amount: number;
    note?: string;
    method?: string;
    studentId?: number;
    date?: string;
  }) => request<IncomeEntry>("/income", { method: "POST", body: JSON.stringify(body) }),

  // Offline: queued. Not for "Student Fee" — that is createPaymentOrQueue, which
  // can flag a double collection for review.
  createIncomeOrQueue: (body: { category: string; amount: number; note?: string; method?: string; date: string }) =>
    requestOrQueue<IncomeEntry>("/income", "POST", body),

  // Edit / delete of a money entry, online or waiting for a connection. The old
  // values go along, so the server refuses if someone else changed the entry
  // meanwhile. shown = what the form started with (an unsent edit included),
  // original = the entry as the server gave it.
  updateIncomeOrQueue: (original: IncomeEntry, shown: IncomeEntry, next: Partial<IncomeEntry>, keepMine = false) => {
    const { changes, base } = diffForEdit({ ...shown }, { ...next }, { ...original });
    return requestOrQueue<IncomeEntry>(`/income/${original.id}`, "PATCH", keepMine ? changes : { ...changes, _base: base });
  },
  deleteIncomeOrQueue: (row: IncomeEntry, keepMine = false) =>
    requestOrQueue<Deleted>(`/income/${row.id}`, "DELETE", keepMine ? {} : deleteBody({ ...row })),
  updateExpenseOrQueue: (original: Expense, shown: Expense, next: Partial<Expense>, keepMine = false) => {
    const { changes, base } = diffForEdit({ ...shown }, { ...next }, { ...original });
    return requestOrQueue<Expense>(`/expenses/${original.id}`, "PATCH", keepMine ? changes : { ...changes, _base: base });
  },
  deleteExpenseOrQueue: (row: Expense, keepMine = false) =>
    requestOrQueue<Deleted>(`/expenses/${row.id}`, "DELETE", keepMine ? {} : deleteBody({ ...row })),

  getExpenses: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    const q = qs.toString();
    return request<Expense[]>(`/expenses${q ? `?${q}` : ""}`);
  },

  // Totals + by-category breakdown for the Expenses screen's summary cards.
  getExpensesSummary: (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    const q = qs.toString();
    return request<IncomeSummary>(`/expenses/summary${q ? `?${q}` : ""}`);
  },

  // Paginated expense list for the Expenses screen's table.
  getExpensesPage: (params?: { page?: number; limit?: number; from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    qs.set("page", String(params?.page ?? 1));
    qs.set("limit", String(params?.limit ?? 25));
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    return request<PaginatedResult<Expense>>(`/expenses?${qs.toString()}`);
  },

  getReportAttendance: (from: string, to: string) =>
    request<{ from: string; to: string; rows: { date: string; status: string; name: string; roll: string; class: string; dept: string }[] }>(
      `/reports/attendance?from=${from}&to=${to}`
    ),

  // docs/SHIFT_SCHEDULE_PLAN.md, Phase 8 — "দেরিতে আসা" report, student and
  // staff share one endpoint distinguished by ?type= (see routes/reports.js).
  getReportLateArrivals: (from: string, to: string, type: "student" | "staff") =>
    request<{
      from: string;
      to: string;
      type: "student" | "staff";
      rows: {
        date: string;
        entryTime: string | null;
        lateMinutes: number | null;
        name: string;
        studentId?: number;
        roll?: string;
        class?: string;
        dept?: string;
        staffId?: number;
        designation?: string;
      }[];
    }>(`/reports/late-arrivals?from=${from}&to=${to}&type=${type}`),

  createExpense: (body: { cat: string; amount: number; note?: string }) =>
    request<Expense>("/expenses", { method: "POST", body: JSON.stringify(body) }),

  createExpenseOrQueue: (body: { cat: string; amount: number; note?: string }) =>
    requestOrQueue<Expense>("/expenses", "POST", body, { ...body, date: todayInDhaka() }),

  getDeleteRequests: () => request<DeleteRequest[]>("/delete-requests"),

  approveDeleteRequest: (id: number) =>
    request<{ ok: boolean; deleted: boolean }>(`/delete-requests/${id}/approve`, { method: "POST" }),

  rejectDeleteRequest: (id: number) =>
    request<{ ok: boolean }>(`/delete-requests/${id}/reject`, { method: "POST" }),

  getHifzStudents: () => request<Student[]>("/hifz"),

  updatePara: (studentId: number, para: number) =>
    request<Student>(`/hifz/${studentId}/para`, {
      method: "PATCH",
      body: JSON.stringify({ para }),
    }),

  saveSabaq: (studentId: number, sabaq: string) =>
    request(`/hifz/${studentId}/sabaq`, {
      method: "POST",
      body: JSON.stringify({ sabaq }),
    }),

  updateParaOrQueue: (studentId: number, para: number, shown?: number) =>
    requestOrQueue<Student>(`/hifz/${studentId}/para`, "PATCH", shown === undefined ? { para } : { para, _base: { para: shown } }),

  saveSabaqOrQueue: (studentId: number, sabaq: string) =>
    requestOrQueue<unknown>(`/hifz/${studentId}/sabaq`, "POST", { sabaq }, { sabaq, date: todayInDhaka() }),

  // Management: minimal student lookup (id/name/roll/class only) for the
  // marks-entry screen. Gated by the "results" permission, not "students",
  // so Teacher-role users can use it without the broader students access.
  getResultClasses: () => request<string[]>("/results/classes"),

  getResultStudents: (className: string) => request<ResultStudentOption[]>(`/results/students?class=${encodeURIComponent(className)}`),

  // Roster for প্রবেশপত্র (admit card) generation — same "results" permission
  // scope as getResultStudents above, but includes admissionNumber/fatherName.
  getAdmitCardStudents: (className: string) =>
    request<AdmitCardStudent[]>(`/results/admit-card-students?class=${encodeURIComponent(className)}`),

  // Roster for পরীক্ষার খাতার প্রথম পেইজ (exam cover sheet) generation — same
  // "results" permission scope as getResultStudents above, but includes
  // section/admissionNumber. See ExamCoverSheets.tsx.
  getExamCoverStudents: (className: string) =>
    request<ExamCoverStudent[]>(`/results/exam-cover-students?class=${encodeURIComponent(className)}`),

  getResults: (params: { class?: string; examName?: string; year?: string } = {}) => {
    const qs = new URLSearchParams(params as Record<string, string>).toString();
    return request<StudentResult[]>(`/results${qs ? `?${qs}` : ""}`);
  },

  saveResult: (body: {
    studentId: number;
    examName: string;
    year: string;
    subjects: ResultSubjectMark[];
    gpa?: string;
    grade?: string;
  }) => request<StudentResult>("/results", { method: "POST", body: JSON.stringify(body) }),

  // Bulk per-subject marks entry for a whole class in one call — see
  // docs/CURRENT_TASK.md Part 3. Merges into each student's existing
  // subjects (does not replace), unlike saveResult above.
  saveResultSubjectBatch: (body: {
    class: string;
    examName: string;
    year: string;
    subjectName: string;
    fullMarks: number;
    entries: { studentId: number; marks: number }[];
  }) => request<ResultSubjectBatchResponse>("/results/subject-batch", { method: "POST", body: JSON.stringify(body) }),

  // Offline: queued. The server merges by subject, so a resend is harmless.
  saveResultSubjectBatchOrQueue: (body: {
    class: string;
    examName: string;
    year: string;
    subjectName: string;
    fullMarks: number;
    entries: { studentId: number; marks: number }[];
    /** true: marks that differ from saved ones come back in `conflicts` instead of being overwritten. */
    checkExisting: boolean;
  }) => requestOrQueue<ResultSubjectBatchResponse>("/results/subject-batch", "POST", body),

  setResultPublished: (id: number, published: boolean) =>
    request<StudentResult>(`/results/${id}/publish`, { method: "PATCH", body: JSON.stringify({ published }) }),

  // Checkbox-select bulk publish/unpublish — publishes/unpublishes every
  // id in one call instead of one request per student.
  setResultPublishedBatch: (ids: number[], published: boolean) =>
    request<StudentResult[]>("/results/publish-batch", { method: "PATCH", body: JSON.stringify({ ids, published }) }),

  // Result sheet for printing (institution copy) — subject-wise GPA +
  // মেধাস্থান (merit position), computed on demand server-side. Only call
  // this when actually printing, not for the list view (see routes/
  // results.js GET /:id/sheet).
  getResultSheet: (id: number) => request<StudentResult>(`/results/${id}/sheet`),

  deleteResult: (id: number) => request<void>(`/results/${id}`, { method: "DELETE" }),

  // Class-broadcast (Phase 3): Teacher/Admin/Super Admin composing
  // notice/assignment/message posts to their classes. Gated by the
  // "assignments" permission — see server/src/routes/assignments.js. The
  // guardian-facing read side lives under `api.guardian` below instead
  // (getFeed/markFeedRead), since it needs a guardian session.
  getAssignmentClasses: () => request<string[]>("/assignments/classes"),

  getClassPosts: (params: { class?: string; type?: ClassPost["type"] } = {}) => {
    const qs = new URLSearchParams(params as Record<string, string>).toString();
    return request<ClassPost[]>(`/assignments${qs ? `?${qs}` : ""}`);
  },

  createClassPost: (body: ClassPostBody) => request<ClassPost>("/assignments", { method: "POST", body: JSON.stringify(body) }),

  // Offline step 4: a notice / homework written without a connection is kept
  // on the phone and posted when the connection returns.
  createClassPostOrQueue: (body: ClassPostBody) =>
    requestOrQueue<ClassPost>("/assignments", "POST", body),

  deleteClassPost: (id: number) => request<{ ok: boolean }>(`/assignments/${id}`, { method: "DELETE" }),

  // Guardian Reminder Messenger (ad-hoc, docs/CURRENT_TASK.md) — admin
  // side of guardian_reminders. Gated by the "settings" permission (see
  // server/src/config/roles.js's ROUTE_PERMISSION entry). The
  // guardian-facing read side lives under `api.guardian` below instead
  // (getMessages/markMessageRead), since it needs a guardian session.
  getGuardianReminders: () => request<GuardianReminder[]>("/guardian-reminders"),

  createGuardianReminder: (body: {
    title: string;
    body: string;
    targetType: GuardianReminder["targetType"];
    targetClass?: string;
    targetStudentId?: number;
    scheduleType: GuardianReminder["scheduleType"];
    scheduleDate?: string;
    /** feeDue/lateArrival/attendanceMissing only — 'HH:MM', 24hr. */
    scheduleTime?: string;
    /** Only meaningful when scheduleType='daily'. */
    intervalDays?: number;
    /** targetType='selectedStudents' only. */
    selectedStudentIds?: number[];
  }) => request<GuardianReminder>("/guardian-reminders", { method: "POST", body: JSON.stringify(body) }),

  toggleGuardianReminder: (id: number, active: boolean) =>
    request<GuardianReminder>(`/guardian-reminders/${id}`, { method: "PATCH", body: JSON.stringify({ active }) }),

  deleteGuardianReminder: (id: number) => request<{ ok: boolean }>(`/guardian-reminders/${id}`, { method: "DELETE" }),

  // Manual/on-demand dispatch button — see routes/guardianReminders.js's
  // POST /dispatch. Safe to press any time: dispatchDueReminders() is
  // same-day-dedup'd against the automatic periodic sweep.
  dispatchGuardianReminders: () =>
    request<{ dispatched: { reminderId: number; title: string; count: number }[] }>("/guardian-reminders/dispatch", {
      method: "POST",
    }),

  // Public: no login required. Powers the "ফলাফল দেখুন" page. Exact
  // class + roll match only, server enforces its own rate limit.
  searchPublicResults: (params: { class: string; roll: string; examName?: string }) => {
    const qs = new URLSearchParams(params as Record<string, string>).toString();
    return request<PublicResult[]>(`/public/results?${qs}`);
  },

  getSettings: () => request<Settings>("/settings"),

  saveSettings: (settings: Settings) =>
    request<Settings>("/settings", { method: "PUT", body: JSON.stringify(settings) }),

  // Class/jamaat master list — read by anyone who can reach the admission
  // form (Students module), written by Super Admin only (server enforces
  // this; see routes/classOptions.js).
  getClassOptions: () => request<ClassOption[]>("/class-options"),

  saveClassOptions: (options: Pick<ClassOption, "bn" | "en">[]) =>
    request<ClassOption[]>("/class-options", { method: "PUT", body: JSON.stringify({ options }) }),

  // Hierarchical replacement for the two calls above — see
  // server/src/routes/classTree.js. Both stay mounted side by side during
  // the rollout (Part 2 of the class/jamaat hierarchy work); Students.tsx
  // and Settings.tsx are moving to this one.
  getClassTree: () => request<ClassTreeNode[]>("/class-tree"),

  saveClassTree: (tree: ClassTreeNode[]) =>
    request<ClassTreeNode[]>("/class-tree", { method: "PUT", body: JSON.stringify({ tree }) }),

  // Renames a single node's বাংলা/ইংরেজি label in place (see
  // routes/classTree.js's PUT /node) — as opposed to saveClassTree() above,
  // which replaces the whole tree. `path` is the full list of `en` slugs
  // from a root department down to (and including) the node being renamed.
  // When the node is a leaf and its `en` actually changes, the server also
  // migrates every student/teacher-assignment/etc. row already pointing at
  // the old slug over to the new one; `migratedCount` reports how many rows
  // that touched.
  editClassTreeNode: (path: string[], updates: { bn: string; en: string }) =>
    request<{ tree: ClassTreeNode[]; migratedCount: number; enChanged: boolean }>("/class-tree/node", {
      method: "PUT",
      body: JSON.stringify({ path, ...updates }),
    }),

  // Multi-tenant only (404s on a single-tenant deployment — see
  // requireTenantContext in routes/settings.js). Powers the "ডোমেইন
  // কানেক্ট করুন" section: which plan the institution is on, what that
  // plan allows, and the currently-set custom domain (if any).
  getPlan: () => request<{ plan: string; features: { customDomain: boolean }; customDomain: string | null }>("/settings/plan"),

  // Multi-tenant only (404s on a single-tenant deployment, same reasoning
  // as getPlan above). Unlike getPlan (Admin/Super-Admin only, "settings"
  // permission), this hits the separate GET /api/plan route — reachable by
  // every authenticated role — so PlanFeatureGate/Sidebar can lock a
  // Teacher's or Accountant's own pages too, not just the domain section
  // an Admin sees. features covers all plan-gated keys (not just
  // customDomain); featureMeta carries Bengali labels + comingSoon flags
  // so the client never hand-duplicates server/src/config/planFeatures.js's
  // FEATURE_META.
  getPlanFeatures: () =>
    request<{
      plan: string;
      features: Record<string, boolean>;
      featureMeta: Record<string, { label: string; comingSoon: boolean; minPlan: string | null }>;
      planOrder: string[];
    }>("/plan"),

  // Send "" or null to clear the custom domain. Rejected server-side
  // (403) if the institution's plan doesn't include customDomain, even if
  // the button is somehow clicked while locked.
  setCustomDomain: (customDomain: string) =>
    request<{ customDomain: string | null }>("/settings/custom-domain", {
      method: "PUT",
      body: JSON.stringify({ customDomain }),
    }),

  // Public: no login required. Powers the logged-out visitor page (always
  // the published/live copy).
  getPublicSiteContent: () => request<SiteContent>("/public/site-content"),

  // Public: no login required. Institution name/logo/address/phone/email/
  // footer for the logged-out visitor page — see PublicSettings type.
  // The first screen asks for this from two places at once; both share one request.
  getPublicSettings: () => {
    publicSettingsRequest ??= request<PublicSettings>("/public/settings").finally(() => {
      publicSettingsRequest = null;
    });
    return publicSettingsRequest;
  },

  // Public: no login required. Today's namaz timings + Hijri/Bangla date
  // for the dashboard prayer-times widget — used by both the staff/admin
  // Dashboard and GuardianDashboard, which authenticate differently, so a
  // shared unauthenticated endpoint is simplest. See PrayerTimesData type.
  getPrayerTimes: () => request<PrayerTimesData>("/public/prayer-times"),

  // Public: no login required. All 64 Bangladesh districts + their
  // upazilas, for the district→upazila picker in Settings > namaz. Static
  // reference data — see BangladeshLocationsData type.
  getBangladeshLocations: () => request<BangladeshLocationsData>("/public/bd-locations"),

  // Public: no login required. Same tenant class/jamaat master list as
  // getClassOptions() above, served from server/src/index.js's
  // /api/public/class-options so the logged-out AdmissionApply page's class
  // dropdown always matches what Super Admin configured in Settings —
  // instead of the separate, easy-to-drift content.classes CMS list.
  getPublicClassOptions: () => request<ClassOption[]>("/public/class-options"),

  // Public: no login required — hierarchical equivalent of the call above,
  // for the logged-out AdmissionApply page's cascading class picker (see
  // server/src/index.js's /api/public/class-tree).
  getPublicClassTree: () => request<ClassTreeNode[]>("/public/class-tree"),

  // Public: no login required. Static tier/feature marketing data for the
  // /pricing page — see server/src/index.js's /api/public/plan-tiers
  // (mirrors server/src/config/planFeatures.js, no per-institution data).
  getPublicPlanTiers: () =>
    request<{
      planFeatures: Record<string, Record<string, boolean>>;
      planOrder: string[];
      featureMeta: Record<string, { label: string; comingSoon: boolean }>;
    }>("/public/plan-tiers"),

  // Admin / Super Admin only. Loads the section editor's *draft* copy —
  // in-progress edits nobody outside the admin panel can see yet.
  getDraftSiteContent: () => request<SiteContent>("/site-content"),

  // Admin / Super Admin only (enforced server-side by the "website"
  // permission). Saves to the draft copy — the public site is untouched
  // until publishSiteContent() below is called.
  saveSiteContent: (content: SiteContent) =>
    request<SiteContent>("/site-content", { method: "PUT", body: JSON.stringify(content) }),

  // Admin / Super Admin only, and requires full "website" access even for
  // editors otherwise scoped to just gallery/notices. Copies the current
  // draft live so visitors see it.
  publishSiteContent: () => request<SiteContent>("/site-content/publish", { method: "POST" }),

  // Public: no login required. Submits the "ভর্তি" (admission) form from
  // the marketing site. Server enforces its own rate limit + validation.
  submitAdmission: (body: AdmissionApplicationInput) =>
    request<AdmissionApplication>("/public/admissions", { method: "POST", body: JSON.stringify(body) }),

  // Admin / Super Admin only (enforced server-side by the "website" permission)
  // — review queue for submitted admission applications.
  getAdmissions: () => request<AdmissionApplication[]>("/admissions"),

  updateAdmissionStatus: (id: number, status: string) =>
    request<AdmissionApplication>(`/admissions/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),

  // In-app notification center: new admissions, delete requests, and their
  // resolutions. Visibility is scoped server-side to the logged-in user's
  // role/id, so no permission gating needed on the client.
  getNotifications: (limit?: number) => request<Notification[]>(`/notifications${limit ? `?limit=${limit}` : ""}`),

  getUnreadNotificationCount: () => request<{ count: number }>("/notifications/unread-count"),

  markNotificationRead: (id: number) => request<{ ok: boolean }>(`/notifications/${id}/read`, { method: "POST" }),

  markAllNotificationsRead: () => request<{ ok: boolean }>("/notifications/read-all", { method: "POST" }),

  // Staff push notifications (Super Admin backup-failure alerts — see
  // AdminPushSetup.tsx and routes/backup.js's alertBackupFailure).
  getPushVapidPublicKey: () => request<{ publicKey: string | null }>("/notifications/push/vapid-public-key"),

  subscribePush: (subscription: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<{ ok: boolean }>("/notifications/push/subscribe", {
      method: "POST",
      body: JSON.stringify(subscription),
    }),

  unsubscribePush: (endpoint: string) =>
    request<{ ok: boolean }>("/notifications/push/subscribe", {
      method: "DELETE",
      body: JSON.stringify({ endpoint }),
    }),

  getUsers: () => request<User[]>("/users"),

  getPendingGuardianApprovals: () =>
    request<{
      accounts: Array<{
        id: number;
        name: string;
        mobile: string | null;
        email: string | null;
        status: string;
        createdAt: string;
        students: Array<{ id: number; name: string; roll: string; class: string; matchCount: number | null }>;
      }>;
      childLinks: Array<{
        guardianId: number;
        studentId: number;
        status: string;
        matchCount: number | null;
        createdAt: string;
        guardianName: string;
        mobile: string | null;
        email: string | null;
        studentName: string;
        studentRoll: string;
        studentClass: string;
      }>;
      unverifiedLinks?: Array<{
        guardianId: number;
        studentId: number;
        createdAt: string;
        guardianName: string;
        mobile: string | null;
        email: string | null;
        studentName: string;
        studentRoll: string;
        studentClass: string;
        studentGuardianMobile: string | null;
      }>;
    }>("/guardian-approvals/pending"),

  reviewGuardianAccount: (id: number, action: "approve" | "reject") =>
    request<{ ok: boolean; status: string }>(`/guardian-approvals/accounts/${id}/${action}`, { method: "POST" }),

  reviewGuardianChildLink: (guardianId: number, studentId: number, action: "approve" | "reject") =>
    request<{ ok: boolean; status: string }>(`/guardian-approvals/child-links/${guardianId}/${studentId}/${action}`, { method: "POST" }),

  uploadFile: (dataUrl: string, folder: string) =>
    request<{ url: string; publicId: string }>("/uploads", { method: "POST", body: JSON.stringify({ dataUrl, folder }) }),

  // Deletes an asset from Cloudinary storage by publicId (returned from
  // uploadFile above). Used when the admin removes a gallery photo so the
  // file doesn't keep sitting in storage, unreferenced, forever.
  deleteUpload: (publicId: string, resourceType?: string) =>
    request<{ ok: boolean; result: string }>("/uploads", {
      method: "DELETE",
      body: JSON.stringify({ publicId, resourceType }),
    }),

  createUser: (body: { name: string; role: string; email: string; password: string }) =>
    request<User>("/users", { method: "POST", body: JSON.stringify(body) }),

  updateUser: (id: number, body: { name?: string; role?: string; email?: string; password?: string }) =>
    request<User | { ok: boolean; pendingApproval?: boolean; request?: DeleteRequest }>(`/users/${id}`, { method: "PATCH", body: JSON.stringify(body) }),

  updateUserClasses: (id: number, classes: string[]) =>
    request<{ id: number; classes: string[] }>(`/users/${id}/classes`, { method: "PUT", body: JSON.stringify({ classes }) }),

  deleteUser: (id: number) =>
    request<{ ok: boolean; pendingApproval?: boolean; request?: DeleteRequest }>(`/users/${id}`, { method: "DELETE" }),

  // docs/STAFF_ATTENDANCE_PLAN.md, Phase 5 — staff registry CRUD. Separate
  // from getUsers/createUser/etc. above (software login accounts) — see
  // types/index.ts's Staff comment for why.
  getStaffList: (params?: { status?: string; designation?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.designation) qs.set("designation", params.designation);
    if (params?.search) qs.set("search", params.search);
    const q = qs.toString();
    return request<Staff[]>(`/staff${q ? `?${q}` : ""}`);
  },

  createStaff: (body: StaffCreateBody) =>
    request<Staff>("/staff", { method: "POST", body: JSON.stringify(body) }),

  // Offline step 4: add / edit staff that can wait for a connection (same
  // rules as updateStudentOrQueue above).
  createStaffOrQueue: (body: StaffCreateBody) => requestOrQueue<Staff>("/staff", "POST", body),

  updateStaffOrQueue: (
    id: number,
    body: StaffUpdateBody,
    original: Record<string, unknown>,
    keepMine = false
  ) => {
    const { changes, base } = diffForEdit(original, body as Record<string, unknown>, original);
    return requestOrQueue<Staff>(`/staff/${id}`, "PATCH", keepMine ? changes : { ...changes, _base: base });
  },

  updateStaff: (
    id: number,
    body: StaffUpdateBody
  ) => request<Staff>(`/staff/${id}`, { method: "PATCH", body: JSON.stringify(body) }),

  downloadBackup: async () => {
    const res = await fetch(`${API}/backup`, {
      credentials: "include",
    });
    if (!res.ok) throw new Error("Backup failed");
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="?([^"]+)"?/i);
    const filename = match ? match[1] : `madrasah-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },

  getBackupConfig: () => request<BackupConfig>("/backup/config"),

  getBackupStatus: () => request<BackupStatus>("/backup/status"),

  saveBackupConfig: (body: BackupConfig) =>
    request<BackupConfig>("/backup/config", { method: "PUT", body: JSON.stringify(body) }),

  runBackupNow: () => request<{ filename: string; localPath: string; config: BackupConfig }>("/backup/run", { method: "POST" }),

  previewBackup: async (file: File) => {
    const csrfToken = readCsrfToken();
    const res = await fetch(`${API}/backup/preview`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/octet-stream",
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      },
      body: await file.arrayBuffer(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    return (await res.json()) as { exportedAt: string | null; backupCounts: Record<string, number>; currentCounts: Record<string, number> };
  },

  previewGoogleDriveBackup: (fileId: string, slot: GoogleDriveSlot = "primary") =>
    request<{ exportedAt: string | null; backupCounts: Record<string, number>; currentCounts: Record<string, number> }>(
      `/backup/google/preview/${fileId}?slot=${slot}`
    ),

  // `selectedTables`, when given, restricts the restore to just those
  // sections (the checkboxes in the restore preview) — leave it out/empty
  // to restore everything in the backup file, same as before.
  restoreBackup: async (file: File, selectedTables?: string[]) => {
    const csrfToken = readCsrfToken();
    const qs = selectedTables?.length ? `?tables=${encodeURIComponent(selectedTables.join(","))}` : "";
    const res = await fetch(`${API}/backup/restore${qs}`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/octet-stream",
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      },
      body: await file.arrayBuffer(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    return (await res.json()) as { ok: boolean; message: string; report?: { selfAccountRestored?: boolean; googleDriveAuthStripped?: boolean; tables?: string[] } };
  },

  getGoogleDriveStatus: (slot: GoogleDriveSlot = "primary") =>
    request<GoogleDriveStatus>(`/backup/google/status?slot=${slot}`),

  // Both Google accounts at once.
  getGoogleDriveAccounts: () =>
    request<{ primary: GoogleDriveStatus; secondary: GoogleDriveStatus }>("/backup/google/accounts"),

  getGoogleDriveAuthUrl: (slot: GoogleDriveSlot = "primary") =>
    request<{ url: string }>(`/backup/google/auth-url?slot=${slot}`),

  disconnectGoogleDrive: (slot: GoogleDriveSlot = "primary") =>
    request<GoogleDriveStatus>(`/backup/google/disconnect?slot=${slot}`, { method: "POST" }),

  listGoogleDriveFiles: (slot: GoogleDriveSlot = "primary") =>
    request<GoogleDriveFile[]>(`/backup/google/files?slot=${slot}`),

  restoreFromGoogleDrive: (fileId: string, selectedTables?: string[], slot: GoogleDriveSlot = "primary") => {
    const qs = `?slot=${slot}${selectedTables?.length ? `&tables=${encodeURIComponent(selectedTables.join(","))}` : ""}`;
    return request<{ ok: boolean; message: string; report?: { selfAccountRestored?: boolean; googleDriveAuthStripped?: boolean; tables?: string[] } }>(
      `/backup/google/restore/${fileId}${qs}`,
      { method: "POST" }
    );
  },

  // Super Admin-only audit log feed: filterable, paginated history of who
  // changed what (students, payments, expenses, users, settings, backups,
  // delete-request approvals, etc).
  getAuditLogs: (params?: {
    page?: number;
    limit?: number;
    action?: string;
    entityType?: string;
    search?: string;
    from?: string;
    to?: string;
  }) => {
    const qs = new URLSearchParams();
    qs.set("page", String(params?.page ?? 1));
    qs.set("limit", String(params?.limit ?? 50));
    if (params?.action) qs.set("action", params.action);
    if (params?.entityType) qs.set("entityType", params.entityType);
    if (params?.search) qs.set("search", params.search);
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    return request<PaginatedResult<AuditLog>>(`/audit-logs?${qs.toString()}`);
  },

  getAuditLogMeta: () => request<AuditLogMeta>("/audit-logs/meta"),

  // -------------------------------------------------------------------------
  // "SMS সেবা" settings page (BUSINESS_READINESS_ROADMAP.md Phase 8D) —
  // server/src/routes/sms.js. requirePlanFeature("sms")-gated on the
  // server; PlanFeatureGate feature="sms" wraps the /sms route on the
  // client (App.tsx) so a locked institution never even calls these.
  // -------------------------------------------------------------------------
  getSmsWallet: () => request<SmsWallet>("/sms/wallet"),

  updateSmsNotificationPrefs: (prefs: Partial<SmsNotificationPrefs>) =>
    request<{ notificationPrefs: SmsNotificationPrefs }>("/sms/notification-prefs", {
      method: "PUT",
      body: JSON.stringify(prefs),
    }),

  requestSmsTopup: (body: { amountTaka: number; trxId: string }) =>
    request<{ id: number }>("/sms/topup-request", { method: "POST", body: JSON.stringify(body) }),

  // -------------------------------------------------------------------------
  // bKash self-connect settings (BUSINESS_READINESS_ROADMAP.md Phase 8E) —
  // server/src/routes/paymentGateway.js. requirePlanFeature("bkash")-gated
  // on the server; PlanFeatureGate feature="bkash" wraps the /payment-
  // gateway route on the client (App.tsx).
  // -------------------------------------------------------------------------
  getPaymentGatewayStatus: () => request<PaymentGatewayStatus>("/payment-gateway/status"),

  connectPaymentGateway: (body: { appKey: string; appSecret: string; username: string; password: string }) =>
    request<{ connected: boolean; provider?: string; lastCheckedAt?: string; error?: string }>("/payment-gateway/connect", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  disconnectPaymentGateway: () =>
    request<{ connected: boolean }>("/payment-gateway/disconnect", { method: "POST" }),

  // -------------------------------------------------------------------------
  // Own-phone/SIM bulk SMS gateway connect (docs/OWN_SIM_BULK_SMS_GATEWAY_PLAN.md,
  // Phase 4) — server/src/routes/ownSmsGateway.js. requirePlanFeature("sms")-
  // gated on the server (reuses the existing "sms" plan feature — this is a
  // second, separate SMS-sending path from getSmsWallet's paid-reseller flow
  // above, not a new feature key).
  // -------------------------------------------------------------------------
  getOwnSmsGatewayStatus: () => request<OwnSmsGatewayStatus>("/own-sms-gateway/status"),

  connectOwnSmsGateway: (body: { username: string; password: string }) =>
    request<{ connected: boolean; provider?: string; lastCheckedAt?: string; error?: string }>("/own-sms-gateway/connect", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  disconnectOwnSmsGateway: () =>
    request<{ connected: boolean }>("/own-sms-gateway/disconnect", { method: "POST" }),

  // -------------------------------------------------------------------------
  // Own-phone/SIM bulk SMS — manual contact list (docs/
  // OWN_SIM_BULK_SMS_GATEWAY_PLAN.md, Phase 5) — server/src/routes/
  // smsContacts.js. Same "settings" + "sms" plan-feature gate as the
  // gateway-connect routes above.
  // -------------------------------------------------------------------------
  getSmsContacts: () => request<SmsContact[]>("/sms-contacts"),

  createSmsContact: (body: { name: string; phone: string; groupName?: string }) =>
    request<SmsContact>("/sms-contacts", { method: "POST", body: JSON.stringify(body) }),

  updateSmsContact: (id: number, body: { name?: string; phone?: string; groupName?: string }) =>
    request<SmsContact>(`/sms-contacts/${id}`, { method: "PUT", body: JSON.stringify(body) }),

  deleteSmsContact: (id: number) => request<{ ok: boolean }>(`/sms-contacts/${id}`, { method: "DELETE" }),

  // ad-hoc, docs/CURRENT_TASK.md — class/student picker for the compose
  // tab's "class" and "students" target modes, server/src/routes/sms.js's
  // GET /students-for-broadcast.
  getSmsBroadcastStudents: (cls: string) =>
    request<SmsBroadcastStudent[]>(`/sms/students-for-broadcast?class=${encodeURIComponent(cls)}`),

  // -------------------------------------------------------------------------
  // Own-phone/SIM bulk SMS — broadcast-send (docs/OWN_SIM_BULK_SMS_GATEWAY_PLAN.md,
  // Phase 6) — server/src/routes/sms.js's POST /broadcast (Phase 3 backend,
  // already implemented). `contactIds: "all"` targets every sms_contacts row.
  // ad-hoc, docs/CURRENT_TASK.md — targetType/targetClass/studentIds added
  // for the "class" and "students" modes; targetType defaults to "contacts"
  // server-side so this stays backward compatible with old callers.
  // -------------------------------------------------------------------------
  sendSmsBroadcast: (body: {
    targetType?: "contacts" | "class" | "students";
    contactIds?: number[] | "all";
    targetClass?: string;
    studentIds?: number[];
    message: string;
  }) => request<SmsBroadcastResult>("/sms/broadcast", { method: "POST", body: JSON.stringify(body) }),

  // Institution self-service platform-subscription billing (ad-hoc,
  // docs/CURRENT_TASK.md) — the institution pays ITS OWN monthly bill to
  // the platform operator's bKash account (routes/institutionBilling.js),
  // the reverse direction from getPaymentGatewayStatus above (which is
  // this institution's own gateway for collecting fees from guardians).
  getInstitutionBillingStatus: () => request<InstitutionBillingStatus>("/institution-billing/status"),

  createInstitutionBillingPayment: (amount: number, periodDays: number) =>
    request<BkashCheckoutStart>("/institution-billing/bkash/create", {
      method: "POST",
      body: JSON.stringify({ amount, periodDays }),
    }),

  executeInstitutionBillingPayment: (paymentID: string) =>
    request<{ ok: boolean; subscriptionEndsAt?: string; alreadyCompleted?: boolean; error?: string }>(
      "/institution-billing/bkash/execute",
      { method: "POST", body: JSON.stringify({ paymentID }) }
    ),

  // Phase 8F — SMS wallet top-up via the connected bKash gateway (see
  // routes/sms.js). Admin-initiated, same create→execute shape as the
  // guardian fee-payment flow below.
  createSmsTopupViaGateway: (amountTaka: number) =>
    request<BkashCheckoutStart>("/sms/topup-via-gateway/create", {
      method: "POST",
      body: JSON.stringify({ amountTaka }),
    }),

  executeSmsTopupViaGateway: (paymentID: string) =>
    request<{ ok: boolean; amountTaka?: number; alreadyCompleted?: boolean; error?: string }>(
      "/sms/topup-via-gateway/execute",
      { method: "POST", body: JSON.stringify({ paymentID }) }
    ),

  // -------------------------------------------------------------------------
  // Attendance device kiosk (docs/ATTENDANCE_DEVICE_PLAN.md, Phase 4) — no
  // staff/guardian session at all (see server/src/routes/deviceAttendance.js
  // header comment), just a public read polled by pages/kiosk/Kiosk.tsx.
  // request()'s credentials:"include"/CSRF header are harmless no-ops here
  // since a kiosk tablet never has an auth cookie to send.
  // -------------------------------------------------------------------------
  device: {
    pairKiosk: (deviceId: string, key: string) =>
      request<{ token: string }>(`/device/kiosk-pair/${deviceId}`, { method: "POST", headers: { "X-Kiosk-Key": key } }),
    getLatestPunch: (deviceId: string, token: string) =>
      request<KioskLatestPunchResponse>(`/device/latest-punch/${deviceId}`, { headers: { "X-Kiosk-Token": token } }),
  },

  // -------------------------------------------------------------------------
  // Attendance device management (docs/ATTENDANCE_DEVICE_SELFSERVICE_PLAN.md,
  // Phase 1A) — staff-authenticated CRUD for attendance_devices, wiring
  // server/src/routes/attendanceDevices.js's four endpoints. Not to be
  // confused with the public `device` namespace above (kiosk polling, no
  // session).
  // -------------------------------------------------------------------------
  attendanceDevices: {
    list: () => request<AttendanceDevice[]>("/attendance-devices"),
    create: (body: { deviceId: string; name?: string; location?: string; protocol?: AttendanceDeviceProtocol; testMode?: boolean }) =>
      request<AttendanceDeviceCreateResponse>("/attendance-devices", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    update: (id: number, body: { name?: string; location?: string; active?: boolean; testMode?: boolean }) =>
      request<AttendanceDevice>(`/attendance-devices/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    regenerateSecret: (id: number) =>
      request<AttendanceDeviceSecretResponse>(`/attendance-devices/${id}/regenerate-secret`, { method: "POST" }),
    // docs/ATTENDANCE_DEVICE_SELFSERVICE_PLAN.md, Phase 2C — polled by
    // ScanEnrollModal (components/ScanEnrollModal.tsx) every ~2s while its
    // modal is open, same 2s cadence as the kiosk's public polling.
    // docs/GATE_ACCESS_PLAN.md, ভাগ ৫ — machine command queue per device.
    kioskLink: (id: number) => request<{ path: string }>(`/attendance-devices/${id}/kiosk-link`, { method: "POST" }),
    kioskRevoke: (id: number) => request<{ ok: boolean }>(`/attendance-devices/${id}/kiosk-revoke`, { method: "POST" }),
    kioskOptions: (id: number, body: { hideMeta: boolean; from: string; to: string }) =>
      request<{ ok: boolean }>(`/attendance-devices/${id}/kiosk-options`, { method: "PUT", body: JSON.stringify(body) }),
    listCommands: (id: number) => request<DeviceCommandRow[]>(`/attendance-devices/${id}/commands`),
    // Plain request(), never queued offline: a late unlock would open the door to anyone.
    unlock: (id: number) =>
      request<{ ok: boolean; commandId: number }>(`/attendance-devices/${id}/unlock`, { method: "POST" }),
    retryFailedCommands: (id: number) =>
      request<{ ok: boolean; retried: number }>(`/attendance-devices/${id}/commands/retry`, { method: "POST" }),
    nearby: () => request<NearbyMachines>("/attendance-devices/nearby"),
    appPass: () => request<{ token: string }>("/attendance-devices/app-pass", { method: "POST" }),
    machineTests: () => request<MachineTest[]>("/attendance-devices/machine-tests"),
    machineTestsText: () => request<{ text: string }>("/attendance-devices/machine-tests/export"),
    saveMachineTest: (id: number, body: Pick<MachineTest, "model" | "shop" | "price" | "note">) =>
      request<{ ok: boolean }>(`/attendance-devices/machine-tests/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    deleteMachineTest: (id: number) => request<{ ok: boolean }>(`/attendance-devices/machine-tests/${id}`, { method: "DELETE" }),
    recent: (id: number) => request<MachineRecent>(`/attendance-devices/${id}/recent`),
    addPunches: (id: number, body: { type?: "fingerprint" | "card"; punches: { identifier: string; punchedAt?: string }[] }) =>
      request<{ saved: number; unknown: number; skipped: number }>(`/attendance-devices/${id}/punches`, { method: "POST", body: JSON.stringify(body) }),
    getLatestScan: (id: number) =>
      request<AttendanceDeviceLatestScanResponse>(`/attendance-devices/${id}/latest-scan`),
  },

  // -------------------------------------------------------------------------
  // Shift/schedule master data (docs/SHIFT_SCHEDULE_PLAN.md, Phase 2/3) —
  // wires routes/shifts.js (CRUD, no hard delete — active toggle only, see
  // that route's header comment) and routes/classShifts.js (whole-map
  // get/replace, same "send the entire map" shape as classOptions).
  // -------------------------------------------------------------------------
  shifts: {
    list: () => request<Shift[]>("/shifts"),
    create: (body: { name: string; nameEn?: string; startTime: string; endTime: string; graceMinutes?: number }) =>
      request<Shift>("/shifts", { method: "POST", body: JSON.stringify(body) }),
    update: (id: number, body: Partial<{ name: string; nameEn: string; startTime: string; endTime: string; graceMinutes: number; active: boolean }>) =>
      request<Shift>(`/shifts/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  },

  // docs/GATE_ACCESS_PLAN.md, ভাগ ১ — gate rule book (routes/gate.js).
  gate: {
    rules: () => request<GateRules>("/gate/rules"),
    saveSchedule: (schedule: GateSchedule) =>
      request<GateSchedule>("/gate/schedule", { method: "PUT", body: JSON.stringify(schedule) }),
    saveStaffDefault: (mode: "always" | "scheduled") =>
      request<{ staffDefault: "always" | "scheduled" }>("/gate/staff-default", { method: "PUT", body: JSON.stringify({ mode }) }),
    // ভাগ ২ — গেট চালু/বন্ধ
    status: () => request<GateStatus>("/gate/status"),
    open: (autoCloseAt: string | null) =>
      request<{ state: GateState; isOpen: boolean }>("/gate/open", { method: "POST", body: JSON.stringify({ autoCloseAt }) }),
    close: () => request<{ state: GateState; isOpen: boolean }>("/gate/close", { method: "POST", body: JSON.stringify({}) }),
    listAccess: () => request<GateAccessRow[]>("/gate/access"),
    setAccess: (body: { personType: "student" | "staff"; personId: number; mode: GateMode | "default" }) =>
      request<{ personType: string; personId: number; mode: string; name: string }>("/gate/access", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
  },

  // docs/GATE_ACCESS_PLAN.md, ভাগ ৩ — leave passes (routes/gatePasses.js).
  gatePasses: {
    list: (status: "active" | "expired" | "used" | "cancelled" | "all" = "active") =>
      request<GateLeavePass[]>(`/gate-passes?status=${status}`),
    create: (body: { studentId: number; minutes?: number; reason?: string }) =>
      request<GateLeavePass>("/gate-passes", { method: "POST", body: JSON.stringify(body) }),
    cancel: (id: number) => request<{ ok: boolean; id: number; status: string }>(`/gate-passes/${id}`, { method: "DELETE" }),
  },

  classShifts: {
    get: () => request<ClassShiftAssignment[]>("/class-shifts"),
    save: (assignments: ClassShiftAssignment[]) =>
      request<ClassShiftAssignment[]>("/class-shifts", { method: "PUT", body: JSON.stringify({ assignments }) }),
  },

  // -------------------------------------------------------------------------
  // Guardian Portal (Step 5) — separate session/cookie from the staff `api.*`
  // calls above (see /api/guardian-auth on the server, GuardianAuthContext on
  // the client). All guardian-portal pages call through this namespace only.
  // -------------------------------------------------------------------------
  guardian: {
    signup: (body: {
      guardianName: string;
      contactMobile?: string;
      contactEmail?: string;
      password: string;
      studentName: string;
      studentRoll: string;
      studentClass: string;
      guardianMobile: string;
    }) =>
      request<{ ok: boolean; status: "active" | "pending"; message?: string; user?: GuardianUser }>(
        "/guardian-auth/signup",
        { method: "POST", body: JSON.stringify(body) }
      ),

    login: (identifier: string, password: string) =>
      request<{ user: GuardianUser }>("/guardian-auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier, password }),
      }),

    logout: () => request<{ ok: boolean }>("/guardian-auth/logout", { method: "POST" }),

    me: () => request<{ user: GuardianUser }>("/guardian-auth/me"),

    addChild: (body: { studentName: string; studentRoll: string; studentClass: string; guardianMobile: string }) =>
      request<{ ok: boolean; status: "active" | "pending"; message: string }>("/guardian-auth/children", {
        method: "POST",
        body: JSON.stringify(body),
      }),

    getChildren: () => request<GuardianChild[]>("/guardian-auth/children"),

    getDashboard: () => request<GuardianDashboardData>("/guardian-auth/dashboard"),

    getAttendance: (studentId: number, month?: string) =>
      request<GuardianAttendanceResponse>(`/guardian-auth/students/${studentId}/attendance${month ? `?month=${month}` : ""}`),

    getResults: (studentId: number) => request<StudentResult[]>(`/guardian-auth/students/${studentId}/results`),

    getFeed: (type?: "notice" | "assignment" | "message") =>
      request<ClassPost[]>(`/guardian-auth/feed${type ? `?type=${type}` : ""}`),

    getFeedUnreadCount: () => request<{ count: number }>("/guardian-auth/feed/unread-count"),

    markFeedRead: (postId: number) => request<{ ok: boolean }>(`/guardian-auth/feed/${postId}/read`, { method: "POST" }),

    // Guardian Reminder Messenger (ad-hoc, docs/CURRENT_TASK.md) — read
    // side of admin-composed reminders. Same shape as getFeed/
    // getFeedUnreadCount/markFeedRead just above.
    getMessages: () => request<GuardianMessage[]>("/guardian-auth/messages"),

    getMessagesUnreadCount: () => request<{ count: number }>("/guardian-auth/messages/unread-count"),

    markMessageRead: (id: number) => request<{ ok: boolean }>(`/guardian-auth/messages/${id}/read`, { method: "POST" }),

    // Phase 8F — fee payment via the institution's own connected bKash
    // gateway (routes/guardianAuth.js's /students/:id/bkash/create + POST
    // /bkash/execute). Two-step: create() gets a checkout URL to redirect
    // to; execute() is called once bKash redirects back with a paymentID,
    // and is what actually finalizes the payment.
    createBkashPayment: (studentId: number, amount: number) =>
      request<BkashCheckoutStart>(`/guardian-auth/students/${studentId}/bkash/create`, {
        method: "POST",
        body: JSON.stringify({ amount }),
      }),

    executeBkashPayment: (paymentID: string) =>
      request<{ ok: boolean; receipt?: string; newDue?: number; alreadyCompleted?: boolean; error?: string }>(
        "/guardian-auth/bkash/execute",
        { method: "POST", body: JSON.stringify({ paymentID }) }
      ),

    // Push Notifications (docs/PUSH_NOTIFICATION_PLAN.md — Phase 3).
    // getVapidPublicKey() has no auth requirement server-side (see its
    // route comment) — called before we even know whether the guardian
    // wants to subscribe.
    getVapidPublicKey: () => request<{ publicKey: string | null }>("/guardian-auth/push/vapid-public-key"),

    subscribePush: (subscription: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
      request<{ ok: boolean }>("/guardian-auth/push/subscribe", {
        method: "POST",
        body: JSON.stringify(subscription),
      }),

    unsubscribePush: (endpoint: string) =>
      request<{ ok: boolean }>("/guardian-auth/push/subscribe", {
        method: "DELETE",
        body: JSON.stringify({ endpoint }),
      }),
  },

  // -------------------------------------------------------------------------
  // CCTV Integration (docs/CCTV_INTEGRATION_PLAN.md, Phase 6) — wires the
  // authenticated routes/cameras.js endpoints (Phase 2). Bridges and cameras
  // share the same "/cameras" router prefix:
  //   /cameras/bridges  — bridge CRUD
  //   /cameras          — camera CRUD
  //   /cameras/:id/stream-url — Phase 4 (stream proxy token)
  // -------------------------------------------------------------------------
  cameras: {
    // ── Bridges ──────────────────────────────────────────────────────────────
    listBridges: () => request<CameraBridge[]>("/cameras/bridges"),
    createBridge: (body: { deviceId: string; name: string; location?: string; tunnelUrl?: string }) =>
      request<CameraBridgeCreateResponse>("/cameras/bridges", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    updateBridge: (id: number, body: Partial<{ name: string; location: string; active: boolean; tunnelUrl: string }>) =>
      request<CameraBridge>(`/cameras/bridges/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    regenBridgeKey: (id: number) =>
      request<CameraBridgeRegenResponse>(`/cameras/bridges/${id}/regen-key`, { method: "POST" }),

    // ── Cameras ──────────────────────────────────────────────────────────────
    list: (bridgeDeviceId?: string) =>
      request<Camera[]>(`/cameras${bridgeDeviceId ? `?bridgeDeviceId=${encodeURIComponent(bridgeDeviceId)}` : ""}`),
    create: (
      body: { name: string; location?: string } & (
        | { source: "bridge"; bridgeDeviceId: string; streamPath: string }
        | { source: "imou"; imouDeviceId: string; imouChannelId: string }
      )
    ) =>
      request<Camera>("/cameras", { method: "POST", body: JSON.stringify(body) }),
    update: (id: number, body: Partial<{ name: string; location: string; bridgeDeviceId: string; streamPath: string; active: boolean }>) =>
      request<Camera>(`/cameras/${id}`, { method: "PATCH", body: JSON.stringify(body) }),

    // ── Imou account (docs/CAMERA_GUIDE.md) ──────────────────────────────────
    imouAccount: () => request<ImouAccount>("/cameras/imou"),
    connectImou: (body: { appId: string; appSecret: string }) =>
      request<ImouAccount>("/cameras/imou", { method: "PUT", body: JSON.stringify(body) }),
    disconnectImou: () => request<ImouAccount>("/cameras/imou", { method: "DELETE" }),
    imouUsage: () => request<ImouUsage>("/cameras/imou/usage"),
    imouDevices: () => request<ImouDevice[]>("/cameras/imou/devices"),

    // A short-lived signed link to the video, and after how many seconds to stop.
    getStreamUrl: (id: number, quality: CameraQuality) =>
      request<{ streamUrl: string; stopAfter: number }>(`/cameras/${id}/stream-url?quality=${quality}`),
    // Through the institution's own device (lib/ownServer.ts, lib/cameraHost.ts).
    ownServers: () => request<{ servers: { name: string; cameras: string[] }[] }>("/cameras/own"),
    ownToken: () => request<{ token: string; cameras: string[] }>("/cameras/own/token", { method: "POST" }),
    ownReady: (id: number) => request<{ ready: boolean; ice?: RTCIceServer[] }>(`/cameras/${id}/own/ready`, { method: "POST" }),
    watchOwn: (id: number, body: { offer: string; quality: CameraQuality }) =>
      request<{ answer?: string; error?: string }>(`/cameras/${id}/own`, { method: "POST", body: JSON.stringify(body) }),
    turn: (id: number, direction: CameraDirection) =>
      request<{ ok: boolean }>(`/cameras/${id}/turn`, { method: "POST", body: JSON.stringify({ direction }) }),

    // For the Android app's own camera screen.
    appToken: (id: number) => request<{ token: string }>(`/cameras/${id}/app-token`),

    // Siren: by hand, and the timetable.
    siren: (id: number, body: { on: boolean; seconds?: number; sound?: string }) =>
      request<{ ok: boolean; note: string }>(`/cameras/${id}/siren`, { method: "POST", body: JSON.stringify(body) }),
    /** One of our sounds through the camera's loudspeaker, sent by the server. */
    say: (id: number, body: { seconds: number; sound: string; sirenFirst: number; rounds: number }) =>
      request<{ ok: boolean; note: string }>(`/cameras/${id}/say`, { method: "POST", body: JSON.stringify(body) }),
    listAlarms: () => request<CameraAlarm[]>("/cameras/alarms"),
    saveAlarm: (id: number | null, body: CameraAlarmInput) =>
      request<CameraAlarm>(id ? `/cameras/alarms/${id}` : "/cameras/alarms", {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(body),
      }),
    deleteAlarm: (id: number) => request<{ ok: boolean }>(`/cameras/alarms/${id}`, { method: "DELETE" }),
    alarmPlan: () => request<{ alarms: CameraAlarm[]; holidays: string[] }>("/cameras/alarm-plan"),
    listAlarmSounds: () => request<AlarmSound[]>("/cameras/alarm-sounds"),
    addAlarmSound: (body: { name: string; data: string }) =>
      request<AlarmSound>("/cameras/alarm-sounds", { method: "POST", body: JSON.stringify(body) }),
    deleteAlarmSound: (id: number) => request<{ ok: boolean }>(`/cameras/alarm-sounds/${id}`, { method: "DELETE" }),
    alarmSoundFile: async (key: string) => {
      const res = await fetch(`${API}/cameras/alarm-sounds/${key}/file`, { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.arrayBuffer();
    },
    /** The camera's loudspeaker to its highest volume; false if it has no such setting. */
    loudest: (id: number) => request<{ done: boolean }>(`/cameras/${id}/loudest`, { method: "POST" }),
    /** Can this camera play sounds other than its siren? */
    ownSound: (id: number) => request<{ can: boolean }>(`/cameras/${id}/own-sound`),

    // Phase 8 — event timeline + acknowledge.
    listEvents: (params?: { cameraId?: number; unacknowledgedOnly?: boolean; limit?: number }) => {
      const qs = new URLSearchParams();
      if (params?.cameraId !== undefined) qs.set("cameraId", String(params.cameraId));
      if (params?.unacknowledgedOnly) qs.set("unacknowledgedOnly", "true");
      if (params?.limit !== undefined) qs.set("limit", String(params.limit));
      const q = qs.toString();
      return request<CameraEvent[]>(`/cameras/events${q ? `?${q}` : ""}`);
    },
    acknowledgeEvent: (id: number) =>
      request<CameraEvent>(`/cameras/events/${id}/acknowledge`, { method: "PATCH" }),
  },

  // প্ল্যাটফর্ম সুপার অ্যাডমিনকে বার্তা (docs/COMPANY_BACKUP_PLAN.md, ধাপ ৩-৩):
  // প্রতিষ্ঠানের Admin/Super Admin সমস্যা জানায়, উত্তর এখানেই পড়ে।
  support: {
    status: () => request<{ enabled: boolean }>("/support/status"),
    list: () => request<{ items: SupportThread[]; unread: number }>("/support/threads"),
    get: (id: number) => request<SupportThreadDetail>(`/support/threads/${id}`),
    create: (data: { subject: string; category: SupportCategory; body: string }) =>
      request<SupportThreadDetail>("/support/threads", { method: "POST", body: JSON.stringify(data) }),
    send: (id: number, body: string) =>
      request<SupportThreadDetail>(`/support/threads/${id}/messages`, { method: "POST", body: JSON.stringify({ body }) }),
    close: (id: number) => request<SupportThreadDetail>(`/support/threads/${id}/close`, { method: "POST" }),
  },

  // রিসাইকেল বিন (docs/COMPANY_BACKUP_PLAN.md, ধাপ ৪-খ): মোছা আইটেম ৩০ দিন ফেরানো যায়।
  recycleBin: {
    list: (type?: RecycleBinEntityType) =>
      request<RecycleBinList>(`/recycle-bin${type ? `?type=${encodeURIComponent(type)}` : ""}`),
    restore: (id: number) => request<RecycleBinRestoreResult>(`/recycle-bin/${id}/restore`, { method: "POST" }),
    // Super Admin only (server enforces it too).
    purge: (id: number) => request<{ ok: boolean }>(`/recycle-bin/${id}`, { method: "DELETE" }),
  },

  // শিক্ষাবর্ষের ক্লাস প্রমোশন — Admin + Super Admin (server enforces it too).
  // Deliberately plain request(), never requestOrQueue(): a bulk change must not wait in an offline queue.
  promotion: {
    preview: () => request<PromotionPreview>("/students/promotion/preview"),
    classStudents: (cls: string) =>
      request<PromotionClassStudent[]>(`/students/promotion/class-students?class=${encodeURIComponent(cls)}`),
    apply: (body: { academicYear: string; mappings: Record<string, string>; holdBackIds: number[] }) =>
      request<{ ok: boolean; academicYear: string; total: number; counts: { promoted: number; graduated: number; stayed: number } }>(
        "/students/promotion/apply",
        { method: "POST", body: JSON.stringify(body) }
      ),
    undo: () =>
      request<{ ok: boolean; academicYear: string; reverted: number; skipped: number }>("/students/promotion/undo", {
        method: "POST",
      }),
  },
};
