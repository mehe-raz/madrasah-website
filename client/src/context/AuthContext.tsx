import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api } from "../lib/api";
import { useAppSettings, useLanguage } from "./AppSettingsContext";
import { clearOfflineSessionData, wasStaffSession } from "../lib/offlineSession";
import { activateOfflineOwner, countUnsyncedAfterFlush, removePushSubscription } from "../lib/sessionCleanup";
import type { AuthUser } from "../types";

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  /** true = the password was right, but the second code is still needed. */
  login: (email: string, password: string, code?: string) => Promise<boolean>;
  register: (name: string, email: string, password: string) => Promise<void>;
  /** false = user chose to stay logged in (unsynced offline entries warning). */
  logout: () => Promise<boolean>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const { tr } = useLanguage();
  const { refreshSettings, refreshClassOptions, refreshClassTree } = useAppSettings();

  const refresh = useCallback(async () => {
    try {
      const { user: u } = await api.me();
      // Logged in, but this device had no record of it, so nothing was loaded yet.
      if (!wasStaffSession()) void Promise.all([refreshSettings(), refreshClassOptions(), refreshClassTree()]);
      activateOfflineOwner(`staff:${u.id}`, u.role);
      setUser(u);
    } catch {
      setUser(null);
    }
  }, [refreshSettings, refreshClassOptions, refreshClassTree]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time async auth check on mount; setLoading only runs after the promise settles, not synchronously
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = useCallback(async (email: string, password: string, code?: string) => {
    const answer = await api.login(email, password, code);
    if (answer.needCode) return true;
    const u = answer.user;
    activateOfflineOwner(`staff:${u.id}`, u.role);
    // Saves the session answer, so the very next opening works offline too.
    void api.me().catch(() => {});
    // These were refused before login; without them the class lists stay empty
    // (and unsaved for offline) until the next reload.
    void Promise.all([refreshSettings(), refreshClassOptions(), refreshClassTree()]);
    setUser(u);
    return false;
  }, [refreshSettings, refreshClassOptions, refreshClassTree]);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const { user: u } = await api.register(name, email, password);
    activateOfflineOwner(`staff:${u.id}`, u.role);
    void Promise.all([refreshSettings(), refreshClassOptions(), refreshClassTree()]);
    setUser(u);
  }, [refreshSettings, refreshClassOptions, refreshClassTree]);

  const logout = useCallback(async () => {
    const unsynced = await countUnsyncedAfterFlush();
    if (unsynced > 0 && !window.confirm(tr("offline.logoutPending", { count: unsynced }))) return false;
    // Push cleanup needs the login cookie, so it runs before the server logout.
    await removePushSubscription(api.unsubscribePush);
    await api.logout();
    await clearOfflineSessionData();
    setUser(null);
    return true;
  }, [tr]);

  const value = useMemo(
    () => ({ user, loading, login, register, logout, refresh }),
    [user, loading, login, register, logout, refresh]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- hook lives with its provider/context; splitting would touch many unrelated consumer files (AGENTS.md Rule 1: minimal diff)
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
