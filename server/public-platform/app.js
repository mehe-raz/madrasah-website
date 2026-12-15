// ============================================================================
// Super-Admin panel (Part 5 / 6). Plain JS, no framework/build step — this
// panel is served directly by Express (see server/src/index.js) and only
// ever talks to /api/platform/*, never to any tenant's own API.
// ============================================================================

const API = "/api/platform";
const root = document.getElementById("app");

// ---------------------------------------------------------------------------
// Small inline-SVG icon set. This file is plain JS (no React/build step —
// see the header comment), so client/src/lib/icons.ts's lucide-react map
// can't be imported here. These are hand-written outline paths in the same
// visual language (24x24 viewBox, 2px stroke, currentColor) so the panel
// still looks consistent with the rest of the app. No new dependency.
// ---------------------------------------------------------------------------
function svgIcon(paths, size) {
  return `<svg width="${size || 18}" height="${size || 18}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

const ICONS = {
  brand: svgIcon('<path d="M3 21h18"/><path d="M5 21V10.5L12 5l7 5.5V21"/><path d="M9 21v-6h6v6"/>', 26),
  mail: svgIcon('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 6-10 7L2 6"/>'),
  lock: svgIcon('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
  school: svgIcon('<path d="m4 6 8-4 8 4-8 4-8-4Z"/><path d="M4 6v10l8 4 8-4V6"/><path d="M12 10v10"/>', 20),
  checkCircle: svgIcon('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>', 20),
  hourglass: svgIcon('<path d="M5 2h14"/><path d="M5 22h14"/><path d="M6 2v2a6 6 0 0 0 6 6 6 6 0 0 0 6-6V2"/><path d="M6 22v-2a6 6 0 0 1 6-6 6 6 0 0 1 6 6v2"/>', 20),
  ban: svgIcon('<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>', 20),
  message: svgIcon('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', 15),
  smartphone: svgIcon('<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/>', 15),
  user: svgIcon('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>', 15),
  settings: svgIcon('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>', 15),
  database: svgIcon('<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>', 15),
  billing: svgIcon('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>', 15),
};

const STATUS_LABELS = {
  trial: "ট্রায়াল",
  active: "সক্রিয়",
  suspended: "সাসপেন্ড",
  cancelled: "বাতিল",
};

// Platform-admin roles (registry.platform_admins.role — see
// sql/registry_schema.sql for what each one is allowed to do).
const ROLE_LABELS = {
  super_admin: "সুপার এডমিন",
  admin: "এডমিন",
  manager: "ম্যানেজার",
};

let state = {
  admin: null,
  institutions: [],
  admins: [], // platform admins (Part 5.1) — only loaded/shown for super_admin
  settings: { defaultTrialDays: null }, // registry.platform_settings, loaded after login
  statusFilter: "",
  loading: true,
  error: "",
  info: "", // Part 6 — transient success message (expiry-scan / migration results)
  supportUnread: 0, // প্রতিষ্ঠানের নতুন (না-পড়া) বার্তার সংখ্যা — হেডারের "বার্তা" বোতামে ব্যাজ
  modal: null, // { type: 'create' | 'subscription' | 'audit' | 'payment' | 'migration' | 'admins', ... }
};

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // no body
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

// Same reusable ring spinner as the reload splash (classes defined in
// styles.css) — the only loading indicator used anywhere in this panel.
// Small variant, centered, for list/table loading placeholders.
function spinnerHtml() {
  return `
    <div style="display:flex; justify-content:center; padding:16px;">
      <div class="rs-orbit rs-orbit--sm">
        <div class="rs-ring rs-ring--r1"></div>
        <div class="rs-ring rs-ring--r2">
          <span class="rs-dot"></span>
          <span class="rs-dot"></span>
          <span class="rs-dot"></span>
          <span class="rs-dot"></span>
        </div>
        <div class="rs-ring rs-ring--r3"></div>
        <div class="rs-ring rs-ring--r4"></div>
        <div class="rs-ring rs-ring--r5"></div>
      </div>
    </div>
  `;
}

function fmtDateTime(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("bn-BD", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let size = n;
  let i = 0;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i += 1;
  }
  return `${size.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtDate(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("bn-BD", { year: "numeric", month: "short", day: "numeric" });
}

async function loadMe() {
  try {
    const { admin } = await api("/auth/me");
    state.admin = admin;
  } catch {
    state.admin = null;
  }
}

async function loadInstitutions() {
  state.loading = true;
  render();
  try {
    const qs = state.statusFilter ? `?status=${encodeURIComponent(state.statusFilter)}` : "";
    state.institutions = await api(`/institutions${qs}`);
    state.error = "";
  } catch (err) {
    state.error = err.message;
  } finally {
    state.loading = false;
    render();
  }
  // Best-effort — a stale/missing default-trial-days shouldn't block the
  // whole dashboard from loading, so this failure is swallowed rather than
  // set as state.error.
  try {
    state.settings = await api("/settings");
  } catch {
    // leave state.settings as-is
  }
  // Ad-hoc (docs/CURRENT_TASK.md) — best-effort, same reasoning as
  // state.settings just above: a gateway-status failure shouldn't block
  // the whole dashboard from loading.
  // Best-effort too: the unread-message badge on the header's "বার্তা" button.
  await loadSupportSummary();
  try {
    state.platformGateway = await api("/billing/gateway/status");
  } catch {
    // leave state.platformGateway as-is
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

function renderLogin() {
  root.innerHTML = `
    <div class="login-shell">
      <div class="login-card">
        <div class="brand-wrap">
          <div class="brand-mark">${ICONS.brand}</div>
          <h1>Super-Admin প্যানেল</h1>
          <p class="sub">প্ল্যাটফর্ম অ্যাডমিন লগইন — শুধু আপনার/আপনার টিমের জন্য</p>
        </div>
        ${state.error ? `<div class="error-box">${escapeHtml(state.error)}</div>` : ""}
        <form id="login-form">
          <label>ইমেইল</label>
          <div class="field-icon-wrap">
            <span class="icon">${ICONS.mail}</span>
            <input type="email" name="email" required autocomplete="username" placeholder="you@example.com" />
          </div>
          <label>পাসওয়ার্ড</label>
          <div class="field-icon-wrap">
            <span class="icon">${ICONS.lock}</span>
            <input type="password" name="password" required autocomplete="current-password" placeholder="••••••••" />
          </div>
          <div class="modal-actions" style="justify-content:stretch; margin-top:22px;">
            <button type="submit" style="width:100%;">লগইন করুন</button>
          </div>
        </form>
      </div>
    </div>
  `;
  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    state.error = "";
    try {
      const { admin } = await api("/auth/login", {
        method: "POST",
        body: { email: fd.get("email"), password: fd.get("password") },
      });
      state.admin = admin;
      await loadInstitutions();
    } catch (err) {
      state.error = err.message;
      render();
    }
  });
}

function institutionRow(inst) {
  const status = inst.status;
  const role = (state.admin && state.admin.role) || "super_admin";
  const isSuperAdmin = role === "super_admin";
  return `
    <tr data-id="${inst.id}">
      <td data-label="নাম">${escapeHtml(inst.name)}</td>
      <td class="mono" data-label="কোড">${escapeHtml(inst.code)}</td>
      <td class="mono muted" data-label="ডোমেইন">${inst.custom_domain ? escapeHtml(inst.custom_domain) : "—"}</td>
      <td data-label="স্ট্যাটাস"><span class="badge ${status}">${STATUS_LABELS[status] || status}</span></td>
      <td data-label="প্ল্যান">${escapeHtml(inst.plan)}${
        inst.billing_model
          ? ` <span class="muted">(${inst.billing_model === "student" ? "প্রতি স্টুডেন্ট" : "ফ্ল্যাট"}${inst.price_amount != null ? ` ৳${inst.price_amount}` : ""})</span>`
          : ""
      }</td>
      <td class="muted" data-label="ট্রায়াল শেষ">${fmtDate(inst.trial_ends_at)}</td>
      <td class="muted" data-label="সাবস্ক্রিপশন শেষ">${fmtDate(inst.subscription_ends_at)}</td>
      <td class="row-actions-cell">
        <div class="row-actions">
          <select class="status-select" data-id="${inst.id}">
            ${Object.entries(STATUS_LABELS)
              .map(([v, label]) => `<option value="${v}" ${v === status ? "selected" : ""}>${label}</option>`)
              .join("")}
          </select>
          <button class="small secondary apply-status" data-id="${inst.id}">আপডেট</button>
          <button class="small secondary open-subscription" data-id="${inst.id}">সাবস্ক্রিপশন</button>
          <button class="small secondary open-domain" data-id="${inst.id}">ডোমেইন</button>
          <button class="small secondary open-payment" data-id="${inst.id}">পেমেন্ট</button>
          <button class="link-btn open-audit" data-id="${inst.id}">লগ</button>
          ${isSuperAdmin ? `<button class="small danger open-delete" data-id="${inst.id}">মুছুন</button>` : ""}
        </div>
      </td>
    </tr>
  `;
}

function statCounts() {
  const list = state.institutions || [];
  return {
    total: list.length,
    active: list.filter((i) => i.status === "active").length,
    trial: list.filter((i) => i.status === "trial").length,
    suspended: list.filter((i) => i.status === "suspended" || i.status === "cancelled").length,
  };
}

function renderDashboard() {
  const counts = statCounts();
  const role = state.admin.role || "super_admin";
  const isSuperAdmin = role === "super_admin";
  const canManageInstitutions = role === "super_admin" || role === "admin";
  root.innerHTML = `
    <header class="topbar">
      <div class="brand-group">
        <div class="brand-mark">${ICONS.brand}</div>
        <h1>Super-Admin প্যানেল</h1>
      </div>
      <div class="who">
        <span class="name-chip">${escapeHtml(state.admin.name)}</span>
        <span class="role-chip role-${role}">${ROLE_LABELS[role] || role}</span>
        <span>${escapeHtml(state.admin.email)}</span>
        <button id="logout-btn" class="secondary small">লগআউট</button>
      </div>
    </header>
    <main>
      <div class="stat-grid">
        <div class="stat-card total">
          <div class="stat-icon">${ICONS.school}</div>
          <div><div class="stat-num">${counts.total}</div><div class="stat-label">মোট প্রতিষ্ঠান</div></div>
        </div>
        <div class="stat-card active">
          <div class="stat-icon">${ICONS.checkCircle}</div>
          <div><div class="stat-num">${counts.active}</div><div class="stat-label">সক্রিয়</div></div>
        </div>
        <div class="stat-card trial">
          <div class="stat-icon">${ICONS.hourglass}</div>
          <div><div class="stat-num">${counts.trial}</div><div class="stat-label">ট্রায়াল</div></div>
        </div>
        <div class="stat-card suspended">
          <div class="stat-icon">${ICONS.ban}</div>
          <div><div class="stat-num">${counts.suspended}</div><div class="stat-label">সাসপেন্ড/বাতিল</div></div>
        </div>
      </div>
      <div class="toolbar">
        <div class="filters">
          <select id="status-filter">
            <option value="">সব প্রতিষ্ঠান</option>
            ${Object.entries(STATUS_LABELS)
              .map(([v, label]) => `<option value="${v}" ${v === state.statusFilter ? "selected" : ""}>${label}</option>`)
              .join("")}
          </select>
          <button id="view-audit" class="secondary">সব অডিট লগ</button>
          <button id="run-expiry-scan" class="secondary">মেয়াদ স্ক্যান চালান</button>
          ${isSuperAdmin ? `<button id="open-migration" class="secondary">মাইগ্রেশন টুল</button>` : ""}
          <button id="open-backups" class="secondary">${ICONS.database} ব্যাকআপ স্বাস্থ্য</button>
          <button id="open-support" class="secondary">${ICONS.message} বার্তা${state.supportUnread > 0 ? ` <span class="sp-badge">${state.supportUnread}</span>` : ""}</button>
          ${canManageInstitutions ? `<button id="open-sms-topups" class="secondary">${ICONS.smartphone} SMS টপ-আপ</button>` : ""}
          ${isSuperAdmin ? `<button id="open-admins" class="secondary">${ICONS.user} এডমিন ম্যানেজমেন্ট</button>` : ""}
          ${canManageInstitutions ? `<button id="open-settings" class="secondary">${ICONS.settings} প্ল্যাটফর্ম সেটিংস</button>` : ""}
          ${isSuperAdmin ? `<button id="open-billing-gateway" class="secondary">${ICONS.billing} বিলিং গেটওয়ে</button>` : ""}
        </div>
        ${canManageInstitutions ? `<button id="new-institution">+ নতুন প্রতিষ্ঠান</button>` : ""}
      </div>
      ${state.error ? `<div class="error-box">${escapeHtml(state.error)}</div>` : ""}
      ${state.info ? `<div class="info-box">${escapeHtml(state.info)}</div>` : ""}
      <div class="card">
        ${
          state.loading
            ? spinnerHtml()
            : state.institutions.length === 0
            ? `<div class="empty-state"><span class="empty-icon">${ICONS.school}</span>কোনো প্রতিষ্ঠান পাওয়া যায়নি। "+ নতুন প্রতিষ্ঠান" দিয়ে যোগ করুন।</div>`
            : `<table>
                <thead>
                  <tr>
                    <th>নাম</th><th>কোড</th><th>ডোমেইন</th><th>স্ট্যাটাস</th><th>প্ল্যান</th>
                    <th>ট্রায়াল শেষ</th><th>সাবস্ক্রিপশন শেষ</th><th>অ্যাকশন</th>
                  </tr>
                </thead>
                <tbody>${state.institutions.map(institutionRow).join("")}</tbody>
              </table>`
        }
      </div>
    </main>
    ${state.modal ? renderModal() : ""}
  `;
  wireDashboardEvents();
}

function renderModal() {
  if (state.modal.type === "create") return renderCreateModal();
  if (state.modal.type === "subscription") return renderSubscriptionModal();
  if (state.modal.type === "domain") return renderDomainModal();
  if (state.modal.type === "audit") return renderAuditModal();
  if (state.modal.type === "payment") return renderPaymentModal();
  if (state.modal.type === "migration") return renderMigrationModal();
  if (state.modal.type === "delete") return renderDeleteModal();
  if (state.modal.type === "admins") return renderAdminsModal();
  if (state.modal.type === "settings") return renderSettingsModal();
  if (state.modal.type === "sms-topups") return renderSmsTopupsModal();
  if (state.modal.type === "backups") return renderBackupsModal();
  if (state.modal.type === "support") return renderSupportModal();
  if (state.modal.type === "backup-restore") return renderBackupRestoreModal();
  if (state.modal.type === "billing-gateway") return renderBillingGatewayModal();
  return "";
}

// ---------------------------------------------------------------------------
// প্ল্যাটফর্মের নিজস্ব bKash গেটওয়ে (ad-hoc, docs/CURRENT_TASK.md) — এটাই
// সেই গেটওয়ে যেটা দিয়ে প্রতিটা প্রতিষ্ঠান নিজের মাসিক সাবস্ক্রিপশন বিল
// পরিশোধ করে (client/src/modules/InstitutionBilling.tsx)। renderSettingsModal-
// এর ঠিক same connect-form প্যাটার্ন, শুধু ৪টা ক্রেডেনশিয়াল ফিল্ড।
// ---------------------------------------------------------------------------
function renderBillingGatewayModal() {
  const g = state.platformGateway;
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal">
        <h2>${ICONS.billing} প্ল্যাটফর্ম বিকাশ বিলিং গেটওয়ে</h2>
        <p class="sub">
          এটা আপনার (প্ল্যাটফর্ম অপারেটরের) নিজের bKash মার্চেন্ট/এজেন্ট অ্যাকাউন্ট — কোনো
          প্রতিষ্ঠানের না। কানেক্ট থাকলে প্রতিষ্ঠানগুলো তাদের মাসিক সাবস্ক্রিপশন বিল সরাসরি
          বিকাশে এই অ্যাকাউন্টে পরিশোধ করতে পারবে (নিজের প্রতিষ্ঠান-অ্যাডমিন প্যানেল থেকে)।
        </p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        <div class="status-box">
          স্ট্যাটাস:
          ${g && g.connected ? `<b style="color:#059669">কানেক্টেড</b>` : `<b style="color:#dc2626">কানেক্টেড না</b>`}
          ${g && g.lastCheckedAt ? ` — সর্বশেষ চেক: ${fmtDate(g.lastCheckedAt)}` : ""}
          ${g && !g.connected && g.lastError ? `<div class="error-box">${escapeHtml(g.lastError)}</div>` : ""}
          ${g && !g.configured ? `<div class="error-box">সার্ভারে GATEWAY_CREDENTIAL_KEY সেট করা নেই — কানেক্ট করার আগে এটা env var-এ বসাতে হবে।</div>` : ""}
        </div>
        <form id="billing-gateway-form">
          <label>App Key</label>
          <input name="appKey" required />
          <label>App Secret</label>
          <input name="appSecret" type="password" required />
          <label>Username</label>
          <input name="username" required />
          <label>Password</label>
          <input name="password" type="password" required />
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
            ${g && g.connected ? `<button type="button" class="secondary" id="billing-gateway-disconnect">ডিসকানেক্ট করুন</button>` : ""}
            <button type="submit">যাচাই করে কানেক্ট করুন</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderCreateModal() {
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal">
        <h2>নতুন প্রতিষ্ঠান</h2>
        <p class="sub">রেজিস্ট্রিতে যোগ + schema প্রভিশন + প্রথম Super Admin লগইন — সব একসাথে হবে।</p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        <form id="create-form">
          <label>প্রতিষ্ঠানের নাম *</label>
          <input name="name" required />
          <label>কোড (সাবডোমেইন) * — শুধু ছোট হাতের অক্ষর/সংখ্যা/হাইফেন</label>
          <input name="code" required pattern="[a-z][a-z0-9-]{1,30}" placeholder="al-madina" />
          <label>অ্যাডমিনের ইমেইল *</label>
          <input name="adminEmail" type="email" required />
          <label>অ্যাডমিনের পাসওয়ার্ড * (৮+ ক্যারেক্টার)</label>
          <input name="adminPassword" type="password" required minlength="8" />
          <label>অ্যাডমিনের নাম</label>
          <input name="adminName" placeholder="Super Admin" />
          <label>যোগাযোগের ফোন</label>
          <input name="contactPhone" />
          <label>প্ল্যান</label>
          <input name="plan" placeholder="basic" />
          <label>ট্রায়াল (দিন)</label>
          <input name="trialDays" type="number" min="0" placeholder="14" />
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বাতিল</button>
            <button type="submit" id="modal-submit">তৈরি করুন</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderSubscriptionModal() {
  const inst = state.institutions.find((i) => i.id === state.modal.institutionId);
  if (!inst) return "";
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal">
        <h2>সাবস্ক্রিপশন — ${escapeHtml(inst.name)}</h2>
        <p class="sub">প্ল্যান ও মেয়াদ পরিবর্তন করুন (ফাঁকা রাখলে অপরিবর্তিত থাকবে)।</p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        <form id="subscription-form">
          <label>প্ল্যান</label>
          <select name="plan">
            ${["basic", "standard", "pro", "premium"]
              .map((p) => `<option value="${p}" ${p === inst.plan ? "selected" : ""}>${p}</option>`)
              .join("")}
          </select>
          <label>সাবস্ক্রিপশন শেষের তারিখ</label>
          <input name="subscriptionEndsAt" type="date" value="${inst.subscription_ends_at ? String(inst.subscription_ends_at).slice(0, 10) : ""}" />
          <label>বিলিং মডেল</label>
          <select name="billingModel">
            <option value="">— অপরিবর্তিত —</option>
            <option value="student" ${inst.billing_model === "student" ? "selected" : ""}>প্রতি স্টুডেন্ট</option>
            <option value="flat" ${inst.billing_model === "flat" ? "selected" : ""}>ফ্ল্যাট রেট</option>
          </select>
          <label>মূল্য (৳) ${inst.billing_model === "student" ? "প্রতি স্টুডেন্ট/মাস" : inst.billing_model === "flat" ? "ফ্ল্যাট/মাস" : ""}</label>
          <input name="priceAmount" type="number" min="0" step="0.01" placeholder="${inst.price_amount != null ? inst.price_amount : "এখনো ঠিক হয়নি"}" />
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বাতিল</button>
            <button type="submit">সংরক্ষণ করুন</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderDomainModal() {
  const inst = state.institutions.find((i) => i.id === state.modal.institutionId);
  if (!inst) return "";
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal">
        <h2>কাস্টম ডোমেইন — ${escapeHtml(inst.name)}</h2>
        <p class="sub">
          প্রতিষ্ঠান নিজের ডোমেইন ব্যবহার করলে এখানে বসান (যেমন school.example.com)।
          এর আগে প্রতিষ্ঠানকে তাদের DNS-এ CNAME/A রেকর্ড আমাদের হোস্টিং-এর দিকে যোগ করতে হবে,
          এবং Vercel/Render-এ ডোমেইনটি "Add Domain" দিয়ে যোগ করতে হবে — এই ফর্ম শুধু আমাদের
          সিস্টেমকে বলে দেয় কোন প্রতিষ্ঠান এই ডোমেইনের মালিক। ফাঁকা রেখে সংরক্ষণ করলে কাস্টম
          ডোমেইন মুছে যাবে এবং শুধু সাবডোমেইন কাজ করবে।
        </p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        <form id="domain-form">
          <label>কাস্টম ডোমেইন</label>
          <input name="customDomain" value="${inst.custom_domain ? escapeHtml(inst.custom_domain) : ""}" placeholder="school.example.com" />
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বাতিল</button>
            <button type="submit">সংরক্ষণ করুন</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderDeleteModal() {
  const inst = state.institutions.find((i) => i.id === state.modal.institutionId);
  if (!inst) return "";
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal">
        <h2>প্রতিষ্ঠান মুছুন — ${escapeHtml(inst.name)}</h2>
        <p class="sub">এই প্রতিষ্ঠানের সব তথ্য (শিক্ষার্থী, পেমেন্ট, ইউজার, সব কিছু) স্থায়ীভাবে মুছে যাবে। এটি আর ফেরত আনা যাবে না।</p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        <form id="delete-form">
          <label>নিশ্চিত করতে প্রতিষ্ঠানের কোড লিখুন: <span class="mono">${escapeHtml(inst.code)}</span></label>
          <input name="confirmCode" required autocomplete="off" placeholder="${escapeHtml(inst.code)}" />
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বাতিল</button>
            <button type="submit" id="delete-submit" class="danger">স্থায়ীভাবে মুছুন</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderAuditModal() {
  const inst = state.modal.institutionId
    ? state.institutions.find((i) => i.id === state.modal.institutionId)
    : null;
  const logs = state.modal.logs || [];
  const page = state.modal.page || 1;
  const totalPages = state.modal.totalPages || 1;
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" style="max-width:560px;">
        <h2>অডিট লগ ${inst ? "— " + escapeHtml(inst.name) : "(সব প্রতিষ্ঠান)"}</h2>
        <form id="audit-filter-form" style="display:flex; gap:8px; flex-wrap:wrap; align-items:flex-end; margin-bottom:12px;">
          <label style="margin:0; font-size:12px;">শুরু<br /><input name="from" type="date" value="${escapeHtml(state.modal.from || "")}" /></label>
          <label style="margin:0; font-size:12px;">শেষ<br /><input name="to" type="date" value="${escapeHtml(state.modal.to || "")}" /></label>
          <button type="submit" class="secondary small">ফিল্টার করুন</button>
        </form>
        ${
          state.modal.loading
            ? spinnerHtml()
            : logs.length === 0
            ? `<p class="muted">কোনো লগ নেই।</p>`
            : `<div class="card" style="max-height:360px; overflow-y:auto;">
                <table>
                  <thead><tr><th>সময়</th><th>প্রতিষ্ঠান</th><th>অ্যাকশন</th><th>কে</th></tr></thead>
                  <tbody>
                    ${logs
                      .map(
                        (l) => `
                      <tr>
                        <td class="muted">${new Date(l.created_at).toLocaleString("bn-BD")}</td>
                        <td>${escapeHtml(l.institution_name || "—")}</td>
                        <td class="mono">${escapeHtml(l.action)}</td>
                        <td class="muted">${escapeHtml(l.actor_email || "—")}</td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
        <div class="modal-actions" style="justify-content:space-between;">
          <div class="pager">
            <button type="button" class="secondary small" id="audit-prev" ${page <= 1 ? "disabled" : ""}>আগের</button>
            <span class="muted" style="margin:0 8px;">${page} / ${totalPages} (মোট ${state.modal.total || 0})</span>
            <button type="button" class="secondary small" id="audit-next" ${page >= totalPages ? "disabled" : ""}>পরের</button>
          </div>
          <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
        </div>
      </div>
    </div>
  `;
}

function renderPaymentModal() {
  const inst = state.institutions.find((i) => i.id === state.modal.institutionId);
  if (!inst) return "";
  const payments = state.modal.payments || [];
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" style="max-width:520px;">
        <h2>পেমেন্ট — ${escapeHtml(inst.name)}</h2>
        <p class="sub">
          পেমেন্ট নিশ্চিত হওয়ার পর এখানে যোগ করুন (bKash/Nagad/ব্যাংক ইত্যাদি) — এটা
          স্বয়ংক্রিয়ভাবে সাবস্ক্রিপশনের মেয়াদ বাড়িয়ে দেবে ও অ্যাকাউন্ট সক্রিয় করে দেবে।
        </p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        <form id="payment-form">
          <label>পরিমাণ (টাকা) *</label>
          <input name="amount" type="number" step="0.01" min="0.01" required />
          <label>মাধ্যম</label>
          <select name="method">
            <option value="bkash">bKash</option>
            <option value="nagad">Nagad</option>
            <option value="bank">ব্যাংক</option>
            <option value="cash">নগদ (হাতে)</option>
            <option value="manual">অন্যান্য</option>
          </select>
          <label>রেফারেন্স / ট্রানজেকশন আইডি</label>
          <input name="reference" placeholder="TRX..." />
          <label>মেয়াদ (দিন)</label>
          <input name="periodDays" type="number" min="1" placeholder="30" />
          <label>নোট</label>
          <input name="note" />
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
            <button type="submit">পেমেন্ট রেকর্ড করুন</button>
          </div>
        </form>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:18px; flex-wrap:wrap;">
          <p class="sub" style="margin:0;">পূর্ববর্তী পেমেন্ট</p>
          <form id="payment-filter-form" style="display:flex; gap:8px; flex-wrap:wrap; align-items:flex-end; margin:0;">
            <label style="margin:0; font-size:12px;">শুরু<br /><input name="from" type="date" value="${escapeHtml(state.modal.from || "")}" /></label>
            <label style="margin:0; font-size:12px;">শেষ<br /><input name="to" type="date" value="${escapeHtml(state.modal.to || "")}" /></label>
            <button type="submit" class="secondary small">ফিল্টার করুন</button>
          </form>
        </div>
        ${
          state.modal.loading
            ? spinnerHtml()
            : payments.length === 0
            ? `<p class="muted">কোনো পেমেন্ট রেকর্ড নেই।</p>`
            : `<div class="card" style="max-height:220px; overflow-y:auto;">
                <table>
                  <thead><tr><th>তারিখ</th><th>পরিমাণ</th><th>মাধ্যম</th><th>মেয়াদ পর্যন্ত</th></tr></thead>
                  <tbody>
                    ${payments
                      .map(
                        (p) => `
                      <tr>
                        <td class="muted">${fmtDate(p.created_at)}</td>
                        <td>${escapeHtml(p.amount)} ${escapeHtml(p.currency)}</td>
                        <td class="mono">${escapeHtml(p.method)}</td>
                        <td class="muted">${fmtDate(p.covers_until)}</td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
        <div class="modal-actions" style="justify-content:space-between;">
          <div class="pager">
            <button type="button" class="secondary small" id="payment-prev" ${(state.modal.page || 1) <= 1 ? "disabled" : ""}>আগের</button>
            <span class="muted" style="margin:0 8px;">${state.modal.page || 1} / ${state.modal.totalPages || 1} (মোট ${state.modal.total || 0})</span>
            <button type="button" class="secondary small" id="payment-next" ${(state.modal.page || 1) >= (state.modal.totalPages || 1) ? "disabled" : ""}>পরের</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderMigrationModal() {
  const result = state.modal.result;
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" style="max-width:640px;">
        <h2>মাইগ্রেশন টুল</h2>
        <p class="sub">
          এই SQL প্রতিটা প্রতিষ্ঠানের (tenant) schema-তে আলাদা আলাদা করে চালানো হবে।
          idempotent SQL দিন (যেমন <span class="mono">ALTER TABLE ... ADD COLUMN IF NOT EXISTS ...</span>) —
          একটা প্রতিষ্ঠানে ব্যর্থ হলে বাকিগুলো তবুও চেষ্টা করা হবে।
        </p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        <form id="migration-form">
          <label>SQL</label>
          <textarea name="sql" rows="8" required placeholder="ALTER TABLE students ADD COLUMN IF NOT EXISTS ..."></textarea>
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
            <button type="submit" id="migration-submit">সব প্রতিষ্ঠানে চালান</button>
          </div>
        </form>
        ${
          result
            ? `<p class="sub" style="margin-top:18px;">ফলাফল — মোট ${result.total}টির মধ্যে ${result.succeeded.length}টি সফল</p>
               <div class="card" style="max-height:220px; overflow-y:auto;">
                 <table>
                   <thead><tr><th>কোড</th><th>ফলাফল</th></tr></thead>
                   <tbody>
                     ${result.succeeded
                       .map((t) => `<tr><td class="mono">${escapeHtml(t.code)}</td><td><span class="badge active">সফল</span></td></tr>`)
                       .join("")}
                     ${result.failed
                       .map(
                         (t) => `<tr><td class="mono">${escapeHtml(t.code)}</td>
                           <td><span class="badge suspended">ব্যর্থ</span> <span class="muted">${escapeHtml(t.error)}</span></td></tr>`
                       )
                       .join("")}
                   </tbody>
                 </table>
               </div>`
            : ""
        }
      </div>
    </div>
  `;
}

// Phase 8D — pending SMS-wallet top-up requests across every institution.
// Each row's Trx ID needs to be checked by hand against the operator's own
// bKash inbox before approving (see routes/platform.js's header comment on
// why this is the one place this panel reaches into a tenant schema).
function renderSmsTopupsModal() {
  const items = state.modal.items || [];
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" style="max-width:680px;">
        <h2>SMS ওয়ালেট — অপেক্ষমাণ টপ-আপ অনুরোধ</h2>
        <p class="sub">
          অনুমোদন করার আগে bKash ইনবক্সে Trx ID মিলিয়ে দেখুন — অনুমোদন করলে
          তাৎক্ষণিকভাবে ওই প্রতিষ্ঠানের SMS ব্যালেন্স যোগ হয়ে যাবে।
        </p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        ${state.modal.info ? `<div class="info-box">${escapeHtml(state.modal.info)}</div>` : ""}
        ${
          state.modal.loading
            ? spinnerHtml()
            : items.length === 0
            ? `<p class="muted">কোনো অপেক্ষমাণ অনুরোধ নেই।</p>`
            : `<div class="card" style="max-height:360px; overflow-y:auto;">
                <table>
                  <thead><tr><th>প্রতিষ্ঠান</th><th>পরিমাণ</th><th>Trx ID</th><th>তারিখ</th><th>অ্যাকশন</th></tr></thead>
                  <tbody>
                    ${items
                      .map(
                        (it) => `
                      <tr>
                        <td>${escapeHtml(it.institutionName)} <span class="muted">(${escapeHtml(it.institutionCode)})</span></td>
                        <td>৳${escapeHtml(it.amountTaka)}</td>
                        <td class="mono">${escapeHtml(it.reference)}</td>
                        <td class="muted">${fmtDate(it.createdAt)}</td>
                        <td class="row-actions-cell">
                          <div class="row-actions">
                            <button class="small sms-topup-approve" data-institution-id="${it.institutionId}" data-id="${it.id}">অনুমোদন</button>
                            <button class="small danger sms-topup-reject" data-institution-id="${it.institutionId}" data-id="${it.id}">বাতিল</button>
                          </div>
                        </td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
        <div class="modal-actions">
          <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
        </div>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// ব্যাকআপ স্বাস্থ্য (ধাপ ৩-১) — প্রতিটা প্রতিষ্ঠানের কোম্পানির নিজস্ব ব্যাকআপ
// কপির অবস্থা। শুধু দেখা + "এখনই কপি নিন"; ডাটা ফেরানো পরের ধাপে (৩-২)।
// ---------------------------------------------------------------------------
const BACKUP_LEVEL_LABEL = { green: "ঠিক আছে", yellow: "নজর দিন", red: "সমস্যা", none: "—" };

function backupTenantText(t) {
  if (!t) return `<span class="muted">জানা নেই (প্রথম কপির পর দেখাবে)</span>`;
  const yes = (v) => (v ? `<span class="bk-ok">✓</span>` : `<span class="bk-bad">✗</span>`);
  return `অটো ব্যাকআপ: ${yes(t.autoEnabled)} · Drive: ${yes(t.drive?.connected)} · ২য় Drive: ${yes(t.drive2?.connected)}
    <div class="muted">শেষ নিজস্ব ব্যাকআপ: ${fmtDateTime(t.lastBackupAt)}</div>`;
}

// ধাপ ৪-গ — মাসিক স্বয়ংক্রিয় রিস্টোর পরীক্ষার ঘর (নতুন কপিটা অস্থায়ী স্কিমায় ফেরানো হয়, শেষে রোলব্যাক)।
function restoreTestCell(rt) {
  if (!rt) return `<span class="muted">—</span>`;
  const problems = (rt.problems || []).slice(0, 3).map((p) => `<div class="muted">• ${escapeHtml(p)}</div>`).join("");
  const info =
    rt.lastStatus === "passed" || rt.lastPassedAt
      ? `<div class="muted">${rt.lastStatus === "passed" ? `${Number(rt.lastTables).toLocaleString("bn-BD")}টি টেবিল, ${Number(rt.lastRows).toLocaleString("bn-BD")} সারি ফেরানো গেছে` : ""}</div>`
      : "";
  return `
    <span class="bk-pill bk-${escapeHtml(rt.level)}">${BACKUP_LEVEL_LABEL[rt.level] || ""}</span>
    <div class="muted">${escapeHtml(rt.level === "green" ? "" : rt.message)}</div>
    <div class="muted">${rt.lastTestAt ? `শেষ পরীক্ষা: ${fmtDateTime(rt.lastTestAt)}` : ""}</div>
    ${info}${problems}`;
}

function backupRow(it, canRun, runningId, canRestore, testingId) {
  const busy = runningId === it.id;
  const testing = testingId === it.id;
  return `
    <tr>
      <td>
        ${escapeHtml(it.name)} <span class="muted">(${escapeHtml(it.code)})</span>
        <div><span class="badge ${escapeHtml(it.status)}">${STATUS_LABELS[it.status] || escapeHtml(it.status)}</span></div>
      </td>
      <td>
        <span class="bk-pill bk-${escapeHtml(it.level)}">${BACKUP_LEVEL_LABEL[it.level] || ""}</span>
        <div class="muted">${escapeHtml(it.level === "green" ? "" : it.message)}</div>
      </td>
      <td>
        ${fmtDateTime(it.lastSuccessAt)}
        <div class="muted">${it.lastSizeBytes ? `${fmtSize(it.lastSizeBytes)} · ${Number(it.lastRowCount).toLocaleString("bn-BD")} সারি` : ""}</div>
      </td>
      <td>${restoreTestCell(it.restoreTest)}</td>
      <td>${backupTenantText(it.tenant)}</td>
      <td class="row-actions-cell">
        <div class="row-actions">
          <button class="small secondary bk-files" data-id="${it.id}">কপির তালিকা</button>
          ${
            canRun && it.status !== "cancelled"
              ? `<button class="small bk-run" data-id="${it.id}" ${runningId || testingId ? "disabled" : ""}>${busy ? "চলছে…" : "এখনই কপি নিন"}</button>
                 <button class="small secondary bk-rtest" data-id="${it.id}" ${runningId || testingId ? "disabled" : ""}>${testing ? "পরীক্ষা চলছে…" : "রিস্টোর পরীক্ষা"}</button>`
              : ""
          }
          ${canRestore ? `<button class="small danger bk-restore" data-id="${it.id}">ডাটা ফেরান</button>` : ""}
        </div>
      </td>
    </tr>`;
}

function renderBackupsModal() {
  const m = state.modal;
  const data = m.data;
  const role = state.admin.role || "super_admin";
  const canRun = role === "super_admin" || role === "admin";
  const canRestore = role === "super_admin";
  const sum = data ? data.summary : null;
  const filesBox = m.files
    ? `<div class="card" style="margin-top:12px; max-height:220px; overflow-y:auto; padding:10px 14px;">
        <strong>${escapeHtml(m.files.institution.name)} — কোম্পানির কপি (${m.files.files.length}টি)</strong>
        ${
          m.files.files.length === 0
            ? `<p class="muted">এখনো কোনো কপি নেই।</p>`
            : `<table><thead><tr><th>ফাইল</th><th>তারিখ</th><th>আকার</th></tr></thead><tbody>${m.files.files
                .map((f) => `<tr><td class="mono">${escapeHtml(f.name)}</td><td>${fmtDateTime(f.createdTime)}</td><td>${fmtSize(f.size)}</td></tr>`)
                .join("")}</tbody></table>`
        }
      </div>`
    : m.filesLoading
    ? spinnerHtml()
    : "";
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" style="max-width:1180px;">
        <h2>${ICONS.database} ব্যাকআপ স্বাস্থ্য — কোম্পানির নিজস্ব কপি</h2>
        <p class="sub">
          প্রতি রাতে প্রতিটা প্রতিষ্ঠানের এনক্রিপ্ট করা একটা কপি কোম্পানির স্টোরেজে রাখা হয় — প্রতিষ্ঠান নিজে ব্যাকআপ
          চালু করুক বা না করুক। ${data ? `রাখা হয়: সাম্প্রতিক ${data.retention.keepRecent}টি + ${data.retention.keepMonthly}টি মাসিক।` : ""}
          প্রতি মাসে একবার সবচেয়ে নতুন কপিটা সত্যিই খুলে অস্থায়ীভাবে ফেরানো হয় (আসল ডাটায় হাত পড়ে না) — কপি যে কাজে লাগবে তার প্রমাণ।
        </p>
        ${m.error ? `<div class="error-box">${escapeHtml(m.error)}</div>` : ""}
        ${m.info ? `<div class="info-box">${escapeHtml(m.info)}</div>` : ""}
        ${
          m.loading
            ? spinnerHtml()
            : !data
            ? ""
            : `
          ${
            !data.configured
              ? `<div class="error-box">কোম্পানির ব্যাকআপ স্টোরেজ সেটআপ করা নেই — কোনো কপি নেওয়া হচ্ছে না। সার্ভারে এই ভ্যারিয়েবলগুলো দিন:
                  <div class="mono">${data.missing.map(escapeHtml).join(", ")}</div></div>`
              : ""
          }
          ${!data.multiTenant ? `<div class="info-box">এই ডিপ্লয়মেন্ট multi-tenant মোডে নেই, তাই কোম্পানির কপি নেওয়া হয় না।</div>` : ""}
          <div class="bk-summary">
            <span class="bk-pill bk-green">ঠিক আছে: ${sum.green}</span>
            <span class="bk-pill bk-yellow">নজর দিন: ${sum.yellow}</span>
            <span class="bk-pill bk-red">সমস্যা: ${sum.red}</span>
          </div>
          <div class="card" style="max-height:360px; overflow:auto;">
            ${
              data.items.length === 0
                ? `<p class="muted" style="padding:12px;">কোনো প্রতিষ্ঠান নেই।</p>`
                : `<table>
                    <thead><tr><th>প্রতিষ্ঠান</th><th>কোম্পানির কপি</th><th>শেষ সফল কপি</th><th>রিস্টোর পরীক্ষা (মাসিক)</th><th>প্রতিষ্ঠানের নিজের ব্যাকআপ</th><th>অ্যাকশন</th></tr></thead>
                    <tbody>${data.items.map((it) => backupRow(it, canRun, m.running, canRestore, m.testing)).join("")}</tbody>
                  </table>`
            }
          </div>
          ${filesBox}`
        }
        <div class="modal-actions">
          <button type="button" class="secondary" id="bk-refresh">রিফ্রেশ</button>
          <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
        </div>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// ডাটা ফেরান (ধাপ ৩-২) — কোম্পানির কপি থেকে প্রতিষ্ঠানের ডাটা ফেরানো। শুধু
// super_admin। ধাপ: ১) কপি বাছুন → ২) তুলনা দেখুন ও সেকশন বাছুন → ৩) প্রতিষ্ঠানের
// নাম টাইপ করে নিশ্চিত করুন। শুরুর আগে সার্ভার নিজে কোম্পানির স্টোরেজে বর্তমান
// ডাটার নিরাপত্তা-কপি নেয় (না পারলে রিস্টোর হয় না)।
// ---------------------------------------------------------------------------
const RESTORE_TABLE_LABELS = {
  students: "শিক্ষার্থী", attendance: "হাজিরা", payments: "পেমেন্ট/ফি", income: "আয়", expenses: "ব্যয়",
  hifz_logs: "হিফজ ট্র্যাকিং", settings: "সেটিংস", users: "ব্যবহারকারী (লগইন)", password_resets: "পাসওয়ার্ড রিসেট রিকোয়েস্ট",
  delete_requests: "মুছে ফেলার অনুমোদন", attendance_devices: "হাজিরা মেশিন", shifts: "শিফট", staff: "স্টাফ",
  staff_attendance: "স্টাফ হাজিরা", attendance_logs: "হাজিরা পাঞ্চ লগ", results: "রেজাল্ট", student_call_log: "শিক্ষার্থী কল লগ",
  receipt_counters: "রসিদ কাউন্টার", audit_logs: "অডিট লগ", admissions: "ভর্তি আবেদন", notifications: "নোটিফিকেশন",
  notification_reads: "নোটিফিকেশন পড়ার অবস্থা", guardian_accounts: "অভিভাবকের অ্যাকাউন্ট", guardian_students: "অভিভাবক-শিক্ষার্থী সংযোগ",
  teacher_class_assignments: "শিক্ষকের ক্লাস বরাদ্দ", class_shifts: "ক্লাসের শিফট", class_posts: "ক্লাস পোস্ট",
  class_post_reads: "ক্লাস পোস্ট পড়ার অবস্থা", guardian_reminders: "অভিভাবক রিমাইন্ডার", guardian_messages: "অভিভাবক বার্তা",
  guardian_push_subscriptions: "অভিভাবক পুশ সাবস্ক্রিপশন", admin_push_subscriptions: "অ্যাডমিন পুশ সাবস্ক্রিপশন",
  sms_wallets: "SMS ব্যালেন্স", sms_transactions: "SMS লেনদেন", institution_payment_gateways: "পেমেন্ট গেটওয়ে সেটিংস",
  bkash_payment_intents: "বিকাশ পেমেন্ট প্রচেষ্টা", own_sms_gateway: "নিজস্ব SMS গেটওয়ে", sms_contacts: "SMS কন্টাক্ট",
  sms_broadcast_logs: "SMS ব্রডকাস্ট লগ", camera_bridges: "ক্যামেরা ব্রিজ", cameras: "ক্যামেরা", gate_access: "গেট অ্যাক্সেস",
  leave_passes: "ছুটির পাস",
};

function restoreSelectedTables(m) {
  return Object.keys(m.selected || {}).filter((t) => m.selected[t]);
}

function renderBackupRestoreModal() {
  const m = state.modal;
  const inst = m.institution;
  const head = `
    <h2>${ICONS.database} ডাটা ফেরান — ${escapeHtml(inst.name)} <span class="muted">(${escapeHtml(inst.code)})</span></h2>
    <div class="error-box" style="margin:8px 0;">
      সাবধান: বাছাই করা সেকশনের <strong>বর্তমান ডাটা মুছে</strong> কপির ডাটা বসানো হবে — কপির পরে যোগ হওয়া তথ্য ওই সেকশনে হারিয়ে যাবে।
      শুরুর আগে সিস্টেম বর্তমান ডাটার একটা নিরাপত্তা-কপি কোম্পানির স্টোরেজে রাখবে (না পারলে রিস্টোর হবে না)।
      প্রতিষ্ঠানের Google Drive সংযোগ যেমন আছে তেমনই থাকবে।
    </div>
    ${m.error ? `<div class="error-box">${escapeHtml(m.error)}</div>` : ""}`;

  if (m.result) {
    const r = m.result;
    const rows = Object.entries(r.report.restoredRows || {})
      .map(([t, n]) => `<tr><td>${escapeHtml(RESTORE_TABLE_LABELS[t] || t)}</td><td>${Number(n).toLocaleString("bn-BD")} সারি</td></tr>`)
      .join("");
    return `
      <div class="modal-backdrop" id="modal-backdrop"><div class="modal" style="max-width:720px;">
        ${head}
        <div class="info-box">${escapeHtml(r.message)}</div>
        <p class="muted">নিরাপত্তা-কপি (ফেরানোর আগের অবস্থা): <span class="mono">${escapeHtml((r.safetyCopy || "").split("/").pop())}</span></p>
        <div class="card" style="max-height:240px; overflow:auto;"><table><thead><tr><th>সেকশন</th><th>ফেরানো হয়েছে</th></tr></thead><tbody>${rows}</tbody></table></div>
        ${(r.report.warnings || []).map((w) => `<p class="muted">${escapeHtml(w)}</p>`).join("")}
        <div class="modal-actions"><button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button></div>
      </div></div>`;
  }

  if (m.loading) {
    return `<div class="modal-backdrop" id="modal-backdrop"><div class="modal" style="max-width:720px;">${head}${spinnerHtml()}</div></div>`;
  }

  if (!m.preview) {
    const files = m.files || [];
    return `
      <div class="modal-backdrop" id="modal-backdrop"><div class="modal" style="max-width:720px;">
        ${head}
        <h3 style="margin:12px 0 6px;">১) কোন কপি থেকে ফেরাবেন?</h3>
        ${
          files.length === 0
            ? `<p class="muted">এই প্রতিষ্ঠানের কোনো কপি নেই।</p>`
            : `<div class="card" style="max-height:300px; overflow:auto; padding:6px 12px;">
                ${files
                  .map(
                    (f, i) => `
                  <label style="display:flex; gap:10px; align-items:center; padding:6px 0; cursor:pointer;">
                    <input type="radio" name="rs-file" class="rs-file" value="${escapeHtml(f.name)}" ${m.file === f.name ? "checked" : ""} />
                    <span>${fmtDateTime(f.createdTime)}${i === 0 ? ` <span class="badge active">সবচেয়ে নতুন</span>` : ""}
                      <span class="muted"> · ${fmtSize(f.size)}</span></span>
                  </label>`
                  )
                  .join("")}
              </div>`
        }
        <div class="modal-actions">
          <button type="button" class="secondary" id="modal-cancel">বাতিল</button>
          <button type="button" id="rs-preview" ${m.file ? "" : "disabled"}>তুলনা দেখুন →</button>
        </div>
      </div></div>`;
  }

  const p = m.preview;
  const tables = Object.keys(p.backupCounts || {});
  const selectedCount = restoreSelectedTables(m).length;
  const body = tables
    .map((t) => {
      const b = p.backupCounts[t] || 0;
      const c = p.currentCounts[t] || 0;
      const diff = b - c;
      const note = diff === 0 ? `<span class="muted">সমান</span>` : diff > 0 ? `<span class="bk-ok">+${diff.toLocaleString("bn-BD")} ফিরবে</span>` : `<span class="bk-bad">${Math.abs(diff).toLocaleString("bn-BD")} সারি হারাবে</span>`;
      return `<tr>
        <td><label style="display:flex; gap:8px; align-items:center; cursor:pointer;"><input type="checkbox" class="rs-table" data-table="${escapeHtml(t)}" ${m.selected[t] ? "checked" : ""} /> ${escapeHtml(RESTORE_TABLE_LABELS[t] || t)}</label></td>
        <td>${b.toLocaleString("bn-BD")}</td><td>${c.toLocaleString("bn-BD")}</td><td>${note}</td></tr>`;
    })
    .join("");
  return `
    <div class="modal-backdrop" id="modal-backdrop"><div class="modal" style="max-width:820px;">
      ${head}
      <h3 style="margin:12px 0 6px;">২) তুলনা ও সেকশন বাছাই</h3>
      <p class="muted">কপির সময়: ${fmtDateTime(p.exportedAt)}। যেসব সেকশনে সংখ্যা মিলছে না সেগুলো আগে থেকে বাছা আছে — শুধু যা দরকার তা-ই রাখুন (যেমন ছাত্র ও পেমেন্ট)।</p>
      ${(p.warnings || []).map((w) => `<p class="muted">${escapeHtml(w)}</p>`).join("")}
      <div style="margin:6px 0;"><button type="button" class="small secondary" id="rs-all">সব বাছুন</button> <button type="button" class="small secondary" id="rs-none">কোনোটাই নয়</button></div>
      <div class="card" style="max-height:300px; overflow:auto;">
        <table><thead><tr><th>সেকশন</th><th>কপিতে</th><th>এখন</th><th>ফেরালে</th></tr></thead><tbody>${body}</tbody></table>
      </div>
      <h3 style="margin:12px 0 6px;">৩) নিশ্চিত করুন</h3>
      <p>বাছাই করা সেকশন: <strong id="rs-count">${selectedCount}</strong>টি। চালিয়ে যেতে প্রতিষ্ঠানের নাম হুবহু লিখুন: <strong>${escapeHtml(inst.name)}</strong></p>
      <input type="text" id="rs-confirm" autocomplete="off" placeholder="${escapeHtml(inst.name)}" value="${escapeHtml(m.confirmName || "")}" />
      <div class="modal-actions">
        <button type="button" class="secondary" id="rs-back" ${m.busy ? "disabled" : ""}>← অন্য কপি বাছুন</button>
        <button type="button" class="secondary" id="modal-cancel" ${m.busy ? "disabled" : ""}>বাতিল</button>
        <button type="button" class="danger" id="rs-do" ${m.busy || !selectedCount || (m.confirmName || "").trim() !== inst.name.trim() ? "disabled" : ""}>${m.busy ? "ফেরানো হচ্ছে… (বন্ধ করবেন না)" : "ডাটা ফেরান"}</button>
      </div>
    </div></div>`;
}

async function openRestoreModal(id) {
  const item = (state.modal && state.modal.data && state.modal.data.items.find((i) => i.id === id)) || {};
  state.modal = {
    type: "backup-restore", institution: { id, name: item.name || "", code: item.code || "" },
    files: [], file: "", preview: null, selected: {}, confirmName: "", loading: true, busy: false, error: "", result: null,
  };
  render();
  try {
    const out = await api(`/backups/${id}/files`);
    state.modal.institution = out.institution;
    state.modal.files = out.files;
    state.modal.file = out.files[0] ? out.files[0].name : "";
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    state.modal.loading = false;
    render();
  }
}

async function previewRestore() {
  const m = state.modal;
  m.loading = true; m.error = "";
  render();
  try {
    const p = await api(`/backups/${m.institution.id}/restore-preview`, { method: "POST", body: { file: m.file } });
    m.preview = p;
    m.selected = {};
    for (const t of Object.keys(p.backupCounts || {})) {
      // pre-tick only sections that actually differ
      if ((p.backupCounts[t] || 0) !== (p.currentCounts[t] || 0)) m.selected[t] = true;
    }
  } catch (err) {
    m.error = err.message;
  } finally {
    m.loading = false;
    render();
  }
}

async function doRestore() {
  const m = state.modal;
  m.busy = true; m.error = "";
  render();
  try {
    m.result = await api(`/backups/${m.institution.id}/restore`, {
      method: "POST",
      body: { file: m.file, tables: restoreSelectedTables(m), confirmName: m.confirmName },
    });
  } catch (err) {
    m.error = err.message;
  } finally {
    m.busy = false;
    render();
  }
}

function adminRow(admin) {
  const isSelf = state.admin && admin.id === state.admin.id;
  return `
    <tr data-id="${admin.id}">
      <td data-label="নাম">
        <div style="font-weight:700;">${escapeHtml(admin.name)}${isSelf ? ` <span class="muted" style="font-weight:500;">(আপনি)</span>` : ""}</div>
        <div class="muted" style="font-size:12px;">${escapeHtml(admin.email)}</div>
      </td>
      <td data-label="রোল">
        <select class="admin-role-select" data-id="${admin.id}" ${isSelf ? "disabled" : ""}>
          ${Object.entries(ROLE_LABELS)
            .map(([v, label]) => `<option value="${v}" ${v === admin.role ? "selected" : ""}>${label}</option>`)
            .join("")}
        </select>
      </td>
      <td class="row-actions-cell">
        <div class="row-actions">
          <button class="small secondary apply-admin-role" data-id="${admin.id}" ${isSelf ? "disabled" : ""}>আপডেট</button>
          <button class="small danger open-delete-admin" data-id="${admin.id}" ${isSelf ? "disabled" : ""}>মুছুন</button>
        </div>
      </td>
    </tr>
  `;
}

function renderAdminsModal() {
  const admins = state.modal.admins || [];
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" style="max-width:640px;">
        <h2>এডমিন ম্যানেজমেন্ট</h2>
        <p class="sub">
          প্ল্যাটফর্ম প্যানেলে লগইন করতে পারা অ্যাকাউন্টগুলো। সুপার এডমিন সব কিছু করতে পারেন;
          এডমিন প্রতিষ্ঠান তৈরি/স্ট্যাটাস/সাবস্ক্রিপশন পরিবর্তন করতে পারেন কিন্তু মুছতে বা মাইগ্রেশন
          চালাতে পারেন না; ম্যানেজার শুধু দেখতে ও পেমেন্ট/মেয়াদ-স্ক্যান চালাতে পারেন।
        </p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        ${state.modal.info ? `<div class="info-box">${escapeHtml(state.modal.info)}</div>` : ""}
        ${
          state.modal.loading
            ? spinnerHtml()
            : `<div class="card" style="max-height:280px; overflow-y:auto;">
                <table>
                  <thead><tr><th>নাম / ইমেইল</th><th>রোল</th><th>অ্যাকশন</th></tr></thead>
                  <tbody>${admins.map(adminRow).join("")}</tbody>
                </table>
              </div>`
        }

        <p class="sub" style="margin-top:20px; font-weight:700; color:var(--text);">নতুন এডমিন যোগ করুন</p>
        <form id="create-admin-form">
          <label>নাম *</label>
          <input name="name" required />
          <label>ইমেইল *</label>
          <input name="email" type="email" required />
          <label>পাসওয়ার্ড * (৮+ ক্যারেক্টার)</label>
          <input name="password" type="password" required minlength="8" />
          <label>রোল</label>
          <select name="role">
            ${Object.entries(ROLE_LABELS)
              .map(([v, label]) => `<option value="${v}" ${v === "admin" ? "selected" : ""}>${label}</option>`)
              .join("")}
          </select>
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
            <button type="submit" id="create-admin-submit">যোগ করুন</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

function renderSettingsModal() {
  const days = state.settings && state.settings.defaultTrialDays;
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal">
        <h2>প্ল্যাটফর্ম সেটিংস</h2>
        <p class="sub">
          এই সংখ্যাটা নতুন কোনো প্রতিষ্ঠান নিজে সাইন-আপ করে (পাবলিক সাইনআপ চালু হলে) অ্যাকাউন্ট
          খুললে কয়দিন ট্রায়ালে থাকবে তা ঠিক করে দেয়। এখানে যেকোনো সময় বদলাতে পারবেন — আগে থেকে
          তৈরি হওয়া প্রতিষ্ঠানের ট্রায়াল-মেয়াদে কোনো প্রভাব পড়বে না, শুধু নতুনগুলোর জন্য প্রযোজ্য।
        </p>
        ${state.modal.error ? `<div class="error-box">${escapeHtml(state.modal.error)}</div>` : ""}
        <form id="settings-form">
          <label>ডিফল্ট ট্রায়াল (দিন)</label>
          <input name="days" type="number" min="1" max="365" required value="${days != null ? days : ""}" />
          <div class="modal-actions">
            <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
            <button type="submit">সংরক্ষণ করুন</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function closeModal() {
  state.modal = null;
  render();
}

function wireDashboardEvents() {
  document.getElementById("logout-btn").addEventListener("click", async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    state.admin = null;
    state.institutions = [];
    render();
  });

  document.getElementById("status-filter").addEventListener("change", (e) => {
    state.statusFilter = e.target.value;
    loadInstitutions();
  });

  const newInstitutionBtn = document.getElementById("new-institution");
  if (newInstitutionBtn) {
    newInstitutionBtn.addEventListener("click", () => {
      state.modal = { type: "create", error: "" };
      render();
    });
  }

  document.getElementById("view-audit").addEventListener("click", () => openAuditModal(null));

  document.getElementById("run-expiry-scan").addEventListener("click", async (e) => {
    const btn = e.target;
    btn.disabled = true;
    state.error = "";
    state.info = "";
    try {
      const { suspended } = await api("/billing/expiry-scan", { method: "POST" });
      state.info = suspended.length
        ? `মেয়াদ শেষ হওয়ায় ${suspended.length}টি প্রতিষ্ঠান সাসপেন্ড করা হয়েছে: ${suspended.map((i) => i.code).join(", ")}`
        : "মেয়াদ শেষ হওয়া কোনো প্রতিষ্ঠান পাওয়া যায়নি।";
      await loadInstitutions();
    } catch (err) {
      state.error = err.message;
      render();
    } finally {
      btn.disabled = false;
    }
  });

  const openMigrationBtn = document.getElementById("open-migration");
  if (openMigrationBtn) {
    openMigrationBtn.addEventListener("click", () => {
      state.modal = { type: "migration", error: "", result: null };
      render();
    });
  }

  const openAdminsBtn = document.getElementById("open-admins");
  if (openAdminsBtn) {
    openAdminsBtn.addEventListener("click", () => openAdminsModal());
  }

  const openBackupsBtn = document.getElementById("open-backups");
  if (openBackupsBtn) openBackupsBtn.addEventListener("click", () => openBackupsModal());
  const openSupportBtn = document.getElementById("open-support");
  if (openSupportBtn) openSupportBtn.addEventListener("click", () => openSupportModal());
  bindSupportModal(root);
  root.querySelectorAll(".bk-restore").forEach((btn) => {
    btn.addEventListener("click", () => openRestoreModal(Number(btn.dataset.id)));
  });
  root.querySelectorAll(".rs-file").forEach((r) => {
    r.addEventListener("change", () => {
      state.modal.file = r.value;
      const go = document.getElementById("rs-preview");
      if (go) go.disabled = false;
    });
  });
  const rsPreview = document.getElementById("rs-preview");
  if (rsPreview) rsPreview.addEventListener("click", () => previewRestore());
  // Checkbox/typing handlers update state + the button in place (no full
  // re-render) so the page doesn't flicker or lose the text cursor.
  const rsSync = () => {
    const m = state.modal;
    const count = restoreSelectedTables(m).length;
    const c = document.getElementById("rs-count");
    if (c) c.textContent = String(count);
    const go = document.getElementById("rs-do");
    if (go) go.disabled = m.busy || !count || (m.confirmName || "").trim() !== m.institution.name.trim();
  };
  root.querySelectorAll(".rs-table").forEach((cb) => {
    cb.addEventListener("change", () => {
      state.modal.selected[cb.dataset.table] = cb.checked;
      rsSync();
    });
  });
  const rsSetAll = (v) => {
    root.querySelectorAll(".rs-table").forEach((cb) => {
      cb.checked = v;
      state.modal.selected[cb.dataset.table] = v;
    });
    rsSync();
  };
  const rsAll = document.getElementById("rs-all");
  if (rsAll) rsAll.addEventListener("click", () => rsSetAll(true));
  const rsNone = document.getElementById("rs-none");
  if (rsNone) rsNone.addEventListener("click", () => rsSetAll(false));
  const rsConfirm = document.getElementById("rs-confirm");
  if (rsConfirm) {
    rsConfirm.addEventListener("input", () => {
      state.modal.confirmName = rsConfirm.value;
      rsSync();
    });
  }
  const rsBack = document.getElementById("rs-back");
  if (rsBack) rsBack.addEventListener("click", () => { state.modal.preview = null; state.modal.confirmName = ""; state.modal.error = ""; render(); });
  const rsDo = document.getElementById("rs-do");
  if (rsDo) rsDo.addEventListener("click", () => doRestore());

  const bkRefresh = document.getElementById("bk-refresh");
  if (bkRefresh) bkRefresh.addEventListener("click", () => refreshBackupsModal());
  root.querySelectorAll(".bk-files").forEach((btn) => {
    btn.addEventListener("click", () => openBackupFiles(Number(btn.dataset.id)));
  });
  root.querySelectorAll(".bk-run").forEach((btn) => {
    btn.addEventListener("click", () => runBackupNow(Number(btn.dataset.id)));
  });
  root.querySelectorAll(".bk-rtest").forEach((btn) => {
    btn.addEventListener("click", () => runRestoreTestNow(Number(btn.dataset.id)));
  });

  const openSmsTopupsBtn = document.getElementById("open-sms-topups");
  if (openSmsTopupsBtn) {
    openSmsTopupsBtn.addEventListener("click", () => openSmsTopupsModal());
  }

  root.querySelectorAll(".sms-topup-approve").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await api(`/sms-topups/${btn.dataset.institutionId}/${btn.dataset.id}/approve`, { method: "POST" });
        await refreshSmsTopupsModal("টপ-আপ অনুমোদন করা হয়েছে, ব্যালেন্স যোগ হয়েছে।");
      } catch (err) {
        state.modal.error = err.message;
        btn.disabled = false;
        render();
      }
    });
  });

  root.querySelectorAll(".sms-topup-reject").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await api(`/sms-topups/${btn.dataset.institutionId}/${btn.dataset.id}/reject`, { method: "POST" });
        await refreshSmsTopupsModal("অনুরোধটি বাতিল করা হয়েছে।");
      } catch (err) {
        state.modal.error = err.message;
        btn.disabled = false;
        render();
      }
    });
  });

  const openSettingsBtn = document.getElementById("open-settings");
  if (openSettingsBtn) {
    openSettingsBtn.addEventListener("click", () => {
      state.modal = { type: "settings", error: "" };
      render();
    });
  }

  const openBillingGatewayBtn = document.getElementById("open-billing-gateway");
  if (openBillingGatewayBtn) {
    openBillingGatewayBtn.addEventListener("click", () => {
      state.modal = { type: "billing-gateway", error: "" };
      render();
    });
  }

  root.querySelectorAll(".apply-status").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.dataset.id);
      const select = root.querySelector(`.status-select[data-id="${id}"]`);
      btn.disabled = true;
      try {
        await api(`/institutions/${id}/status`, { method: "PATCH", body: { status: select.value } });
        await loadInstitutions();
      } catch (err) {
        state.error = err.message;
        render();
      }
    });
  });

  root.querySelectorAll(".open-subscription").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.modal = { type: "subscription", institutionId: Number(btn.dataset.id), error: "" };
      render();
    });
  });

  root.querySelectorAll(".open-domain").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.modal = { type: "domain", institutionId: Number(btn.dataset.id), error: "" };
      render();
    });
  });

  root.querySelectorAll(".open-audit").forEach((btn) => {
    btn.addEventListener("click", () => openAuditModal(Number(btn.dataset.id)));
  });

  root.querySelectorAll(".open-payment").forEach((btn) => {
    btn.addEventListener("click", () => openPaymentModal(Number(btn.dataset.id)));
  });

  root.querySelectorAll(".open-delete").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.modal = { type: "delete", institutionId: Number(btn.dataset.id), error: "" };
      render();
    });
  });

  const backdrop = document.getElementById("modal-backdrop");
  if (backdrop) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop && !(state.modal && state.modal.busy)) closeModal();
    });
    const cancelBtn = document.getElementById("modal-cancel");
    if (cancelBtn) cancelBtn.addEventListener("click", () => { if (!(state.modal && state.modal.busy)) closeModal(); });
  }

  const createForm = document.getElementById("create-form");
  if (createForm) {
    createForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(createForm);
      const body = Object.fromEntries(fd.entries());
      if (body.trialDays) body.trialDays = Number(body.trialDays);
      else delete body.trialDays;
      Object.keys(body).forEach((k) => { if (body[k] === "") delete body[k]; });
      const submitBtn = document.getElementById("modal-submit");
      submitBtn.disabled = true;
      try {
        await api("/institutions", { method: "POST", body });
        closeModal();
        await loadInstitutions();
      } catch (err) {
        state.modal.error = err.message;
        render();
      }
    });
  }

  const subForm = document.getElementById("subscription-form");
  if (subForm) {
    subForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(subForm);
      const body = {};
      if (fd.get("plan")) body.plan = fd.get("plan");
      if (fd.get("subscriptionEndsAt")) body.subscriptionEndsAt = fd.get("subscriptionEndsAt");
      if (fd.get("billingModel")) body.billingModel = fd.get("billingModel");
      if (fd.get("priceAmount")) body.priceAmount = fd.get("priceAmount");
      try {
        await api(`/institutions/${state.modal.institutionId}/subscription`, {
          method: "PATCH",
          body,
        });
        closeModal();
        await loadInstitutions();
      } catch (err) {
        state.modal.error = err.message;
        render();
      }
    });
  }

  const settingsForm = document.getElementById("settings-form");
  if (settingsForm) {
    settingsForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(settingsForm);
      try {
        state.settings = await api("/settings/default-trial-days", {
          method: "PATCH",
          body: { days: Number(fd.get("days")) },
        });
        closeModal();
      } catch (err) {
        state.modal.error = err.message;
        render();
      }
    });
  }

  const billingGatewayForm = document.getElementById("billing-gateway-form");
  if (billingGatewayForm) {
    billingGatewayForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(billingGatewayForm);
      try {
        await api("/billing/gateway/connect", {
          method: "POST",
          body: {
            appKey: fd.get("appKey"),
            appSecret: fd.get("appSecret"),
            username: fd.get("username"),
            password: fd.get("password"),
          },
        });
        state.platformGateway = await api("/billing/gateway/status");
        closeModal();
      } catch (err) {
        state.modal.error = err.message;
        render();
      }
    });
  }

  const billingGatewayDisconnectBtn = document.getElementById("billing-gateway-disconnect");
  if (billingGatewayDisconnectBtn) {
    billingGatewayDisconnectBtn.addEventListener("click", async () => {
      billingGatewayDisconnectBtn.disabled = true;
      try {
        await api("/billing/gateway/disconnect", { method: "POST" });
        state.platformGateway = await api("/billing/gateway/status");
        closeModal();
      } catch (err) {
        state.modal.error = err.message;
        billingGatewayDisconnectBtn.disabled = false;
        render();
      }
    });
  }

  const domainForm = document.getElementById("domain-form");
  if (domainForm) {
    domainForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(domainForm);
      const customDomain = (fd.get("customDomain") || "").trim();
      try {
        await api(`/institutions/${state.modal.institutionId}/domain`, {
          method: "PATCH",
          body: { customDomain: customDomain || null },
        });
        closeModal();
        await loadInstitutions();
      } catch (err) {
        state.modal.error = err.message;
        render();
      }
    });
  }

  const paymentForm = document.getElementById("payment-form");
  if (paymentForm) {
    paymentForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(paymentForm);
      const body = Object.fromEntries(fd.entries());
      if (body.periodDays) body.periodDays = Number(body.periodDays);
      else delete body.periodDays;
      Object.keys(body).forEach((k) => { if (body[k] === "") delete body[k]; });
      try {
        await api(`/institutions/${state.modal.institutionId}/payments`, { method: "POST", body });
        await openPaymentModal(state.modal.institutionId, { page: 1, from: state.modal.from, to: state.modal.to });
        await loadInstitutions();
      } catch (err) {
        state.modal.error = err.message;
        render();
      }
    });
  }

  const paymentFilterForm = document.getElementById("payment-filter-form");
  if (paymentFilterForm) {
    paymentFilterForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(paymentFilterForm);
      openPaymentModal(state.modal.institutionId, { page: 1, from: fd.get("from") || "", to: fd.get("to") || "" });
    });
  }
  const paymentPrevBtn = document.getElementById("payment-prev");
  if (paymentPrevBtn) {
    paymentPrevBtn.addEventListener("click", () => {
      openPaymentModal(state.modal.institutionId, {
        page: Math.max(1, (state.modal.page || 1) - 1),
        from: state.modal.from,
        to: state.modal.to,
      });
    });
  }
  const paymentNextBtn = document.getElementById("payment-next");
  if (paymentNextBtn) {
    paymentNextBtn.addEventListener("click", () => {
      openPaymentModal(state.modal.institutionId, {
        page: Math.min(state.modal.totalPages || 1, (state.modal.page || 1) + 1),
        from: state.modal.from,
        to: state.modal.to,
      });
    });
  }

  const auditFilterForm = document.getElementById("audit-filter-form");
  if (auditFilterForm) {
    auditFilterForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(auditFilterForm);
      openAuditModal(state.modal.institutionId, { page: 1, from: fd.get("from") || "", to: fd.get("to") || "" });
    });
  }
  const auditPrevBtn = document.getElementById("audit-prev");
  if (auditPrevBtn) {
    auditPrevBtn.addEventListener("click", () => {
      openAuditModal(state.modal.institutionId, {
        page: Math.max(1, (state.modal.page || 1) - 1),
        from: state.modal.from,
        to: state.modal.to,
      });
    });
  }
  const auditNextBtn = document.getElementById("audit-next");
  if (auditNextBtn) {
    auditNextBtn.addEventListener("click", () => {
      openAuditModal(state.modal.institutionId, {
        page: Math.min(state.modal.totalPages || 1, (state.modal.page || 1) + 1),
        from: state.modal.from,
        to: state.modal.to,
      });
    });
  }

  const deleteForm = document.getElementById("delete-form");
  if (deleteForm) {
    deleteForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(deleteForm);
      const submitBtn = document.getElementById("delete-submit");
      submitBtn.disabled = true;
      try {
        await api(`/institutions/${state.modal.institutionId}`, {
          method: "DELETE",
          body: { confirmCode: fd.get("confirmCode") },
        });
        closeModal();
        await loadInstitutions();
      } catch (err) {
        state.modal.error = err.message;
        submitBtn.disabled = false;
        render();
      }
    });
  }

  const migrationForm = document.getElementById("migration-form");
  if (migrationForm) {
    migrationForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(migrationForm);
      const submitBtn = document.getElementById("migration-submit");
      submitBtn.disabled = true;
      state.modal.error = "";
      try {
        const result = await api("/migrations/run", { method: "POST", body: { sql: fd.get("sql") } });
        state.modal.result = result;
        render();
      } catch (err) {
        state.modal.error = err.message;
        render();
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  const createAdminForm = document.getElementById("create-admin-form");
  if (createAdminForm) {
    createAdminForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(createAdminForm);
      const body = Object.fromEntries(fd.entries());
      const submitBtn = document.getElementById("create-admin-submit");
      submitBtn.disabled = true;
      state.modal.error = "";
      try {
        await api("/admins", { method: "POST", body });
        createAdminForm.reset();
        await refreshAdminsModal();
      } catch (err) {
        state.modal.error = err.message;
        render();
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  root.querySelectorAll(".apply-admin-role").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.dataset.id);
      const select = root.querySelector(`.admin-role-select[data-id="${id}"]`);
      btn.disabled = true;
      state.modal.error = "";
      try {
        await api(`/admins/${id}`, { method: "PATCH", body: { role: select.value } });
        state.modal.info = "রোল আপডেট হয়েছে।";
        await refreshAdminsModal();
      } catch (err) {
        state.modal.error = err.message;
        render();
      }
    });
  });

  root.querySelectorAll(".open-delete-admin").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.dataset.id);
      if (!window.confirm("এই এডমিন অ্যাকাউন্টটি স্থায়ীভাবে মুছে ফেলতে চান?")) return;
      btn.disabled = true;
      state.modal.error = "";
      try {
        await api(`/admins/${id}`, { method: "DELETE" });
        await refreshAdminsModal();
      } catch (err) {
        state.modal.error = err.message;
        render();
      }
    });
  });
}

