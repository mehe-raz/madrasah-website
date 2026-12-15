// Recycle bin (docs/COMPANY_BACKUP_PLAN.md, ধাপ ৪-ক).
//
// Every delete of a student / user / income / payment / expense / result goes
// through deleteToBin() instead of a bare `DELETE`. In ONE transaction it:
//   1. copies the row and the child rows that the delete would cascade away
//      into recycle_bin.snapshot (JSON),
//   2. performs exactly the delete (and money side effects) the old code did,
//   3. stores the bin entry, kept for RETENTION_DAYS.
// restoreFromBin() puts the snapshot back, purgeExpired() removes old entries.
//
// Table / column names below are internal constants (never user input) and are
// additionally checked against ALLOWED_TABLES before being put in SQL text.
const db = require("../db");

const RETENTION_DAYS = Math.max(1, Math.floor(Number(process.env.RECYCLE_BIN_DAYS) || 30));
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested in lib/__tests__/recycleBin.test.js)
// ---------------------------------------------------------------------------
function purgeAfterFrom(now = new Date(), days = RETENTION_DAYS) {
  return new Date(now.getTime() + days * DAY_MS);
}

function isExpired(purgeAfter, now = new Date()) {
  return new Date(purgeAfter).getTime() <= now.getTime();
}

function daysLeft(purgeAfter, now = new Date()) {
  const ms = new Date(purgeAfter).getTime() - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / DAY_MS);
}

