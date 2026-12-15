// ============================================================================
// lib/support.js — প্রতিষ্ঠান ↔ প্ল্যাটফর্ম সুপার অ্যাডমিন বার্তা
// ============================================================================
// An institution's Admin/Super Admin writes to the platform operator from
// inside their app (routes/support.js); the operator answers from the platform
// panel (routes/platform.js, public-platform/app.js). Tables live in the
// REGISTRY schema (sql/registry_schema.sql) so the operator has one inbox for
// every institution. The pure rules at the top are unit-tested in
// lib/__tests__/support.test.js; the rest talks to the registry database.
// ============================================================================

const registryDb = require("../registryDb");
const { sendMail } = require("./mailer");

const CATEGORIES = ["data", "billing", "technical", "other"];
const STATUSES = ["open", "answered", "closed"];
const LIMITS = { subjectMin: 3, subjectMax: 120, body: 4000, listMax: 200 };

// ---- pure rules ------------------------------------------------------------

// Strips control characters (keeps \n and \t) and normalises line endings;
// the text is always rendered escaped, this just keeps stored data tidy.
function cleanText(value, max) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, max);
}

// Who is waiting for whom: an institution message waits for the platform
// ("open"), a platform reply waits for the institution ("answered"). A closed
// thread is reopened by any new message.
function statusAfterMessage(sender) {
  return sender === "platform" ? "answered" : "open";
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function snippet(text, max = 120) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// ---- database --------------------------------------------------------------

const pool = () => registryDb.registryPool;

const THREAD_COLUMNS = `t.id, t.institution_id AS "institutionId", t.subject, t.category, t.status,
  t.created_by_name AS "createdByName", t.created_by_role AS "createdByRole",
  t.created_at AS "createdAt", t.last_message_at AS "lastMessageAt",
  t.institution_unread AS "institutionUnread", t.platform_unread AS "platformUnread"`;

const MESSAGE_COLUMNS = `id, sender, sender_name AS "senderName", body, created_at AS "createdAt"`;

async function inTransaction(fn) {
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function createThread({ institutionId, subject, category, body, user }) {
  return inTransaction(async (client) => {
    const thread = (
      await client.query(
        `INSERT INTO registry.support_threads
           (institution_id, subject, category, status, created_by_name, created_by_role, platform_unread)
         VALUES ($1, $2, $3, 'open', $4, $5, 1)
         RETURNING id`,
        [institutionId, cleanText(subject, LIMITS.subjectMax), CATEGORIES.includes(category) ? category : "other", user?.name || "", user?.role || ""]
      )
    ).rows[0];
    await client.query(
      `INSERT INTO registry.support_messages (thread_id, sender, sender_name, body) VALUES ($1, 'institution', $2, $3)`,
      [thread.id, user?.name || "", cleanText(body, LIMITS.body)]
    );
    return thread.id;
  });
}

// sender 'institution' must name its own institutionId (a thread of another
// institution is "not found"); sender 'platform' passes institutionId = null.
async function addMessage({ threadId, institutionId = null, sender, senderName, body }) {
  return inTransaction(async (client) => {
    const found = (
      await client.query(`SELECT id, institution_id FROM registry.support_threads WHERE id = $1 FOR UPDATE`, [threadId])
    ).rows[0];
    if (!found || (institutionId !== null && found.institution_id !== institutionId)) {
      throw httpError(404, "বার্তা খুঁজে পাওয়া যায়নি");
    }
    await client.query(
      `INSERT INTO registry.support_messages (thread_id, sender, sender_name, body) VALUES ($1, $2, $3, $4)`,
      [threadId, sender, senderName || "", cleanText(body, LIMITS.body)]
    );
    const fromPlatform = sender === "platform";
    await client.query(
      `UPDATE registry.support_threads
       SET status = $2, last_message_at = now(),
           institution_unread = institution_unread + $3,
           platform_unread = platform_unread + $4
       WHERE id = $1`,
      [threadId, statusAfterMessage(sender), fromPlatform ? 1 : 0, fromPlatform ? 0 : 1]
    );
    return found.institution_id;
  });
}

async function setStatus({ threadId, institutionId = null, status }) {
  if (!STATUSES.includes(status)) throw httpError(400, "অবৈধ অবস্থা");
  const params = [threadId, status];
  let scope = "";
  if (institutionId !== null) {
    params.push(institutionId);
    scope = " AND institution_id = $3";
  }
  const result = await pool().query(`UPDATE registry.support_threads SET status = $2 WHERE id = $1${scope}`, params);
  if (result.rowCount === 0) throw httpError(404, "বার্তা খুঁজে পাওয়া যায়নি");
}

async function listForInstitution(institutionId) {
  const { rows } = await pool().query(
    `SELECT ${THREAD_COLUMNS},
            (SELECT body FROM registry.support_messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS "lastBody"
     FROM registry.support_threads t
     WHERE t.institution_id = $1
     ORDER BY t.last_message_at DESC, t.id DESC LIMIT $2`,
    [institutionId, LIMITS.listMax]
  );
  return rows.map((r) => ({ ...r, lastBody: snippet(r.lastBody) }));
}

async function getForInstitution(institutionId, threadId) {
  const thread = (
    await pool().query(`SELECT ${THREAD_COLUMNS} FROM registry.support_threads t WHERE t.id = $1 AND t.institution_id = $2`, [threadId, institutionId])
  ).rows[0];
  if (!thread) throw httpError(404, "বার্তা খুঁজে পাওয়া যায়নি");
  const messages = (await pool().query(`SELECT ${MESSAGE_COLUMNS} FROM registry.support_messages WHERE thread_id = $1 ORDER BY id`, [threadId])).rows;
  // Opening the thread = reading the platform's replies.
  if (thread.institutionUnread > 0) {
    await pool().query(`UPDATE registry.support_threads SET institution_unread = 0 WHERE id = $1`, [threadId]);
    thread.institutionUnread = 0;
  }
  return { thread, messages };
}

// "active" (default) = open + answered, i.e. everything not yet resolved.
async function listForPlatform({ status = "active", institutionId } = {}) {
  const where = [];
  const params = [];
  if (status === "active") where.push(`t.status <> 'closed'`);
  else if (STATUSES.includes(status)) {
    params.push(status);
    where.push(`t.status = $${params.length}`);
  }
  if (institutionId) {
    params.push(institutionId);
    where.push(`t.institution_id = $${params.length}`);
  }
  params.push(LIMITS.listMax);
  const { rows } = await pool().query(
    `SELECT ${THREAD_COLUMNS}, i.name AS "institutionName", i.code AS "institutionCode",
            (SELECT body FROM registry.support_messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS "lastBody"
     FROM registry.support_threads t
     JOIN registry.institutions i ON i.id = t.institution_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY (t.platform_unread > 0) DESC, t.last_message_at DESC, t.id DESC LIMIT $${params.length}`,
    params
  );
  return rows.map((r) => ({ ...r, lastBody: snippet(r.lastBody) }));
}

async function summaryForPlatform() {
  const row = (
    await pool().query(
      `SELECT COUNT(*) FILTER (WHERE status = 'open')::int AS open,
              COUNT(*) FILTER (WHERE status = 'answered')::int AS answered,
              COUNT(*) FILTER (WHERE status = 'closed')::int AS closed,
              COUNT(*) FILTER (WHERE platform_unread > 0)::int AS unread
       FROM registry.support_threads`
    )
  ).rows[0];
  return row;
}

async function getForPlatform(threadId) {
  const thread = (
    await pool().query(
      `SELECT ${THREAD_COLUMNS}, i.name AS "institutionName", i.code AS "institutionCode", i.status AS "institutionStatus",
              i.contact_name AS "contactName", i.contact_email AS "contactEmail", i.contact_phone AS "contactPhone"
       FROM registry.support_threads t JOIN registry.institutions i ON i.id = t.institution_id WHERE t.id = $1`,
      [threadId]
    )
  ).rows[0];
  if (!thread) throw httpError(404, "বার্তা খুঁজে পাওয়া যায়নি");
  const messages = (await pool().query(`SELECT ${MESSAGE_COLUMNS} FROM registry.support_messages WHERE thread_id = $1 ORDER BY id`, [threadId])).rows;
  if (thread.platformUnread > 0) {
    await pool().query(`UPDATE registry.support_threads SET platform_unread = 0 WHERE id = $1`, [threadId]);
    thread.platformUnread = 0;
  }
  return { thread, messages };
}

// ---- best-effort notifications (never break the send itself) ---------------

async function notifyPlatformOwner({ institution, subject, category, body }) {
  const to = (process.env.PLATFORM_OWNER_EMAIL || "").trim();
  if (!to) return false;
  try {
    await sendMail({
      to,
      subject: `📩 নতুন বার্তা — ${institution.name}: ${snippet(subject, 80)}`,
      html: `
        <p><strong>${escapeHtml(institution.name)}</strong> (${escapeHtml(institution.code)}) প্ল্যাটফর্মকে বার্তা পাঠিয়েছে।</p>
        <p><strong>বিষয়:</strong> ${escapeHtml(subject)} &nbsp;|&nbsp; <strong>ধরন:</strong> ${escapeHtml(category)}</p>
        <blockquote style="white-space:pre-wrap">${escapeHtml(snippet(body, 600))}</blockquote>
        <p>উত্তর দিতে প্ল্যাটফর্ম অ্যাডমিন → "বার্তা" খুলুন।</p>`,
    });
    return true;
  } catch (err) {
    console.error("[support] owner e-mail not sent:", err.message);
    return false;
  }
}

// In-app notification for the institution's admins + an e-mail to its contact
// address (if one is on file). Runs inside the institution's tenant context so
// the existing notification bell shows it.
async function notifyInstitutionOfReply({ institution, threadId, subject, body }) {
  try {
    const tenantResolve = require("../middleware/tenantResolve");
    const { createNotification } = require("./notifications");
    const adminPush = require("./adminPush");
    await tenantResolve.withTenantByCode(
      institution.code,
      async () => {
        await createNotification({
          type: "support_reply",
          title: "প্ল্যাটফর্ম থেকে উত্তর এসেছে",
          body: snippet(`${subject}: ${body}`, 300),
          entityType: "support_thread",
          entityId: threadId,
          link: "/support",
          targetRoles: ["Super Admin", "Admin"],
        });
        // Phone/browser push (the Android app is this same web app, so this is
        // what makes the reply show up on the lock screen). Best effort: it
        // silently does nothing when push isn't configured.
        try {
          await adminPush.notifyByRole(["Super Admin", "Admin"], {
            title: "📩 প্ল্যাটফর্ম থেকে উত্তর এসেছে",
            body: snippet(`${subject}: ${body}`, 120),
            url: "/support",
          });
        } catch (err) {
          console.error("[support] push notification failed:", err.message);
        }
      },
      { allowInactive: true }
    );
  } catch (err) {
    console.error("[support] in-app notification failed:", err.message);
  }
  if (institution.contact_email) {
    try {
      await sendMail({
        to: institution.contact_email,
        subject: `প্ল্যাটফর্ম থেকে উত্তর: ${snippet(subject, 80)}`,
        html: `
          <p>আপনার পাঠানো বার্তার উত্তর এসেছে।</p>
          <blockquote style="white-space:pre-wrap">${escapeHtml(snippet(body, 600))}</blockquote>
          <p>পুরো কথোপকথন দেখতে আপনার অ্যাপে লগইন করে "প্ল্যাটফর্মকে বার্তা" খুলুন।</p>`,
      });
    } catch (err) {
      console.error("[support] reply e-mail not sent:", err.message);
    }
  }
}

module.exports = {
  CATEGORIES,
  STATUSES,
  LIMITS,
  cleanText,
  statusAfterMessage,
  snippet,
  createThread,
  addMessage,
  setStatus,
  listForInstitution,
  getForInstitution,
  listForPlatform,
  summaryForPlatform,
  getForPlatform,
  notifyPlatformOwner,
  notifyInstitutionOfReply,
};
