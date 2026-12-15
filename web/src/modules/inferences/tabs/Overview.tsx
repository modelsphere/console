import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge, Button, PropertyList, SectionCard, cn } from "@modelsphere/ui";
import { CircleCheck, CircleDashed, CircleX, Loader2, TriangleAlert } from "lucide-react";
import { formatDateTime } from "@/shell";
import {
  api,
  type LLMScalerSpec,
  type LLMScalerStatus,
  type ModelRouteSpec,
  type ModelRouteStatus,
  type ObjectResult,
  type Plan,
  type ReleaseStatus,
  type Run,
} from "@swiss/lib/api";
import { pick, useAutoscaling } from "@swiss/components/ReleaseObjects";
import { isUninstalling } from "@swiss/lib/phase";
import { AccessPoint } from "@swiss/components/Endpoint";
import { useT } from "@/modules/inferences/i18n";
import { installSteps, modelLine, releaseState, type Step, type StepState } from "@/modules/inferences/lib";
import { StatusDot } from "@/modules/inferences/components/StatusDot";
import { InstallMethodLabel } from "@/modules/inferences/components/InstallMethodLabel";
import { LoadHint } from "@/modules/inferences/components/LoadHint";
import { EventRow, useReleaseEvents } from "@/modules/inferences/tabs/Events";
import { RunDetailSheet } from "@/modules/inferences/components/RunsTable";

const RECENT = 5;

export function Overview({
  namespace,
  release,
  status: s,
  plan,
  objects,
  objectsUnreadable,
  onAllRuns,
  onAllEvents,
  onViewInstances,
}: {
  namespace: string;
  release: string;
  status: ReleaseStatus;
  plan?: Plan;
  objects?: ObjectResult[];
  objectsUnreadable: boolean;
  onAllRuns: () => void;
  onAllEvents: () => void;
  onViewInstances: () => void;
}) {
  const t = useT();
  const p = s.planStatus;
  const source = plan?.source;
  const events = useReleaseEvents(namespace, release, s.pods.map((p) => p.name));
  const runs = useQuery({
    queryKey: ["runs", namespace, release],
    queryFn: () => api.runs({ namespace, release, limit: 200 }),
  });
  const autoscale = useAutoscaling(namespace, release).data;

  if (!s.exists && !p && !isUninstalling(s)) {
    return <p className="rounded-lg border border-dashed p-6 text-muted-foreground">{t("detail.notFound")}</p>;
  }

  const steps = installSteps(
    s,
    pick<ModelRouteSpec, ModelRouteStatus>(objects, "ModelRoute"),
    pick<LLMScalerSpec, LLMScalerStatus>(objects, "LLMScaler"),
    objectsUnreadable,
    autoscale,
  );
  const updated = p?.updatedAt ?? p?.startedAt;
  const catalog = source && [source.catalogName ?? source.catalog, source.ref].filter(Boolean).join(" @ ");

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-4">
        <SectionCard title={t("overview.basic")}>
          <PropertyList
            columns={1}
            labelClassName="w-28 shrink-0"
            items={[
              {
                label: t("detail.fields.state"),
                value: (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <StatusDot state={releaseState(s)} />
                    {s.helmStatus && s.helmStatus !== "uninstalling" && <Badge variant="outline">helm {s.helmStatus}</Badge>}
                  </span>
                ),
              },
              { label: t("detail.fields.model"), value: modelLine(source ?? {}) || s.model },
              { label: t("detail.fields.catalog"), value: catalog },
              { label: t("detail.fields.chart"), value: plan && `${plan.chart.name}-${plan.chart.version}` },
              { label: t("detail.fields.revision"), value: s.exists ? String(s.revision) : undefined },
              { label: t("deploy.fields.applyWith"), value: s.backend && <InstallMethodLabel method={s.backend} /> },
              { label: t("detail.fields.route"), value: s.route && <code className="font-mono text-xs">/{s.route}/</code> },
              { label: t("detail.fields.namespace"), value: namespace },
              { label: t("detail.fields.updated"), value: updated && formatDateTime(updated) },
              { label: t("detail.fields.note"), value: p?.note && <span className="italic text-muted-foreground">{p.note}</span> },
            ].filter((i) => i.value)}
          />
        </SectionCard>

        <SectionCard title={t("overview.install")}>
          <div className="space-y-3">
            <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {steps.map((step) => (
                <StepTile key={step.key} step={step} />
              ))}
            </ol>
            {p?.error && <Callout tone="bad">{p.error}</Callout>}
            {isUninstalling(s) && <Callout tone="warn">{t("overview.uninstallingHint")}</Callout>}
            {p?.phase === "applying" && <Callout tone="warn">{t("overview.applyingHint")}</Callout>}
            <LoadHint status={s} onViewInstances={onViewInstances} />
            {s.warning && <Callout tone="warn">{s.warning}</Callout>}
          </div>
        </SectionCard>

        <SectionCard title={t("overview.access")} summary={s.route && <code className="font-mono">/{s.route}/</code>}>
          <AccessPoint status={s} />
        </SectionCard>
      </div>

      <div className="space-y-4">
      <SectionCard
        title={t("events.recent")}
        loading={events.isPending && !events.error}
        summary={t("events.recentHint", { n: RECENT })}
        actions={
          <Button variant="outline" size="sm" onClick={onAllEvents}>
            {t("actions.viewAll")}
          </Button>
        }
      >
        {events.error ? (
          <p className="text-sm text-muted-foreground">{t("events.noAccess", { error: events.error.message })}</p>
        ) : events.events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("events.empty")}</p>
        ) : (
          <ol className="-my-2.5 divide-y">
            {events.events.slice(0, RECENT).map((e, i) => (
              <EventRow key={i} e={e} compact />
            ))}
          </ol>
        )}
      </SectionCard>
      <SectionCard
        title={t("overview.recent")}
        loading={runs.isPending}
        summary={t("overview.recentHint", { n: RECENT })}
        actions={
          <Button variant="outline" size="sm" onClick={onAllRuns}>
            {t("actions.viewAll")}
          </Button>
        }
      >
        <RecentRuns runs={runs.data?.runs.slice(0, RECENT)} hasStore={runs.data?.hasStore ?? true} />
      </SectionCard>
      </div>
    </div>
  );
}