async function openBackupsModal() {
  state.modal = { type: "backups", data: null, loading: true, error: "", info: "", files: null, filesLoading: false, running: null, testing: null };
  render();
  await refreshBackupsModal();
}

// Reloads the health list into the already-open modal (keeps it open).
async function refreshBackupsModal(info) {
  const prev = state.modal;
  if (!prev || prev.type !== "backups") return;
  state.modal = { ...prev, loading: !prev.data, error: "", info: info || "" };
  render();
  try {
    state.modal.data = await api("/backups/status");
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    state.modal.loading = false;
    render();
  }
}

async function openBackupFiles(id) {
  state.modal = { ...state.modal, files: null, filesLoading: true, error: "", info: "" };
  render();
  try {
    state.modal.files = await api(`/backups/${id}/files`);
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    state.modal.filesLoading = false;
    render();
  }
}

async function runBackupNow(id) {
  state.modal = { ...state.modal, running: id, error: "", info: "" };
  render();
  let info = "";
  try {
    const out = await api(`/backups/${id}/run`, { method: "POST" });
    info = out.result && out.result.status === "unchanged" ? "কপি নেওয়া হয়েছে।" : "নতুন কপি নেওয়া হয়েছে।";
  } catch (err) {
    state.modal = { ...state.modal, running: null, error: err.message };
    render();
    await refreshBackupsModal();
    return;
  }
  state.modal = { ...state.modal, running: null, files: null };
  await refreshBackupsModal(info);
}

