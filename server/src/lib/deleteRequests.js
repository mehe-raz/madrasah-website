const db = require("../db");
const { createNotification } = require("./notifications");
const { deleteToBin } = require("./recycleBin");

function isApprovalRole(role) {
  return role === "Super Admin" || role === "Admin";
}

function publicRequest(row) {
  return {
    id: row.id,
    entityType: row.entityType,
    entityId: row.entityId,
    label: row.label,
    amount: row.amount,
    requestedBy: row.requestedBy,
    requestedByName: row.requestedByName,
    status: row.status,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    resolvedBy: row.resolvedBy,
    payload: row.payload || "",
  };
}

async function createDeleteRequest({ entityType, entityId, label, amount, user, payload }) {
  const existing = await db.get(
    `SELECT * FROM delete_requests WHERE "entityType" = $1 AND "entityId" = $2 AND status = 'pending'`,
    [entityType, entityId]
  );
  if (existing) return publicRequest(existing);

  const result = await db.run(
    `INSERT INTO delete_requests
     ("entityType", "entityId", label, amount, "requestedBy", "requestedByName", status, "createdAt", payload)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8) RETURNING id`,
    [
      entityType,
      entityId,
      label,
      Number(amount) || 0,
      user?.id || null,
      user?.name || "",
      new Date().toISOString(),
      payload ? JSON.stringify(payload) : "",
    ]
  );
  const row = await db.get("SELECT * FROM delete_requests WHERE id = $1", [result.insertId]);

  await createNotification({
    type: "delete-request",
    title: "নতুন ডিলিট রিকোয়েস্ট",
    body: label,
    entityType: "delete-request",
    entityId: row.id,
    link: "/",
    targetRoles: ["Admin", "Super Admin"],
  });

  return publicRequest(row);
}

// Approved delete requests also go through the recycle bin (lib/recycleBin.js),
// so an approved deletion can be undone for 30 days. `actor` is the approver.
async function deleteEntity(entityType, entityId, actor) {
  const binType = {
    income: "income",
    "payment-delete": "payment",
    expense: "expense",
    "user-delete": "user",
  }[entityType];
  if (!binType) return false;
  const result = await deleteToBin(binType, entityId, actor);
  return result.deleted;
}

async function applyUserUpdate(entityId, payload) {
  const existing = await db.get("SELECT * FROM users WHERE id = $1", [entityId]);
  if (!existing) return false;
  const update = { ...payload };
  if (update.name !== undefined) {
    await db.run("UPDATE users SET name = $1 WHERE id = $2", [String(update.name).trim(), entityId]);
  }
  if (update.email !== undefined) {
    await db.run("UPDATE users SET email = $1 WHERE id = $2", [String(update.email).trim().toLowerCase(), entityId]);
  }
  if (update.role !== undefined) {
    await db.run('UPDATE users SET role = $1, "isProtected" = $2 WHERE id = $3', [
      update.role,
      update.role === "Super Admin" ? 1 : 0,
      entityId,
    ]);
  }
  if (update.passwordHash !== undefined) {
    await db.run('UPDATE users SET "passwordHash" = $1 WHERE id = $2', [update.passwordHash, entityId]);
  }
  return true;
}

module.exports = { applyUserUpdate, createDeleteRequest, deleteEntity, isApprovalRole, publicRequest };
