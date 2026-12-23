import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { wasStaffSession } from "../lib/offlineSession";
import { canAccess, canViewAuditLogs, firstAllowedPath, type Permission } from "../lib/permissions";
import { Home } from "../pages/Home";
import { HudSpinner } from "./HudSpinner";

const PATH_PERMISSION: Record<string, Permission> = {
  "/": "dashboard",
  "/students": "students",
  "/attendance": "attendance",
  "/income": "income",
  "/expenses": "expenses",
  "/hifz": "hifz",
  "/results": "results",
  "/reports": "reports",
  "/website": "website",
  "/settings": "settings",
  "/gate": "gate",
  "/people-recognition": "recognition",
  // ধাপ ৪-খ — রিসাইকেল বিন: Admin + Super Admin (সার্ভারও আলাদাভাবে আটকায়)
  "/recycle-bin": "settings",
  // ধাপ ৩-৩ — প্ল্যাটফর্মকে বার্তা: Admin + Super Admin
  "/support": "settings",
};

export function ProtectedRoute() {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    // A visitor sees the public page at once instead of waiting for the login check.
    if (location.pathname === "/" && !wasStaffSession()) return <Home />;
    return (
      <div className="full-page-loader">
        <HudSpinner size={56} />
      </div>
    );
  }

  if (!user) {
    // Visitors landing on the site itself see the public institution page
    // instead of being bounced straight to the login form. Deep links into
    // other protected sections still redirect to login as before.
    if (location.pathname === "/") return <Home />;
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (location.pathname.startsWith("/audit-logs") && !canViewAuditLogs(user.role)) {
    return <Navigate to={firstAllowedPath(user.role)} replace />;
  }

  if (location.pathname.startsWith("/admissions") && !canAccess(user.role, "website")) {
    return <Navigate to={firstAllowedPath(user.role)} replace />;
  }

  const perm = Object.entries(PATH_PERMISSION).find(([path]) => (path === "/" ? location.pathname === "/" : location.pathname.startsWith(path)))?.[1];
  if (perm && !canAccess(user.role, perm)) {
    return <Navigate to={firstAllowedPath(user.role)} replace />;
  }

  return <Outlet />;
}
