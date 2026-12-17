import { createContext, useContext, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, LoadingBlock } from "@modelsphere/ui";
import { ApiError, api, isRetryableError, type Capabilities } from "@/shell/api";
import { useAuth } from "@/shell/auth";
import { useT } from "@/shell/i18n";
import type { ConsoleModule } from "@/shell/module";
import { DEFAULT_QUERY_GC_TIME_MS, MAX_QUERY_RETRIES } from "@/shell/query";

export const CAPABILITIES_STALE_TIME_MS = 60_000;

export interface CapabilityState {
  data?: Capabilities;
  loading: boolean;
  failed: boolean;
  stale?: boolean;
  error?: unknown;
  retry: () => void;
}

export const CapabilityContext = createContext<CapabilityState>({
  loading: true,
  failed: false,
  stale: false,
  retry: () => undefined,
});

export function CapabilitiesProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const query = useQuery({
    queryKey: ["capabilities", me?.name, me?.uid],
    queryFn: ({ signal }) => api.capabilities(signal),
    enabled: !!me && !me.requirePasswordReset,
    staleTime: CAPABILITIES_STALE_TIME_MS,
    gcTime: DEFAULT_QUERY_GC_TIME_MS,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
    retry: (failureCount, error) => failureCount < MAX_QUERY_RETRIES && isRetryableError(error),
  });
  const hasData = !!me && query.data !== undefined;
  return (
    <CapabilityContext.Provider
      value={{
        data: hasData ? query.data : undefined,
        loading: query.isPending,
        failed: query.isError && !hasData,
        stale: query.isError && hasData,
        error: query.isError ? query.error : undefined,
        retry: () => void query.refetch(),
      }}
    >
      {children}
    </CapabilityContext.Provider>
  );
}

export function useCapabilities(): CapabilityState {
  return useContext(CapabilityContext);
}

export function availableModules(modules: ConsoleModule[], data?: Capabilities): ConsoleModule[] {
  return modules
    .filter((module) => !module.capability || (data?.[module.capability]?.configured && data[module.capability].canRead))
    .map((module) => module.capability ? {
      ...module,
      pages: module.pages.filter((page) => !page.requiresWrite || data?.[module.capability!]?.canWrite),
    } : module);
}

function formatCapabilityError(error: unknown, t: ReturnType<typeof useT>): string {
  if (error instanceof ApiError) {
    return error.status > 0 ? `HTTP ${error.status}` : t("capability.networkError");
  }
  if (error instanceof Error) {
    return t("capability.networkError");
  }
  return "";
}

export function CapabilityStaleBanner() {
  const { stale, error, retry } = useCapabilities();
  const t = useT("shell");
  if (!stale) return null;
  const detail = formatCapabilityError(error, t);
  return (
    <div role="status" className="flex items-center justify-between gap-3 border-b bg-warning/10 px-4 py-2 text-sm text-foreground">
      <span>{detail ? t("capability.staleDetail", { detail }) : t("capability.stale")}</span>
      <Button type="button" size="sm" variant="outline" onClick={retry}>{t("capability.retry")}</Button>
    </div>
  );
}

export function CapabilityGuard({ capability, write = false, children }: { capability: string; write?: boolean; children: ReactNode }) {
  const state = useCapabilities();
  const t = useT("shell");
  let message: string;
  if (state.loading) return <LoadingBlock />;
  if (state.failed) message = t("capability.failed");
  else if (!state.data?.[capability]?.configured) message = t("capability.unconfigured");
  else if (!state.data[capability].canRead || (write && !state.data[capability].canWrite)) message = t("capability.forbidden");
  else return children;
  const detail = state.failed ? formatCapabilityError(state.error, t) : "";
  return (
    <div className="space-y-3 p-6" role="status">
      <p>{message}</p>
      {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
      {state.failed && <Button variant="outline" onClick={state.retry}>{t("capability.retry")}</Button>}
    </div>
  );
}
