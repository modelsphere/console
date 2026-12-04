import { createContext, use, useEffect } from "react";
import { loginPath, Navigate, useLocation } from "@swiss/lib/host";
import { useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { api, onUnauthorized, type Session } from "@swiss/lib/api";
import { setupRedirect } from "@swiss/lib/setup";
import { ErrorState, Loading } from "@swiss/components/States";

// Descendant routes share the session resolved by Gate.
const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = use(SessionContext);
  if (!s) throw new Error("useSession outside a Session gate");
  return s;
}

export function useSessionQuery(): UseQueryResult<Session> {
  return useQuery({
    queryKey: ["session"],
    queryFn: api.session,
    staleTime: 60_000,
    retry: false,
  });
}

// Mark the saved profile ready before refetching so navigation can leave setup immediately.
export function markSetUp(qc: QueryClient) {
  qc.setQueryData<Session>(["session"], (s) => s && { ...s, initialized: true, setUp: true });
  qc.invalidateQueries({ queryKey: ["session"] });
}

export function Gate({ children, pending = <Loading what="the session" /> }: { children: React.ReactNode; pending?: React.ReactNode }) {
  const session = useSessionQuery();
  const { pathname } = useLocation();
  const qc = useQueryClient();

  // Recheck the session if a request reports an expired login.
  useEffect(() => {
    onUnauthorized(() => qc.invalidateQueries({ queryKey: ["session"] }));
    return () => onUnauthorized(null);
  }, [qc]);

  if (session.isPending) return pending;
  if (session.error) return <ErrorState what="the session" error={session.error} />;

  // Under console there is no swiss login: console gets in with swissd's front-proxy key.
  if (!session.data.authenticated) {
    if (loginPath) return <Navigate to={loginPath} replace state={{ from: pathname }} />;
    return <ErrorState what="swissd" error={new Error("swissd did not accept console; give console swissd's proxyKey (swiss chart auth.proxyKey)")} />;
  }
  const to = setupRedirect(session.data, pathname);
  if (to) return <Navigate to={to} replace />;
  return <SessionContext value={session.data}>{children}</SessionContext>;
}