// ---------------------------------------------------------------------------
// প্রতিষ্ঠানের বার্তা (support inbox) — প্রতিষ্ঠান নিজের অ্যাপ থেকে প্ল্যাটফর্ম
// সুপার অ্যাডমিনকে বার্তা পাঠায় (server/src/routes/support.js); এখানে পড়া,
// উত্তর দেওয়া আর বন্ধ করা যায়। উত্তর/বন্ধ করা শুধু super_admin ও admin;
// read-only "manager" শুধু পড়তে পারে। সার্ভার: routes/platform.js (/support/*)।
// ---------------------------------------------------------------------------
const SUPPORT_CATEGORY = { data: "ডাটা সমস্যা", billing: "বিলিং", technical: "কারিগরি", other: "অন্যান্য" };
const SUPPORT_STATUS = {
  open: { label: "উত্তরের অপেক্ষায়", cls: "bk-yellow" },
  answered: { label: "উত্তর দেওয়া হয়েছে", cls: "bk-green" },
  closed: { label: "বন্ধ", cls: "bk-none" },
};
const SUPPORT_FILTERS = [
  ["active", "চলমান"],
  ["open", "উত্তরের অপেক্ষায়"],
  ["answered", "উত্তর দেওয়া হয়েছে"],
  ["closed", "বন্ধ"],
  ["all", "সব"],
];

