// ============================================================================
// lib/restoreTest.js — monthly automatic restore test (ধাপ ৪-গ)
// ============================================================================
// A backup nobody has ever restored is only a hope. Once a month, per
// institution, this takes the NEWEST company copy and proves it can really be
// restored:
//   1. download it from company storage, decrypt (AES-GCM) and gunzip it;
//   2. check the document (required tables, row counts match what it declares);
//   3. inside ONE database transaction, create a scratch schema, load every
//      table into a copy of the live table's structure (same column filtering
//      and batched INSERTs the real restore engine uses), count the rows, then
//      ROLLBACK — nothing is kept and live data is never touched. A rolled-back
//      transaction is also never mirrored to the backup database (pg.js only
//      mirrors committed writes).
// The result is stored in registry.platform_settings under
// `restore_test:<code>` and shown in the platform admin's "ব্যাকআপ স্বাস্থ্য"
// list. A failure e-mails PLATFORM_OWNER_EMAIL (at most once a day per
// institution). lib/restoreTestHealth.js holds the pure logic.
//
// The caller (routes/backup.js) passes `spec` = { format, requiredTables,
// tables } so the table list can never drift from the real restore engine.
// ============================================================================

const crypto = require("crypto");
const zlib = require("zlib");
const db = require("../db");
const registryDb = require("../registryDb");
const backupEncryption = require("./backupEncryption");
const companyBackup = require("./companyBackup");
const { sendMail } = require("./mailer");
const health = require("./restoreTestHealth");

const stateKey = (code) => `restore_test:${String(code)}`;

function intervalDays() {
  return Math.max(1, Math.floor(Number(process.env.RESTORE_TEST_INTERVAL_DAYS) || health.DEFAULT_INTERVAL_DAYS));
}

function perRunLimit() {
  return Math.max(1, Math.floor(Number(process.env.RESTORE_TEST_PER_RUN) || 3));
}

