// Roles & permissions now live in one place: server/src/config/roles.js.
// This file's ROLE_PERMISSIONS is auto-generated from that source — see
// scripts/sync-roles.js. Do not edit roles.generated.ts by hand.
import { ROLE_PERMISSIONS } from "./roles.generated";

export type Permission =
  | "dashboard"
  | "students"
  | "attendance"
  | "income"
  | "expenses"
  | "hifz"
  | "results"
  | "reports"
  | "settings"
  | "website"
  | "assignments"
  | "staff"
  | "staffAttendance"
  // docs/SHIFT_SCHEDULE_PLAN.md, Phase 5 — shift master data + class/staff
  // shift assignment (routes/shifts.js, routes/classShifts.js).
  | "shifts"
  // docs/CCTV_INTEGRATION_PLAN.md, Phase 2 — camera bridge + camera CRUD
  // (routes/cameras.js). Admin/Super Admin only.
  | "cameras"
  // docs/PEOPLE_RECOGNITION.md — Admin/Super Admin + Teacher (only checks answers).
  | "recognition"
  // docs/GATE_ACCESS_PLAN.md, ভাগ ১ — gate rule book (routes/gate.js).
  // Admin/Super Admin only.
  | "gate"
  // docs/GATE_ACCESS_PLAN.md, ভাগ ৩ — leave passes (routes/gatePasses.js).
  // Admin/Super Admin + Teacher (own classes).
  | "gatePass";

const ROLE_PERMISSIONS_MAP: Record<string, readonly string[]> = ROLE_PERMISSIONS;

export function canAccess(role: string, permission: Permission): boolean {
  const perms = ROLE_PERMISSIONS_MAP[role] || [];
  if (perms.includes("*")) return true;
  return perms.includes(permission);
}

export function canManageUsers(role: string): boolean {
  return role === "Super Admin" || role === "Admin";
}

export function canBackup(role: string): boolean {
  return role === "Super Admin";
}

// Custom-domain is a billing-plan-level setting (Step 6), same sensitivity
// tier as backup/restore — restricted to Super Admin, same as canBackup.
export function canManageDomain(role: string): boolean {
  return role === "Super Admin";
}

// docs/SHIFT_SCHEDULE_PLAN.md, Phase 5 — same Admin/Super Admin tier as
// the "shifts" permission key in server/src/config/roles.js.
export function canManageShifts(role: string): boolean {
  return role === "Super Admin" || role === "Admin";
}

export function canViewAuditLogs(role: string): boolean {
  return role === "Super Admin";
}

export function firstAllowedPath(role: string): string {
  const fallbackOrder: { permission: Permission; path: string }[] = [
    { permission: "dashboard", path: "/" },
    { permission: "attendance", path: "/attendance" },
    { permission: "hifz", path: "/hifz" },
    { permission: "results", path: "/results" },
    { permission: "assignments", path: "/assignments" },
    { permission: "students", path: "/students" },
    { permission: "income", path: "/income" },
    { permission: "expenses", path: "/expenses" },
    { permission: "reports", path: "/reports" },
    { permission: "settings", path: "/settings" },
  ];

  return fallbackOrder.find((item) => canAccess(role, item.permission))?.path || "/login";
}