function RecentRuns({ runs, hasStore }: { runs?: Run[]; hasStore: boolean }) {
  const t = useT();
  const [selected, setSelected] = useState<Run | null>(null);
  if (!hasStore) return <p className="text-sm text-muted-foreground">{t("overview.noStore")}</p>;
  if (!runs?.length) return <p className="text-sm text-muted-foreground">{t("overview.noRuns")}</p>;
  return (
    <>
      <ol className="space-y-1.5">
        {runs.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => setSelected(r)}
              className="flex w-full gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
            >
              <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", r.error ? "bg-destructive" : r.changed ? "bg-success" : "bg-muted-foreground/60")} />
              <div className="min-w-0 flex-1 text-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {t(`runsPage.actions.${r.action}`, { defaultValue: r.action })}
                    {r.revision !== undefined && <span className="ml-1.5 font-normal text-muted-foreground">r{r.revision}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatDateTime(r.startedAt)}</span>
                </div>
                {r.actor && <div className="text-xs text-muted-foreground">{r.actor}</div>}
                {(r.error || r.note) && (
                  <div className={cn("mt-0.5 line-clamp-2 text-xs", r.error ? "text-destructive" : "text-muted-foreground")} title={r.error ?? r.note}>
                    {r.error ?? r.note}
                  </div>
                )}
              </div>
            </button>
          </li>
        ))}
      </ol>
      <RunDetailSheet run={selected} onClose={() => setSelected(null)} />
    </>
  );
}

const STEP_STYLE: Record<StepState, { icon: React.ReactNode; tile: string }> = {
  ok: { icon: <CircleCheck className="size-5 text-success" />, tile: "border-success/30 bg-success/5" },
  wait: { icon: <Loader2 className="size-5 animate-spin text-warning" />, tile: "border-warning/30 bg-warning/5" },
  bad: { icon: <CircleX className="size-5 text-destructive" />, tile: "border-destructive/30 bg-destructive/5" },
  off: { icon: <CircleDashed className="size-5 text-muted-foreground" />, tile: "border-dashed" },
};

function StepTile({ step }: { step: Step }) {
  const t = useT();
  const style = STEP_STYLE[step.state];
  const detail = t(`steps.${step.key}.${step.detail}`, step.params);
  return (
    <li className={cn("flex items-start gap-2.5 rounded-lg border p-3", style.tile)}>
      <span className="mt-0.5 shrink-0">{style.icon}</span>
      <div className="min-w-0">
        <div className={cn("text-sm font-medium", step.state === "off" && "text-muted-foreground")}>{t(`steps.${step.key}.label`)}</div>
        <div className="truncate text-xs text-muted-foreground" title={detail}>
          {detail}
        </div>
      </div>
    </li>
  );
}

function Callout({ tone, children }: { tone: "warn" | "bad"; children: React.ReactNode }) {
  return (
    <p className={cn("flex items-start gap-2 rounded-md px-3 py-2 text-sm", tone === "bad" ? "bg-destructive/10 text-destructive" : "bg-warning/10 text-warning")}>
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}
