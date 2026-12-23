// server/src/lib/restoreKeep.js
//
// A restore empties each selected table with TRUNCATE ... CASCADE, which also
// empties every table that references it — including ones that were NOT
// selected (or are missing from an old backup). These two functions read
// those rows first and put them back afterwards.

// Meant to be wiped together with their parent (see BACKUP_TABLES' comment).
const TRANSIENT = new Set(["device_commands", "camera_events"]);

async function readForeignKeys(tx) {
  return tx.all(`
    SELECT c.relname AS child, p.relname AS parent, ca.attname AS "column",
           pa.attname AS "parentColumn", con.confdeltype AS "onDelete"
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_class p ON p.oid = con.confrelid
      JOIN pg_attribute ca ON ca.attrelid = c.oid AND ca.attnum = con.conkey[1]
      JOIN pg_attribute pa ON pa.attrelid = p.oid AND pa.attnum = con.confkey[1]
     WHERE con.contype = 'f' AND con.connamespace = current_schema()::regnamespace`);
}

// Call BEFORE truncating. `order` lists tables parents-first.
async function readRowsToKeep(tx, selected, order) {
  const foreignKeys = await readForeignKeys(tx);
  const emptied = new Set(selected);
  let grew = true;
  while (grew) {
    grew = false;
    for (const fk of foreignKeys) {
      if (emptied.has(fk.parent) && !emptied.has(fk.child)) {
        emptied.add(fk.child);
        grew = true;
      }
    }
  }
  const tables = [];
  for (const table of order) {
    if (!emptied.has(table) || selected.includes(table) || TRANSIENT.has(table)) continue;
    tables.push({ table, rows: await tx.all(`SELECT * FROM ${table}`) });
  }
  return { foreignKeys, tables };
}

// A kept row may point at a record the backup does not have. It then gets what
// the database would do on deleting that record: the link is cleared
// ("on delete set null"), otherwise the row is left out.
async function fitRows(tx, table, rows, foreignKeys) {
  let kept = rows.map((row) => ({ ...row }));
  let cleared = 0;
  for (const fk of foreignKeys.filter((f) => f.child === table)) {
    const found = await tx.all(`SELECT "${fk.parentColumn}" AS key FROM ${fk.parent}`);
    const keys = new Set(found.map((r) => String(r.key)));
    const missing = (row) => row[fk.column] != null && !keys.has(String(row[fk.column]));
    if (fk.onDelete === "n") {
      for (const row of kept.filter(missing)) {
        row[fk.column] = null;
        cleared++;
      }
    } else {
      kept = kept.filter((row) => !missing(row));
    }
  }
  return { rows: kept, dropped: rows.length - kept.length, cleared };
}

module.exports = { readRowsToKeep, fitRows };