// { attendance: [..3 rows], results: [] } -> { attendance: 3 } (empty tables dropped)
function summarizeTables(tables, mainTable) {
  const out = {};
  for (const [table, rows] of Object.entries(tables || {})) {
    if (table === mainTable) continue;
    if (Array.isArray(rows) && rows.length) out[table] = rows.length;
  }
  return out;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// ---------------------------------------------------------------------------
// What each entity type snapshots
// ---------------------------------------------------------------------------
// children: rows that vanish with the parent via ON DELETE CASCADE — put back
//           on restore ([table, column]).
// relinks:  rows whose FK is only SET NULL by the delete — we remember their
//           ids and point them back at the parent on restore.
const SPECS = {
  student: {
    table: "students",
    label: (r) => `${r.name} (Roll ${r.roll})`,
    amount: () => 0,
    children: [
      ["attendance", "studentId"],
      ["attendance_logs", "studentId"],
      ["hifz_logs", "studentId"],
      ["results", "studentId"],
      ["student_call_log", "studentId"],
      ["guardian_students", "studentId"],
      ["leave_passes", "studentId"],
      ["guardian_reminders", "targetStudentId"],
    ],
    relinks: [
      ["payments", "studentId"],
      ["income", "studentId"],
      ["bkash_payment_intents", "studentId"],
    ],
  },
  user: {
    table: "users",
    label: (r) => `${r.role}: ${r.name}`,
    amount: () => 0,
    children: [["teacher_class_assignments", "userId"]],
    relinks: [],
  },
  expense: {
    table: "expenses",
    label: (r) => `${r.cat} - ${r.date}`,
    amount: (r) => Number(r.amount) || 0,
    children: [],
    relinks: [],
  },
  result: {
    table: "results",
    label: (r) => `${r.studentName} (Roll ${r.roll}) — ${r.examName} ${r.year}`,
    amount: () => 0,
    children: [],
    relinks: [],
  },
  income: {
    table: "income",
    label: (r) => `${r.receipt} - ${r.category}`,
    amount: (r) => Number(r.amount) || 0,
    children: [], // Student Fee: the mirrored payments row, added in code below
    relinks: [],
  },
  sms_contact: {
    table: "sms_contacts",
    label: (r) => `${r.name} (${r.phone})`,
    amount: () => 0,
    children: [],
    relinks: [],
  },
  class_post: {
    table: "class_posts",
    label: (r) => `${r.title} — ${r.class}`,
    amount: () => 0,
    children: [["class_post_reads", "postId"]],
    relinks: [],
  },
  guardian_reminder: {
    table: "guardian_reminders",
    label: (r) => String(r.title || ""),
    amount: () => 0,
    children: [],
    relinks: [["guardian_messages", "reminderId"]],
  },
  payment: {
    table: "payments",
    label: (r) => `${r.receipt} - ${r.studentName || "Payment"}`,
    amount: (r) => Number(r.amount) || 0,
    children: [], // mirrored income row, added in code below
    relinks: [],
  },
};

const ALLOWED_TABLES = new Set([
  "students", "users", "expenses", "results", "income", "payments",
  "attendance", "attendance_logs", "hifz_logs", "student_call_log",
  "guardian_students", "leave_passes", "guardian_reminders",
  "teacher_class_assignments", "bkash_payment_intents",
  "sms_contacts", "class_posts", "class_post_reads", "guardian_messages",
]);

const ENTITY_TYPES = Object.keys(SPECS);

function assertTable(name) {
  if (!ALLOWED_TABLES.has(name)) throw new Error(`recycleBin: table not allowed: ${name}`);
  return name;
}

async function captureWhere(tx, table, column, value) {
  assertTable(table); // column names come from SPECS only
  const rows = await tx.all(`SELECT to_jsonb(t) AS snap FROM ${table} t WHERE t."${column}" = $1`, [value]);
  return rows.map((r) => r.snap);
}

async function relinkIds(tx, table, column, value) {
  assertTable(table);
  const rows = await tx.all(`SELECT id FROM ${table} WHERE "${column}" = $1`, [value]);
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// Delete into the bin
// ---------------------------------------------------------------------------
// Returns { deleted: false } if the row doesn't exist, else { deleted: true, binId }.
async function deleteToBin(type, id, actor) {
  const spec = SPECS[type];
  if (!spec) throw new Error(`recycleBin: unknown type ${type}`);
  const entityId = Number(id);
  if (!Number.isInteger(entityId) || entityId <= 0) return { deleted: false };

  return db.withTransaction(async (tx) => {
    const main = await tx.get(`SELECT to_jsonb(t) AS snap FROM ${assertTable(spec.table)} t WHERE t.id = $1 FOR UPDATE`, [entityId]);
    if (!main || !main.snap) return { deleted: false };
    const row = main.snap;

    const tables = { [spec.table]: [row] };
    const relinks = {};
    let dueAdjust = null;

    for (const [table, column] of spec.children) {
      tables[table] = await captureWhere(tx, table, column, entityId);
    }
    for (const [table, column] of spec.relinks) {
      const ids = await relinkIds(tx, table, column, entityId);
      if (ids.length) relinks[table] = { column, ids };
    }

    // --- type-specific delete, identical to the behaviour before the bin ---
    if (type === "income") {
      if (row.category === "Student Fee") {
        tables.payments = row.receipt ? await captureWhere(tx, "payments", "receipt", row.receipt) : [];
        if (row.studentId) dueAdjust = { studentId: row.studentId, amount: Number(row.amount) || 0 };
      }
      await tx.run("DELETE FROM income WHERE id = $1", [entityId]);
      if (row.category === "Student Fee") {
        if (dueAdjust) await tx.run("UPDATE students SET due = due + $1 WHERE id = $2", [dueAdjust.amount, dueAdjust.studentId]);
        if (row.receipt) await tx.run("DELETE FROM payments WHERE receipt = $1", [row.receipt]);
      }
    } else if (type === "payment") {
      const mirrored = row.receipt
        ? await tx.all(`SELECT to_jsonb(t) AS snap FROM income t WHERE t.receipt = $1 AND t.category = 'Student Fee'`, [row.receipt])
        : [];
      tables.income = mirrored.map((r) => r.snap);
      if (row.studentId) dueAdjust = { studentId: row.studentId, amount: Number(row.amount) || 0 };
      if (dueAdjust) await tx.run("UPDATE students SET due = due + $1 WHERE id = $2", [dueAdjust.amount, dueAdjust.studentId]);
      await tx.run(`DELETE FROM income WHERE receipt = $1 AND category = 'Student Fee'`, [row.receipt]);
      await tx.run("DELETE FROM payments WHERE id = $1", [entityId]);
    } else {
      // student / user / expense / result: children cascade, relinks SET NULL.
      await tx.run(`DELETE FROM ${spec.table} WHERE id = $1`, [entityId]);
    }

    const snapshot = { version: 1, tables, relinks, dueAdjust };
    const inserted = await tx.get(
      `INSERT INTO recycle_bin
         ("entityType", "entityId", label, amount, summary, snapshot,
          "deletedBy", "deletedByName", "deletedByRole", "purgeAfter")
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10) RETURNING id`,
      [
        type,
        entityId,
        String(spec.label(row)).slice(0, 300),
        spec.amount(row),
        JSON.stringify(summarizeTables(tables, spec.table)),
        JSON.stringify(snapshot),
        actor?.id || null,
        actor?.name || "",
        actor?.role || "",
        purgeAfterFrom().toISOString(),
      ]
    );
    return { deleted: true, binId: inserted.id };
  });
}

// ---------------------------------------------------------------------------
// List / read (metadata only — never the snapshot)
// ---------------------------------------------------------------------------
async function listBin({ type, limit = 200 } = {}) {
  const params = [];
  let where = `"purgeAfter" > now()`;
  if (type) {
    params.push(type);
    where += ` AND "entityType" = $${params.length}`;
  }
  params.push(Math.min(500, Math.max(1, Number(limit) || 200)));
  const rows = await db.all(
    `SELECT id, "entityType", "entityId", label, amount, summary,
            "deletedBy", "deletedByName", "deletedByRole", "deletedAt", "purgeAfter"
     FROM recycle_bin WHERE ${where}
     ORDER BY "deletedAt" DESC, id DESC LIMIT $${params.length}`,
    params
  );
  const now = new Date();
  return rows.map((r) => ({ ...r, daysLeft: daysLeft(r.purgeAfter, now) }));
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------
function insertSql(table, ignoreConflicts) {
  assertTable(table);
  return `INSERT INTO ${table} OVERRIDING SYSTEM VALUE
          SELECT * FROM jsonb_populate_recordset(null::${table}, $1::jsonb)
          ${ignoreConflicts ? "ON CONFLICT DO NOTHING" : ""}`;
}

async function restoreFromBin(binId, actor) {
  return db.withTransaction(async (tx) => {
    const bin = await tx.get(`SELECT * FROM recycle_bin WHERE id = $1 FOR UPDATE`, [Number(binId)]);
    if (!bin) throw httpError(404, "রিসাইকেল বিনে এই আইটেম নেই");
    if (isExpired(bin.purgeAfter)) throw httpError(410, "এই আইটেমের ৩০ দিনের মেয়াদ শেষ, আর ফেরানো যাবে না");
    const spec = SPECS[bin.entityType];
    if (!spec) throw httpError(400, "অজানা ধরনের আইটেম");

    const snapshot = bin.snapshot || {};
    const tables = snapshot.tables || {};
    const mainRows = tables[spec.table] || [];
    if (!mainRows.length) throw httpError(422, "আইটেমটির ডাটা অসম্পূর্ণ, ফেরানো যাচ্ছে না");

    const exists = await tx.get(`SELECT 1 AS x FROM ${assertTable(spec.table)} WHERE id = $1`, [bin.entityId]);
    if (exists) throw httpError(409, "এই আইডিতে এখন আরেকটা রেকর্ড আছে, তাই ফেরানো যাচ্ছে না");

    // Main row first. A unique clash (e.g. roll number reused) or a missing
    // parent aborts the whole transaction with a readable message.
    const savepointMain = "rb_main";
    await tx.query(`SAVEPOINT ${savepointMain}`);
    try {
      await tx.query(insertSql(spec.table, false), [JSON.stringify(mainRows)]);
      await tx.query(`RELEASE SAVEPOINT ${savepointMain}`);
    } catch (err) {
      await tx.query(`ROLLBACK TO SAVEPOINT ${savepointMain}`);
      if (err.code === "23505") {
        throw httpError(409, "একই রোল/রসিদ/ইমেইল এখন আরেকটা রেকর্ডে আছে, তাই ফেরানো যাচ্ছে না");
      }
      if (err.code === "23503") {
        throw httpError(409, "এর সাথে যুক্ত রেকর্ড (যেমন শিক্ষার্থী) এখন আর নেই, আগে সেটা ঠিক করুন");
      }
      throw err;
    }

    // Child rows: best effort, each in its own savepoint, never blocks the main row.
    const skipped = {};
    for (const [table, rows] of Object.entries(tables)) {
      if (table === spec.table || !Array.isArray(rows) || !rows.length) continue;
      const sp = `rb_${table}`;
      await tx.query(`SAVEPOINT ${sp}`);
      try {
        const result = await tx.query(insertSql(table, true), [JSON.stringify(rows)]);
        const missing = rows.length - (result.rowCount || 0);
        if (missing > 0) skipped[table] = missing;
        await tx.query(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        skipped[table] = rows.length;
      }
    }

    // Rows that only had their FK blanked: point them back.
    for (const [table, info] of Object.entries(snapshot.relinks || {})) {
      assertTable(table);
      if (!info?.ids?.length) continue;
      await tx.run(`UPDATE ${table} SET "${info.column}" = $1 WHERE id = ANY($2::int[]) AND "${info.column}" IS NULL`, [bin.entityId, info.ids]);
    }

    // Undo the due adjustment made when a fee income/payment was deleted.
    if (snapshot.dueAdjust?.studentId) {
      await tx.run("UPDATE students SET due = due - $1 WHERE id = $2", [snapshot.dueAdjust.amount, snapshot.dueAdjust.studentId]);
    }

    await tx.run("DELETE FROM recycle_bin WHERE id = $1", [bin.id]);
    return {
      entityType: bin.entityType,
      entityId: bin.entityId,
      label: bin.label,
      skipped,
      restoredBy: actor?.name || "",
    };
  });
}

// ---------------------------------------------------------------------------
// Permanent delete / expiry sweep
// ---------------------------------------------------------------------------
async function deleteFromBin(binId) {
  const result = await db.run("DELETE FROM recycle_bin WHERE id = $1", [Number(binId)]);
  return result.rowCount > 0;
}

// Returns how many entries were removed. A tenant that hasn't been migrated to
// the new table yet simply has nothing to purge.
async function purgeExpired() {
  try {
    const rows = await db.all(`DELETE FROM recycle_bin WHERE "purgeAfter" <= now() RETURNING id`);
    return rows.length;
  } catch (err) {
    if (err.code === "42P01") return 0;
    throw err;
  }
}

module.exports = {
  RETENTION_DAYS,
  ENTITY_TYPES,
  purgeAfterFrom,
  isExpired,
  daysLeft,
  summarizeTables,
  deleteToBin,
  listBin,
  restoreFromBin,
  deleteFromBin,
  purgeExpired,
};
