import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@modelsphere/ui";
import { api, type InferenceCredential } from "@/modules/playground/api";
import { useT } from "@/modules/playground/i18n";
import { targetLabel, targetTitle, type NotReady, type Target } from "@/modules/playground/targets";

// Only the local selection revision enters the query cache. Model results
// from a previous key are discarded and pending requests can be cancelled.
export function useModels(managed: boolean, key: InferenceCredential | undefined, revision: number) {
  const picker = useId();
  const scoped = managed || key !== undefined;
  return useQuery({
    queryKey: scoped ? ["playground", "credential-targets", picker, revision] : ["playground", "targets"],
    queryFn: async ({ signal }) => {
      if (!scoped) return api.targets();
      if (managed) {
        const models = await api.models(key, signal);
        return models.map(({ id }): Target => ({ id, model: id, release: id, namespace: "", ready: true }));
      }
      const [targets, models] = await Promise.all([api.targets(), api.models(key, signal)]);
      const allowed = new Set(models.map(({ id }) => id));
      return targets.filter((target) => target.ready && allowed.has(target.model));
    },
    enabled: managed ? Boolean(key) : key !== "",
    gcTime: scoped ? 0 : undefined,
    retry: false,
  });
}

function subtitleLine(m: Target): string {
  if (m.catalogModel) {
    return [m.catalogModel + (m.version ? ` v${m.version}` : ""), m.variant].filter(Boolean).join(" · ");
  }
  if (m.kind === "fleet" && m.ready && m.route) {
    return `route=${m.route}`;
  }
  return "";
}

export function ModelSelect({ id, value, onChange, className, list, loading }: {
  id?: string;
  value: string;
  onChange: (model: string) => void;
  className?: string;
  list: Target[];
  loading: boolean;
}) {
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
          const sub = subtitleLine(m);
          return (
            <SelectItem key={m.id} value={m.id} disabled={!m.ready}>
              <div className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate">{title}</span>
                  {m.ready && m.model && m.model !== title ? (
                    <span className="truncate font-mono text-xs text-muted-foreground">model={m.model}</span>
                  ) : null}
                </span>
                {sub ? <span className="truncate text-xs text-muted-foreground">{sub}</span> : null}
                {m.ready ? null : <span className="text-xs text-muted-foreground">{reasonText(t, m.reason)}</span>}
              </div>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

function reasonText(t: ReturnType<typeof useT>, r?: NotReady): string {
  switch (r?.kind) {
    case "noRoute":
      return t("modelSelect.reason.noRoute");
    case "notPublished":
      return t("modelSelect.reason.notPublished", { route: r.route });
    case "notServing":
      return t("modelSelect.reason.notServing", { route: r.route });
    case "stopped":
      return t("modelSelect.reason.stopped");
    default:
      return "";
  }
}

// NoModels explains a list with nothing to talk to: no deployment yet, or none
// ready -- each not-ready one named with why, linked to its own page. A failed
// request is modelsHint's to explain.
export function NoModels({ className, list }: { className?: string; list: Target[] }) {
  const t = useT();
  if (!list.length) {
    return (
      <p className={`text-xs text-muted-foreground ${className ?? ""}`}>
        {t("modelSelect.noneHint")}{" "}
        <Link to="/inferences" className="text-primary underline-offset-4 hover:underline">
          {t("modelSelect.deploy")}
        </Link>
      </p>
    );
  }
  return (
    <div className={`space-y-1 text-xs text-muted-foreground ${className ?? ""}`}>
      <p>{t("modelSelect.noneReadyHint")}</p>
      <ul className="space-y-0.5">
        {list.map((m) => (
          <li key={m.id}>
            <Link to={detailPath(m)} className="text-primary underline-offset-4 hover:underline">
              {targetTitle(m)}
            </Link>
            {": "}
            {reasonText(t, m.reason)}
          </li>
        ))}
      </ul>
    </div>
  );
}

// Links back to the fleet's or deployment's detail page.
function detailPath(m: Target): string {
  if (m.kind === "fleet" && m.fleetName) {
    return `/inference-fleets/${encodeURIComponent(m.fleetName)}/details?${new URLSearchParams({ namespace: m.namespace })}`;
  }
  return `/inferences/${encodeURIComponent(m.release)}/details?${new URLSearchParams({ namespace: m.namespace })}`;
}