function budgetMs() {
  return Math.max(10_000, Math.floor(Number(process.env.RESTORE_TEST_BUDGET_MS) || 120_000));
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function shortError(err) {
  return String(err?.message || err || "অজানা ত্রুটি").replace(/\s+/g, " ").slice(0, 200);
}

// ---- state -----------------------------------------------------------------

async function getState(code) {
  const raw = await registryDb.getPlatformSetting(stateKey(code), null);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function saveState(code, state) {
  await registryDb.setPlatformSetting(stateKey(code), JSON.stringify(state));
  return state;
}

// For the platform admin list: [{ id, code, health, state }] for every institution.
async function listHealth(now = Date.now()) {
  const institutions = await registryDb.listInstitutions();
  const rows = [];
  for (const inst of institutions) {
    let state = null;
    try {
      state = await getState(inst.code);
    } catch {
      state = null;
    }
    rows.push({ id: inst.id, code: inst.code, health: health.evaluateRestoreTestHealth({ institution: inst, state, now }), state });
  }
  return rows;
}

// ---- opening a copy --------------------------------------------------------

function decodeCopy(buffer) {
  if (!backupEncryption.isConfigured()) throw new Error("BACKUP_ENCRYPTION_KEY সেট করা নেই, কপি খোলা যাচ্ছে না");
  let plain = backupEncryption.decryptBuffer(buffer);
  if (plain.length > 2 && plain[0] === 0x1f && plain[1] === 0x8b) plain = zlib.gunzipSync(plain);
  return JSON.parse(plain.toString("utf8"));
}

// ---- the scratch restore ---------------------------------------------------

class RollbackSignal extends Error {}

// Loads the document into a scratch schema and rolls everything back.
// Runs inside the institution's tenant context (search_path = its schema).
async function scratchRestore(doc, tableNames) {
  const schema = `rt_${crypto.randomBytes(6).toString("hex")}`; // never user input
  const outcome = { problems: [], warnings: [], loaded: 0 };

  try {
    await db.withTransaction(async (tx) => {
      await tx.query(`CREATE SCHEMA ${schema}`);

      for (const table of tableNames) {
        if (!health.TABLE_NAME_RE.test(table)) continue; // already vetted by inspectSnapshot
        const rows = doc.tables[table];

        const columns = (
          await tx.all(
            `SELECT column_name FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`,
            [table]
          )
        ).map((r) => r.column_name);
        if (!columns.length) {
          // The copy has data for a table the live schema no longer has.
          if (rows.length) outcome.problems.push(`${table}: এই টেবিল এখন আর নেই, ${rows.length}টি সারি ফেরানো যাবে না`);
          continue;
        }

        const dropped = health.droppedColumns(rows, columns);
        if (dropped.length) outcome.warnings.push(`${table}: কপির কলাম ${dropped.join(", ")} এখন নেই (ফেরালে বাদ পড়বে)`);

        const target = `${schema}."${table}"`;
        await tx.query("SAVEPOINT rt_table");
        try {
          await tx.query(`CREATE TABLE ${target} (LIKE "${table}" INCLUDING ALL)`);
          for (const batch of health.planInserts(rows, columns)) {
            const quoted = batch.cols.map((c) => `"${c}"`).join(", ");
            const params = [];
            const tuples = batch.values.map((vals) => {
              const marks = vals.map((v) => {
                params.push(v);
                return `$${params.length}`;
              });
              return `(${marks.join(", ")})`;
            });
            await tx.query(`INSERT INTO ${target} (${quoted}) VALUES ${tuples.join(", ")}`, params);
          }
          const counted = await tx.get(`SELECT count(*)::int AS n FROM ${target}`);
          if (counted.n !== rows.length) {
            outcome.problems.push(`${table}: ${rows.length}টির মধ্যে ${counted.n}টি সারি ফেরানো গেছে`);
          } else {
            outcome.loaded += counted.n;
          }
          await tx.query("RELEASE SAVEPOINT rt_table");
        } catch (err) {
          await tx.query("ROLLBACK TO SAVEPOINT rt_table");
          outcome.problems.push(`${table}: ফেরানো যায়নি — ${shortError(err)}`);
        }
      }

      // Always undo: the scratch schema, its tables and rows must not survive.
      throw new RollbackSignal();
    });
  } catch (err) {
    if (!(err instanceof RollbackSignal)) throw err;
  }
  return outcome;
}

// Everything that must run inside the institution's tenant context.
async function runInTenant(code, spec) {
  const copies = await companyBackup.listCopies(code); // newest first
  if (!copies.length) {
    return { status: "no_copy", problems: [], warnings: ["কোম্পানির স্টোরেজে এখনো কোনো কপি নেই"] };
  }
  const newest = copies[0];
  const base = { copyName: newest.name, copyCreatedAt: newest.createdTime ? new Date(newest.createdTime).toISOString() : "" };

  let doc;
  try {
    doc = decodeCopy(await companyBackup.getCopy(code, newest.name));
  } catch (err) {
    return { ...base, status: "failed", problems: [`কপি খোলা যায়নি (ডিক্রিপ্ট/আনজিপ): ${shortError(err)}`], warnings: [] };
  }

  const inspected = health.inspectSnapshot(doc, spec);
  if (!inspected.ok) {
    return { ...base, status: "failed", rows: inspected.totalRows, tables: inspected.tables.length, problems: inspected.problems, warnings: inspected.warnings };
  }

  const scratch = await scratchRestore(doc, inspected.tables.map((t) => t.table));
  const problems = scratch.problems;
  return {
    ...base,
    status: problems.length ? "failed" : "passed",
    rows: inspected.totalRows,
    tables: inspected.tables.length,
    problems,
    warnings: [...inspected.warnings, ...scratch.warnings],
  };
}

// Tests one institution now (used by the monthly job and by the platform
// admin's "এখনই পরীক্ষা চালান" button). Always stores the outcome.
async function testInstitution(institution, spec, { now = Date.now() } = {}) {
  const code = institution.code;
  const started = Date.now();
  let result;
  try {
    // Required lazily: tenantResolve pulls in the whole request stack.
    const tenantResolve = require("../middleware/tenantResolve");
    result = await tenantResolve.withTenantByCode(code, () => runInTenant(code, spec), { allowInactive: true });
  } catch (err) {
    result = { status: "failed", problems: [`পরীক্ষা চালানো যায়নি: ${shortError(err)}`], warnings: [] };
  }
  result.durationMs = Date.now() - started;
  const next = await saveState(code, health.mergeResult(await getState(code), result, now));
  return { ...result, state: next };
}

// ---- monthly job + alert ---------------------------------------------------

async function notifyFailures(failed) {
  const to = (process.env.PLATFORM_OWNER_EMAIL || "").trim();
  if (!to) {
    console.warn("[restoreTest] PLATFORM_OWNER_EMAIL not set — skipping failure e-mail");
    return false;
  }
  const items = failed
    .map(
      (f) =>
        `<li><strong>${escapeHtml(f.name || f.code)}</strong> (${escapeHtml(f.code)}) — ${escapeHtml(f.state.lastProblems?.[0] || "অজানা সমস্যা")}</li>`
    )
    .join("");
  try {
    await sendMail({
      to,
      subject: `⚠️ রিস্টোর পরীক্ষা ব্যর্থ — ${failed.length}টি প্রতিষ্ঠানের ব্যাকআপ ফেরানো যাচ্ছে না`,
      html: `
        <p>মাসিক স্বয়ংক্রিয় রিস্টোর পরীক্ষায় নিচের প্রতিষ্ঠানের <strong>সবচেয়ে নতুন কোম্পানি-কপি ফেরানো যায়নি</strong>। অর্থাৎ ডাটা হারালে এই কপি দিয়ে উদ্ধার নাও হতে পারে।</p>
        <ul>${items}</ul>
        <p>প্ল্যাটফর্ম অ্যাডমিন → ব্যাকআপ স্বাস্থ্য থেকে কারণ দেখুন, \"এখনই কপি নিন\" দিয়ে নতুন কপি নিন, তারপর \"রিস্টোর পরীক্ষা\" আবার চালান।</p>
        <p>সময়: ${new Date().toISOString()}</p>`,
    });
    return true;
  } catch (err) {
    console.error("[restoreTest] failure e-mail not sent:", err.message);
    return false;
  }
}

async function alertOnFailures(now) {
  const rows = [];
  for (const inst of await registryDb.listInstitutions()) {
    if (inst.status === "cancelled") continue;
    const state = await getState(inst.code).catch(() => null);
    if (health.shouldAlert(state, now)) rows.push({ code: inst.code, name: inst.name, state });
  }
  if (!rows.length) return 0;
  if (await notifyFailures(rows)) {
    const stamp = new Date(now).toISOString();
    for (const r of rows) await saveState(r.code, { ...r.state, lastAlertAt: stamp }).catch(() => {});
  }
  return rows.length;
}

// Called from the nightly /cron-run. Does nothing unless the company storage
// and encryption key are set up (without them no copies exist to test).
async function runMonthlyForAllTenants(spec, { now = Date.now() } = {}) {
  const setup = companyBackup.describeSetup();
  if (process.env.MULTI_TENANT_MODE !== "true" || !setup.configured || !backupEncryption.isConfigured()) {
    return { configured: false, results: [] };
  }

  const rows = [];
  for (const inst of await registryDb.listInstitutions()) {
    if (inst.status === "cancelled") continue;
    rows.push({ institution: inst, state: await getState(inst.code).catch(() => null) });
  }

  const due = health.pickDue(rows, { now, limit: perRunLimit(), intervalDays: intervalDays() });
  const results = [];
  const deadline = Date.now() + budgetMs();
  for (const { institution } of due) {
    if (Date.now() > deadline) break; // the rest simply stay due for tomorrow's run
    const r = await testInstitution(institution, spec, { now: Date.now() });
    results.push({ institutionCode: institution.code, status: r.status, problems: r.problems.length });
  }

  let alerted = 0;
  try {
    alerted = await alertOnFailures(Date.now());
  } catch (err) {
    console.warn("[restoreTest] alert step failed:", err.message);
  }
  return { configured: true, results, alerted };
}

module.exports = {
  decodeCopy,
  scratchRestore,
  testInstitution,
  runMonthlyForAllTenants,
  listHealth,
  getState,
};
