// Year-end class promotion (শিক্ষাবর্ষের ক্লাস প্রমোশন).
//
// The pure planning part lives in lib/promotionPlan.js (unit tested). The DB
// functions here run inside db.withTransaction, so a promotion either changes
// every student or none.
//
// What a promotion changes, per Active student: students.class (moved to the
// chosen next class, or left alone) and students."academicYear" (set to the new
// year). A "graduate" mapping sets status to 'Inactive' and keeps class/year as
// they were, so the student drops out of monthly fees and auto-absent but is
// never deleted. students."previousClass" is NOT touched: the admission form
// uses it for the class a student had at their PREVIOUS institution.
//
// Undo: the last run's before/after snapshot is kept in settings
// (promotionLastRun). Undo only reverts a student whose class, status and year
// still equal what the promotion wrote, so later manual edits are never lost.
const db = require("../db");
const { flattenClassTree } = require("./classTree");
const { STAY, GRADUATE, PromotionError, suggestNextMap, planPromotion, cleanYear } = require("./promotionPlan");

const LAST_RUN_KEY = "promotionLastRun";

// --- database side ---------------------------------------------------------

async function readLastRun() {
  const row = await db.get("SELECT value FROM settings WHERE key = $1", [LAST_RUN_KEY]);
  if (!row) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

function summarizeRun(run) {
  if (!run) return null;
  return { at: run.at, by: run.by, academicYear: run.academicYear, counts: run.counts };
}

async function suggestAcademicYear(bdYear) {
  const row = await db.get(
    `SELECT MAX("academicYear") AS y FROM students WHERE "academicYear" ~ '^[0-9]{4}$'`
  );
  const max = Number(row?.y);
  return Number.isInteger(max) && max > 0 ? String(max + 1) : String(bdYear);
}

const APPLY_SQL = `
  UPDATE students s SET class = u."toClass", status = u."toStatus", "academicYear" = u."toYear"
  FROM unnest($1::int[], $2::text[], $3::text[], $4::text[]) AS u(id, "toClass", "toStatus", "toYear")
  WHERE s.id = u.id`;

const UNDO_SQL = `
  UPDATE students s SET class = u."fromClass", status = u."fromStatus", "academicYear" = u."fromYear"
  FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
    AS u(id, "fromClass", "toClass", "fromStatus", "toStatus", "fromYear", "toYear")
  WHERE s.id = u.id
    AND s.class IS NOT DISTINCT FROM u."toClass"
    AND s.status IS NOT DISTINCT FROM u."toStatus"
    AND s."academicYear" IS NOT DISTINCT FROM u."toYear"`;

async function applyPromotion({ tree, mappings, holdBackIds, academicYear, actor }) {
  const year = cleanYear(academicYear);
  const validTargets = new Set(flattenClassTree(tree).map((l) => l.en));
  return db.withTransaction(async (tx) => {
    const lastRaw = await tx.get("SELECT value FROM settings WHERE key = $1", [LAST_RUN_KEY]);
    let last = null;
    try {
      last = lastRaw ? JSON.parse(lastRaw.value) : null;
    } catch {
      last = null;
    }
    if (last && last.academicYear === year) {
      throw new PromotionError(
        `${year} শিক্ষাবর্ষের প্রমোশন ইতিমধ্যে হয়েছে। ভুল হয়ে থাকলে আগে "শেষ প্রমোশন ফেরত নিন" চাপুন।`,
        409
      );
    }
    const students = await tx.all(
      `SELECT id, class, status, "academicYear" FROM students WHERE status = 'Active' ORDER BY id FOR UPDATE`
    );
    const { changes, counts } = planPromotion({ students, mappings, holdBackIds, validTargets, academicYear: year });
    if (changes.length) {
      await tx.run(APPLY_SQL, [
        changes.map((c) => c.id),
        changes.map((c) => c.toClass),
        changes.map((c) => c.toStatus),
        changes.map((c) => c.toYear),
      ]);
    }
    const run = {
      at: new Date().toISOString(),
      by: { id: actor?.id ?? null, name: actor?.name || "" },
      academicYear: year,
      counts,
      // Only rows that actually differ are needed to undo.
      changes: changes.filter((c) => c.fromClass !== c.toClass || c.fromStatus !== c.toStatus || c.fromYear !== c.toYear),
    };
    await tx.run(
      "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [LAST_RUN_KEY, JSON.stringify(run)]
    );
    return { academicYear: year, counts, total: changes.length };
  });
}

async function undoLastPromotion() {
  return db.withTransaction(async (tx) => {
    const raw = await tx.get("SELECT value FROM settings WHERE key = $1", [LAST_RUN_KEY]);
    let run = null;
    try {
      run = raw ? JSON.parse(raw.value) : null;
    } catch {
      run = null;
    }
    if (!run || !Array.isArray(run.changes)) throw new PromotionError("ফেরত নেওয়ার মতো কোনো প্রমোশন নেই", 404);
    const c = run.changes;
    const result = c.length
      ? await tx.run(UNDO_SQL, [
          c.map((x) => x.id),
          c.map((x) => x.fromClass),
          c.map((x) => x.toClass),
          c.map((x) => x.fromStatus),
          c.map((x) => x.toStatus),
          c.map((x) => x.fromYear),
          c.map((x) => x.toYear),
        ])
      : { rowCount: 0 };
    await tx.run("DELETE FROM settings WHERE key = $1", [LAST_RUN_KEY]);
    const reverted = result.rowCount || 0;
    return { academicYear: run.academicYear, reverted, skipped: c.length - reverted };
  });
}

module.exports = {
  STAY,
  GRADUATE,
  PromotionError,
  suggestNextMap,
  planPromotion,
  cleanYear,
  readLastRun,
  summarizeRun,
  suggestAcademicYear,
  applyPromotion,
  undoLastPromotion,
};
