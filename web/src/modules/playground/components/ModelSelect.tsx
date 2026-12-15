import { managedTargets } from "../managedAccess";
import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@modelsphere/ui";
import { api, type InferenceCredential } from "@/modules/playground/api";
import { useT } from "@/modules/playground/i18n";
import { targetLabel, targetTitle, type Target } from "@/modules/playground/targets";
import { usePlaygroundTargetProviders } from "@/shell/playground-targets";
import { usePermissions } from "@/shell/permissions";

// Only the local selection revision enters the query cache. Model results
// from a previous key are discarded and pending requests can be cancelled.
export function useModels(managed: boolean | "fleets" = false, key?: InferenceCredential, revision = 0) {
  const picker = useId();
  const providers = usePlaygroundTargetProviders();
  const { has, username } = usePermissions();
  const scoped = managed || key !== undefined;
  const providerKey = providers.map((provider) => [provider.registration, !provider.permission || has(provider.permission)]);
  return useQuery({
    queryKey: managed === "fleets" ? ["playground", "fleets", username, picker] : scoped
      ? ["playground", "credential-targets", picker, revision, username, providerKey]
      : ["playground", "targets", username, providerKey],
    queryFn: async ({ signal }) => {
      if (managed === "fleets") return managedTargets();
      if (!scoped) return api.targets({ providers, hasPermission: has, signal });
      if (managed) {
        const models = await api.models(key, signal);
        return models.map(({ id }): Target => ({ id, kind: "router", model: id, label: id, ready: true }));
      }
      const [targets, models] = await Promise.all([
        api.targets({ providers, hasPermission: has, signal }),
        api.models(key, signal),
      ]);
      const allowed = new Set(models.map(({ id }) => id));
      return targets.filter((target) => target.ready && allowed.has(target.model));
    },
    enabled: managed === "fleets" || (managed ? Boolean(key) : key !== ""),
    gcTime: scoped ? 0 : undefined,
    retry: false,
  });
}

export function useTarget(id: string): Target | undefined {
  const models = useModels();
  return models.data?.find((m) => m.id === id && m.ready);
}

interface ModelSelectViewProps {
  id?: string;
  value: string;
  onChange: (model: string) => void;
  className?: string;
  list: Target[];
  loading: boolean;
}

function ModelSelectView({ id, value, onChange, className, list, loading }: ModelSelectViewProps) {
  const t = useT();
  const anyReady = list.some((m) => m.ready);
  const items = list.map((m) => ({ value: m.id, label: targetLabel(m) }));
  const placeholder = loading
    ? t("common:status.loading")
    : !list.length
      ? t("modelSelect.none")
      : anyReady
        ? t("modelSelect.placeholder")
        : t("modelSelect.noneReady");
  return (
    // null, not "", is what makes Base UI show the placeholder.
    <Select<string> items={items} value={value || null} onValueChange={(v) => v && onChange(v)} disabled={!list.length}>
      <SelectTrigger id={id} className={`w-full ${className ?? ""}`}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {list.map((m) => {
          const title = targetTitle(m);
          return (
            <SelectItem key={m.id} value={m.id} disabled={!m.ready}>
              <div className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{title}</span>
                  {m.badge ? <span className="text-xs text-muted-foreground">{m.badge}</span> : null}
                  {m.ready && m.model && m.model !== title ? (
                    <span className="truncate font-mono text-xs text-muted-foreground">model={m.model}</span>
                  ) : null}
                </span>
                {m.groupLabel ? <span className="truncate text-xs text-muted-foreground">{m.groupLabel}</span> : null}
                {m.ready ? null : <span className="text-xs text-muted-foreground">{t("modelSelect.reason.unavailable")}</span>}
              </div>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

function ConnectedModelSelect(props: { id?: string; value: string; onChange: (model: string) => void; className?: string }) {
  const models = useModels();
  return <ModelSelectView {...props} list={models.data ?? []} loading={models.isLoading} />;
}

export function ModelSelect({ id, value, onChange, className, list, loading }: {
  id?: string;
  value: string;
  onChange: (model: string) => void;
  className?: string;
  list?: Target[];
  loading?: boolean;
}) {
  if (list === undefined) {
    return <ConnectedModelSelect id={id} value={value} onChange={onChange} className={className} />;
  }
  return <ModelSelectView id={id} value={value} onChange={onChange} className={className} list={list} loading={Boolean(loading)} />;
}

function NoModelsView({ className, list }: { className?: string; list: Target[] }) {
  const t = useT();
  const providers = usePlaygroundTargetProviders();
  const { has } = usePermissions();
  const managePath = providers.find((provider) => (!provider.permission || has(provider.permission)) && (provider.managePath || provider.catalogPath));
  const createPath = managePath?.managePath || managePath?.catalogPath;
  if (list.some((m) => m.ready)) return null;
  if (!list.length) {
    return (
      <p className={`text-xs text-muted-foreground ${className ?? ""}`}>
        {t("modelSelect.noTargetsHint")}{" "}
        {createPath ? <Link to={createPath} className="text-primary underline-offset-4 hover:underline">
          {t("modelSelect.manage")}
        </Link> : null}
      </p>
    );
  }
  return (
    <div className={`space-y-1 text-xs text-muted-foreground ${className ?? ""}`}>
      <p>{t("modelSelect.noneReadyHint")}</p>
      <ul className="space-y-0.5">
        {list.map((m) => {
          const path = m.detailPath;
          return (
            <li key={m.id}>
              {path ? <Link to={path} className="text-primary underline-offset-4 hover:underline">
                {targetTitle(m)}
              </Link> : <span>{targetTitle(m)}</span>}
              {": "}
              {t("modelSelect.reason.unavailable")}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ConnectedNoModels({ className }: { className?: string }) {
  const models = useModels();
  if (!models.isSuccess) return null;
  return <NoModelsView className={className} list={models.data} />;
}

export function NoModels({ className, list }: { className?: string; list?: Target[] }) {
  if (list === undefined) return <ConnectedNoModels className={className} />;
  return <NoModelsView className={className} list={list} />;
}
