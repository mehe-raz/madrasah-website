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
import { useLanguage } from "./AppSettingsContext";
import { clearOfflineSessionData } from "../lib/offlineSession";
import { activateOfflineOwner, countUnsyncedAfterFlush, removePushSubscription } from "../lib/sessionCleanup";
import type { AuthUser } from "../types";

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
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

  const refresh = useCallback(async () => {
    try {
      const { user: u } = await api.me();
      activateOfflineOwner(`staff:${u.id}`, u.role);
      setUser(u);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time async auth check on mount; setLoading only runs after the promise settles, not synchronously
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    const { user: u } = await api.login(email, password);
    activateOfflineOwner(`staff:${u.id}`, u.role);
    setUser(u);
  }, []);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const { user: u } = await api.register(name, email, password);
    activateOfflineOwner(`staff:${u.id}`, u.role);
    setUser(u);
  }, []);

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
