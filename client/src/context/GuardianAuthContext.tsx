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
import type { GuardianUser } from "../types";

interface GuardianAuthContextValue {
  user: GuardianUser | null;
  loading: boolean;
  login: (identifier: string, password: string) => Promise<void>;
  /** false = user chose to stay logged in (unsynced offline entries warning). */
  logout: () => Promise<boolean>;
  refresh: () => Promise<void>;
}

const GuardianAuthContext = createContext<GuardianAuthContextValue | null>(null);

export function GuardianAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<GuardianUser | null>(null);
  const [loading, setLoading] = useState(true);
  const { tr } = useLanguage();

  const refresh = useCallback(async () => {
    try {
      const { user: u } = await api.guardian.me();
      activateOfflineOwner(`guardian:${u.id}`);
      setUser(u);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time async session check on mount, same pattern as AuthContext
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = useCallback(async (identifier: string, password: string) => {
    const { user: u } = await api.guardian.login(identifier, password);
    activateOfflineOwner(`guardian:${u.id}`);
    void api.guardian.me().catch(() => {}); // saved for an offline start
    setUser(u);
  }, []);

  const logout = useCallback(async () => {
    const unsynced = await countUnsyncedAfterFlush();
    if (unsynced > 0 && !window.confirm(tr("offline.logoutPending", { count: unsynced }))) return false;
    // Push cleanup needs the login cookie, so it runs before the server logout.
    await removePushSubscription(api.guardian.unsubscribePush);
    await api.guardian.logout();
    await clearOfflineSessionData();
    setUser(null);
    return true;
  }, [tr]);

  const value = useMemo(() => ({ user, loading, login, logout, refresh }), [user, loading, login, logout, refresh]);

  return <GuardianAuthContext.Provider value={value}>{children}</GuardianAuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- hook lives with its provider/context, same as useAuth in AuthContext.tsx
export function useGuardianAuth() {
  const ctx = useContext(GuardianAuthContext);
  if (!ctx) throw new Error("useGuardianAuth must be used within GuardianAuthProvider");
  return ctx;
}
