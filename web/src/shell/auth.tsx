import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { ApiError, api, clearToken, login as apiLogin, subscribeSessionExpired, type Me } from "@/shell/api";

interface AuthState {
  me: Me | null;
  loading: boolean;
  sessionExpired: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useContext(QueryClientContext);
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const meRef = useRef<Me | null>(null);
  meRef.current = me;

  // On mount, ask who the caller is. A stale or invalid token clears the cookie
  // and resolves to logged-out; transient failures preserve the cookie so a reload recovers.
  useEffect(() => {
    const controller = new AbortController();
    api
      .me(controller.signal)
      .then((user) => {
        meRef.current = user;
        setSessionExpired(false);
        setMe(user);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) clearToken();
        meRef.current = null;
        setMe(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    return subscribeSessionExpired(() => {
      if (!meRef.current || meRef.current.authDisabled) return;
      meRef.current = null;
      clearToken();
      queryClient?.clear();
      setSessionExpired(true);
      setMe(null);
    });
  }, [queryClient]);

  const login = async (username: string, password: string) => {
    await apiLogin(username, password);
    const user = await api.me();
    queryClient?.clear();
    meRef.current = user;
    setSessionExpired(false);
    setMe(user);
  };

  const logout = () => {
    meRef.current = null;
    clearToken();
    queryClient?.clear();
    setSessionExpired(false);
    setMe(null);
  };

  return <AuthContext.Provider value={{ me, loading, sessionExpired, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}