function supportPill(status) {
  const s = SUPPORT_STATUS[status] || SUPPORT_STATUS.open;
  return `<span class="bk-pill ${s.cls}">${s.label}</span>`;
}

function canReplySupport() {
  const role = state.admin?.role || "super_admin";
  return role === "super_admin" || role === "admin";
}

async function loadSupportSummary() {
  try {
    const out = await api("/support/threads?status=active");
    state.supportUnread = out.summary?.unread || 0;
  } catch {
    // leave the badge as it was — never block the dashboard on this
  }
}

async function openSupportModal() {
  state.modal = { type: "support", list: null, summary: null, filter: "active", loading: true, error: "", info: "", detail: null, reply: "", sending: false };
  render();
  await refreshSupportModal();
}

async function refreshSupportModal(info) {
  const prev = state.modal;
  if (!prev || prev.type !== "support") return;
  state.modal = { ...prev, loading: !prev.list, error: "", info: info || "" };
  render();
  try {
    const out = await api(`/support/threads?status=${encodeURIComponent(state.modal.filter)}`);
    state.modal.list = out.items;
    state.modal.summary = out.summary;
    state.supportUnread = out.summary?.unread || 0;
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    state.modal.loading = false;
    render();
  }
}

async function openSupportThread(id) {
  state.modal = { ...state.modal, loading: true, error: "", info: "", reply: "" };
  render();
  try {
    state.modal.detail = await api(`/support/threads/${id}`);
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    state.modal.loading = false;
    render();
  }
  loadSupportSummary(); // opening a thread marks it read — refresh the badge
}

