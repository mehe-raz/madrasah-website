// ============================================================================
// backupMirror.js — fire-and-forget write mirroring to the secondary database
// ============================================================================
// Every write statement executed against the ACTIVE pool (see pg.js) is also
// sent here, which forwards a copy to the OTHER pool — backup, in the normal
// case; primary, if we're currently failed-over to backup (so writes made
// during an outage still attempt to reach primary once it's reachable again,
// though the authoritative reconciliation is still scripts/sync-and-switch-back.js,
// this is just a best-effort head start).
//
// This module NEVER throws into the caller and NEVER slows down the live
// request — mirrorWrite() is called without awaiting its returned promise
// from pg.js. If the secondary write fails, it's logged and, if the
// secondary is the backup pool specifically, may trigger a failover alert
// email (rate-limited — see backupAlert.js) so a human finds out the two
// databases have started to drift, without the site itself being affected.
// ============================================================================

const tenantContext = require("./../tenantContext");
const failover = require("../dbFailover");

let consecutiveMirrorFailures = 0;
let lastMirrorFailureAt = "";
let lastMirrorFailureReason = "";
const ALERT_AFTER_N_FAILURES = 3;

// Read-only snapshot for the "ব্যাকআপ অবস্থা" card (routes/backup.js
// GET /status). Counters live in this process's memory, so after a restart
// they start clean — the card describes "what this server instance has
// seen since it started", which is exactly what the 3-failure alert uses too.
function getMirrorStatus() {
  return {
    configured: failover.hasBackup(),
    failedOver: failover.isFailedOver(),
    consecutiveFailures: consecutiveMirrorFailures,
    lastFailureAt: lastMirrorFailureAt,
    lastFailureReason: lastMirrorFailureReason,
    alertAfter: ALERT_AFTER_N_FAILURES,
  };
}

function targetPoolForMirror() {
  // Mirror always targets whichever pool is NOT currently active.
  if (failover.isFailedOver()) return failover.primaryPool;
  return failover.backupPool;
}

// Applies the same tenant search_path the primary write used, so a mirrored
// INSERT lands in the same tenant_xxx schema on the secondary database. The
// secondary must have had the identical schema bootstrapped ahead of time
// (see scripts/copy-to-backup-db.js) for this to succeed — if a tenant
// schema is missing on the secondary, every mirror for that tenant fails
// loudly in the logs (and after ALERT_AFTER_N_FAILURES, by email) until
// scripts/copy-to-backup-db.js is run again.
async function withSearchPath(pool, schemaName, fn) {
  if (!schemaName) return fn(pool);
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO "${schemaName}", public`);
    return await fn(client);
  } finally {
    try {
      await client.query("SET search_path TO public");
    } finally {
      client.release();
    }
  }
}

async function doMirror(text, params) {
  const targetPool = targetPoolForMirror();
  if (!targetPool) return; // no backup configured — nothing to mirror to

  const tenant = tenantContext.get();
  const schemaName = tenant?.institution?.schema_name;

  try {
    if (schemaName) {
      await withSearchPath(targetPool, schemaName, (clientOrPool) => clientOrPool.query(text, params));
    } else {
      await targetPool.query(text, params);
    }
    consecutiveMirrorFailures = 0;
  } catch (err) {
    recordMirrorFailure(err, text);
  }
}

function recordMirrorFailure(err, text) {
  consecutiveMirrorFailures += 1;
  lastMirrorFailureAt = new Date().toISOString();
  lastMirrorFailureReason = String(err?.message || err || "").slice(0, 300);
  console.error(
    `Backup mirror write failed (${consecutiveMirrorFailures} consecutive):`,
    err.message,
    "-- statement:",
    String(text).slice(0, 120)
  );
  if (consecutiveMirrorFailures >= ALERT_AFTER_N_FAILURES) {
    try {
      require("./backupAlert").notifyMirrorFailing(err.message, consecutiveMirrorFailures);
    } catch (alertErr) {
      console.error("Failed to send backup-mirror alert email:", alertErr.message);
    }
  }
}

// Replays the write statements of ONE committed transaction (collected by
// pg.js's withTransaction, in execution order) onto the secondary database
// inside a single BEGIN/COMMIT of its own. pg.js only calls this AFTER the
// primary's COMMIT succeeded, so a rolled-back transaction is never mirrored,
// and the all-or-nothing wrapping means the secondary never ends up with
// half of a payment (e.g. the payments row without the matching student-due
// update). A single dedicated client is required — a transaction can't span
// pool.query() calls.
async function doMirrorTransaction(statements) {
  const targetPool = targetPoolForMirror();
  if (!targetPool) return;

  const tenant = tenantContext.get();
  const schemaName = tenant?.institution?.schema_name;

  const client = await targetPool.connect();
  let current = "BEGIN";
  try {
    if (schemaName) await client.query(`SET search_path TO "${schemaName}", public`);
    await client.query("BEGIN");
    for (const stmt of statements) {
      current = stmt.text;
      await client.query(stmt.text, stmt.params);
    }
    current = "COMMIT";
    await client.query("COMMIT");
    consecutiveMirrorFailures = 0;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // connection already broken — release() below discards it
    }
    recordMirrorFailure(err, current);
  } finally {
    try {
      if (schemaName) await client.query("SET search_path TO public");
    } catch {
      // see above
    } finally {
      client.release();
    }
  }
}

// Fire-and-forget on purpose — pg.js does not (and must not) await this.
function mirrorWrite(text, params) {
  doMirror(text, params).catch((err) => {
    // doMirror already catches everything internally; this is only a
    // last-resort net so a truly unexpected throw can never become an
    // unhandled promise rejection that crashes the process.
    console.error("Unexpected error in backup mirror:", err.message);
  });
}

// Fire-and-forget, same contract as mirrorWrite(): never awaited by pg.js,
// never throws. `statements` is an array of { text, params }.
function mirrorTransaction(statements) {
  if (!Array.isArray(statements) || !statements.length) return;
  doMirrorTransaction(statements).catch((err) => {
    console.error("Unexpected error in backup mirror (transaction):", err.message);
  });
}

module.exports = { mirrorWrite, mirrorTransaction, getMirrorStatus };