async function sendSupportReply() {
  const m = state.modal;
  const text = (m.reply || "").trim();
  if (!text || m.sending) return;
  state.modal = { ...m, sending: true, error: "", info: "" };
  render();
  try {
    const detail = await api(`/support/threads/${m.detail.thread.id}/reply`, { method: "POST", body: { body: text } });
    state.modal = { ...state.modal, detail: { ...detail, backup: m.detail.backup }, reply: "", sending: false, info: "উত্তর পাঠানো হয়েছে।" };
  } catch (err) {
    state.modal = { ...state.modal, sending: false, error: err.message };
  }
  render();
}

async function toggleSupportStatus() {
  const m = state.modal;
  const next = m.detail.thread.status === "closed" ? "open" : "closed";
  state.modal = { ...m, sending: true, error: "", info: "" };
  render();
  try {
    const detail = await api(`/support/threads/${m.detail.thread.id}/status`, { method: "POST", body: { status: next } });
    state.modal = { ...state.modal, detail: { ...detail, backup: m.detail.backup }, sending: false, info: next === "closed" ? "বার্তাটি বন্ধ করা হয়েছে।" : "বার্তাটি আবার খোলা হয়েছে।" };
  } catch (err) {
    state.modal = { ...state.modal, sending: false, error: err.message };
  }
  render();
}

function supportBackupBox(backup) {
  if (!backup) return "";
  const line = (title, x, extra) =>
    x ? `<div><span class="bk-pill bk-${escapeHtml(x.level)}">${BACKUP_LEVEL_LABEL[x.level] || ""}</span> ${title}: ${escapeHtml(x.message)}${extra ? ` <span class="muted">${extra}</span>` : ""}</div>` : "";
  const html =
    line("কোম্পানির কপি", backup.copy, backup.copy?.lastSuccessAt ? `(শেষ সফল: ${fmtDateTime(backup.copy.lastSuccessAt)})` : "") +
    line("রিস্টোর পরীক্ষা", backup.restoreTest, backup.restoreTest?.lastPassedAt ? `(শেষ পাস: ${fmtDateTime(backup.restoreTest.lastPassedAt)})` : "");
  return html ? `<div class="status-box"><b>এই প্রতিষ্ঠানের ব্যাকআপের অবস্থা</b>${html}</div>` : "";
}

function renderSupportList(m) {
  const items = m.list || [];
  const s = m.summary || {};
  return `
    <div class="sp-toolbar">
      <select id="sp-filter" aria-label="ফিল্টার">
        ${SUPPORT_FILTERS.map(([v, l]) => `<option value="${v}" ${m.filter === v ? "selected" : ""}>${l}</option>`).join("")}
      </select>
      <button type="button" class="small secondary" id="sp-refresh">রিফ্রেশ</button>
      <span class="muted">উত্তরের অপেক্ষায়: ${s.open ?? 0} · উত্তর দেওয়া: ${s.answered ?? 0} · বন্ধ: ${s.closed ?? 0}</span>
    </div>
    ${
      m.loading
        ? spinnerHtml()
        : items.length === 0
        ? `<p class="muted">কোনো বার্তা নেই।</p>`
        : `<div class="card sp-list">
            <table>
              <thead><tr><th>প্রতিষ্ঠান</th><th>বিষয়</th><th>ধরন</th><th>অবস্থা</th><th>শেষ বার্তা</th><th>সময়</th></tr></thead>
              <tbody>
                ${items
                  .map(
                    (t) => `
                  <tr class="sp-row ${t.platformUnread > 0 ? "sp-unread" : ""}" data-id="${t.id}">
                    <td>${escapeHtml(t.institutionName)} <span class="muted">(${escapeHtml(t.institutionCode)})</span></td>
                    <td>${t.platformUnread > 0 ? `<span class="sp-badge">নতুন</span> ` : ""}${escapeHtml(t.subject)}</td>
                    <td>${escapeHtml(SUPPORT_CATEGORY[t.category] || t.category)}</td>
                    <td>${supportPill(t.status)}</td>
                    <td class="muted">${escapeHtml(t.lastBody)}</td>
                    <td class="muted">${fmtDateTime(t.lastMessageAt)}</td>
                  </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>`
    }`;
}

function renderSupportThread(m) {
  const d = m.detail;
  const t = d.thread;
  const canReply = canReplySupport();
  const contact = [t.contactName, t.contactPhone, t.contactEmail].filter(Boolean).map(escapeHtml).join(" · ");
  return `
    <div class="sp-toolbar">
      <button type="button" class="small secondary" id="sp-back">← তালিকায় ফিরুন</button>
      <button type="button" class="small secondary" id="sp-reload">রিফ্রেশ</button>
    </div>
    <div class="sp-head">
      <b>${escapeHtml(t.subject)}</b>
      ${supportPill(t.status)}
      <span class="bk-pill bk-none">${escapeHtml(SUPPORT_CATEGORY[t.category] || t.category)}</span>
      <div class="muted">${escapeHtml(t.institutionName)} (${escapeHtml(t.institutionCode)}) · পাঠিয়েছেন: ${escapeHtml(t.createdByName || "—")}${t.createdByRole ? ` (${escapeHtml(t.createdByRole)})` : ""}</div>
      ${contact ? `<div class="muted">যোগাযোগ: ${contact}</div>` : ""}
    </div>
    ${supportBackupBox(d.backup)}
    <div class="sp-messages">
      ${d.messages
        .map(
          (x) => `
        <div class="sp-msg sp-msg--${x.sender === "platform" ? "platform" : "institution"}">
          <div class="sp-msg__meta">${escapeHtml(x.senderName || (x.sender === "platform" ? "প্ল্যাটফর্ম" : "প্রতিষ্ঠান"))} · ${fmtDateTime(x.createdAt)}</div>
          <div class="sp-msg__body">${escapeHtml(x.body)}</div>
        </div>`
        )
        .join("")}
    </div>
    ${
      canReply
        ? `<textarea id="sp-reply" rows="4" maxlength="4000" placeholder="উত্তর লিখুন…">${escapeHtml(m.reply || "")}</textarea>
           <div class="modal-actions">
             <button type="button" class="secondary" id="sp-toggle" ${m.sending ? "disabled" : ""}>${t.status === "closed" ? "আবার খুলুন" : "সমাধান হয়েছে — বন্ধ করুন"}</button>
             <button type="button" id="sp-send" ${m.sending ? "disabled" : ""}>${m.sending ? "পাঠানো হচ্ছে…" : "উত্তর পাঠান"}</button>
           </div>`
        : `<p class="muted">আপনার ভূমিকায় শুধু পড়া যায় — উত্তর দিতে super_admin বা admin লাগবে।</p>`
    }`;
}

function renderSupportModal() {
  const m = state.modal;
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" style="max-width:980px;">
        <h2>${ICONS.message} প্রতিষ্ঠানের বার্তা</h2>
        <p class="sub">
          প্রতিষ্ঠানগুলো নিজেদের অ্যাপ থেকে এখানে সমস্যা জানায়। উত্তর দিলে ওই প্রতিষ্ঠানের অ্যাডমিন অ্যাপে
          নোটিফিকেশন পায় (আর যোগাযোগের ইমেইল থাকলে ইমেইলও)।
        </p>
        ${m.error ? `<div class="error-box">${escapeHtml(m.error)}</div>` : ""}
        ${m.info ? `<div class="info-box">${escapeHtml(m.info)}</div>` : ""}
        ${m.detail ? (m.loading ? spinnerHtml() : renderSupportThread(m)) : renderSupportList(m)}
        <div class="modal-actions">
          <button type="button" class="secondary" id="modal-cancel">বন্ধ করুন</button>
        </div>
      </div>
    </div>`;
}

function bindSupportModal(root) {
  if (!state.modal || state.modal.type !== "support") return;
  const on = (id, evt, fn) => {
    const el = root.querySelector(`#${id}`);
    if (el) el.addEventListener(evt, fn);
  };
  on("sp-filter", "change", (e) => {
    state.modal.filter = e.target.value;
    refreshSupportModal();
  });
  on("sp-refresh", "click", () => refreshSupportModal());
  root.querySelectorAll(".sp-row").forEach((row) => row.addEventListener("click", () => openSupportThread(Number(row.dataset.id))));
  on("sp-back", "click", () => {
    state.modal = { ...state.modal, detail: null, reply: "", error: "", info: "" };
    refreshSupportModal();
  });
  on("sp-reload", "click", () => openSupportThread(state.modal.detail.thread.id));
  on("sp-reply", "input", (e) => {
    state.modal.reply = e.target.value; // no re-render: keep the caret where it is
  });
  on("sp-send", "click", () => sendSupportReply());
  on("sp-toggle", "click", () => toggleSupportStatus());
  const box = root.querySelector(".sp-messages");
  if (box) box.scrollTop = box.scrollHeight;
}

// ধাপ ৪-গ — এক প্রতিষ্ঠানের রিস্টোর পরীক্ষা এখনই চালান (নিরাপদ: রোলব্যাক হয়)।
async function runRestoreTestNow(id) {
  state.modal = { ...state.modal, testing: id, error: "", info: "" };
  render();
  let info = "";
  try {
    const out = await api(`/backups/${id}/restore-test`, { method: "POST" });
    const r = out.result;
    if (r.status === "passed") {
      info = `রিস্টোর পরীক্ষা পাস — ${Number(r.tables).toLocaleString("bn-BD")}টি টেবিল, ${Number(r.rows).toLocaleString("bn-BD")} সারি ফেরানো গেছে।`;
    } else if (r.status === "no_copy") {
      info = "পরীক্ষার মতো কোনো কপি এখনো নেই — আগে \"এখনই কপি নিন\" চালান।";
    } else {
      info = "রিস্টোর পরীক্ষা ব্যর্থ হয়েছে — কারণ তালিকার ঘরে দেখুন।";
    }
  } catch (err) {
    state.modal = { ...state.modal, testing: null, error: err.message };
    render();
    return;
  }
  state.modal = { ...state.modal, testing: null };
  await refreshBackupsModal(info);
}

async function openSmsTopupsModal() {
  state.modal = { type: "sms-topups", items: [], loading: true, error: "", info: "" };
  render();
  try {
    state.modal.items = await api("/sms-topups/pending");
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    state.modal.loading = false;
    render();
  }
}

// Re-fetches the pending list into the already-open modal (used after an
// approve/reject) without closing it, matching refreshAdminsModal()'s
// "stay open, just refresh" behavior below.
async function refreshSmsTopupsModal(info) {
  const prevModal = state.modal;
  state.modal = { type: "sms-topups", items: prevModal.items, loading: false, error: "", info: info || "" };
  try {
    state.modal.items = await api("/sms-topups/pending");
  } catch (err) {
    state.modal.error = err.message;
  }
  render();
}

async function openAdminsModal() {
  state.modal = { type: "admins", admins: [], loading: true, error: "", info: "" };
  render();
  try {
    state.modal.admins = await api("/admins");
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    state.modal.loading = false;
    render();
  }
}

// Re-fetches the admin list into the already-open modal (used after
// create/update-role/delete) without closing it, so the operator can keep
// making changes without reopening the modal each time.
async function refreshAdminsModal() {
  try {
    state.modal.admins = await api("/admins");
    state.modal.error = "";
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    render();
  }
}

async function openPaymentModal(institutionId, { page = 1, from = "", to = "" } = {}) {
  const prevModal = state.modal && state.modal.type === "payment" ? state.modal : null;
  state.modal = {
    type: "payment",
    institutionId,
    payments: [],
    page,
    totalPages: 1,
    total: 0,
    from: from || (prevModal ? prevModal.from : ""),
    to: to || (prevModal ? prevModal.to : ""),
    loading: true,
    error: "",
  };
  render();
  try {
    const qs = new URLSearchParams({ page: String(page), limit: "20" });
    if (state.modal.from) qs.set("from", state.modal.from);
    if (state.modal.to) qs.set("to", state.modal.to);
    const result = await api(`/institutions/${institutionId}/payments?${qs.toString()}`);
    state.modal.payments = result.items || [];
    state.modal.page = result.page || 1;
    state.modal.totalPages = result.totalPages || 1;
    state.modal.total = result.total || 0;
  } catch (err) {
    state.modal.error = err.message;
  } finally {
    state.modal.loading = false;
    render();
  }
}

async function openAuditModal(institutionId, { page = 1, from = "", to = "" } = {}) {
  const prevModal = state.modal && state.modal.type === "audit" ? state.modal : null;
  state.modal = {
    type: "audit",
    institutionId,
    logs: [],
    page,
    totalPages: 1,
    total: 0,
    from: from || (prevModal ? prevModal.from : ""),
    to: to || (prevModal ? prevModal.to : ""),
    loading: true,
  };
  render();
  try {
    const qs = new URLSearchParams({ page: String(page), limit: "20" });
    if (institutionId) qs.set("institutionId", String(institutionId));
    if (state.modal.from) qs.set("from", state.modal.from);
    if (state.modal.to) qs.set("to", state.modal.to);
    const result = await api(`/audit-logs?${qs.toString()}`);
    state.modal.logs = result.items || [];
    state.modal.page = result.page || 1;
    state.modal.totalPages = result.totalPages || 1;
    state.modal.total = result.total || 0;
  } catch (err) {
    state.error = err.message;
  } finally {
    state.modal.loading = false;
    render();
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function render() {
  if (!state.admin) {
    renderLogin();
  } else {
    renderDashboard();
  }
}

(async function boot() {
  await loadMe();
  if (state.admin) {
    await loadInstitutions();
  } else {
    render();
  }
  // Signals the reload-only splash screen (index.html / reload-splash.js)
  // that the panel has finished its first render, so it can fade out.
  window.dispatchEvent(new Event("app:ready"));
})();
