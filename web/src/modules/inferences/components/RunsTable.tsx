import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  LoadingBlock,
  ResourceTable,
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  type ResourceColumn,
} from "@modelsphere/ui";
import { TriangleAlert } from "lucide-react";
import { CopyButton, formatDateTime, useModulePath } from "@/shell";
import { api, type Run } from "@swiss/lib/api";
import { usePollOptions } from "@swiss/lib/polling";
import { useT } from "@/modules/inferences/i18n";
import { detailPath } from "@/modules/inferences/lib";

const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");

export function took(r: Pick<Run, "startedAt" | "endedAt">): string {
  const s = Math.max(0, Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000));
  if (!Number.isFinite(s)) return "-";
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${s % 60 ? `${s % 60}s` : ""}` : `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
}

export function RunsTable({
  namespace,
  release,
  action,
  showService,
  fill,
  title,
  titleActions,
  filters,
  activeFilters,
  onRemoveFilter,
}: {
  namespace?: string;
  release?: string;
  action?: string;
  showService?: boolean;
  fill?: boolean;
  title?: ReactNode;
  titleActions?: ReactNode;
  filters?: ReactNode;
  activeFilters?: { key: string; label: string; display: string }[];
  onRemoveFilter?: (key: string) => void;
}) {
  const t = useT();
  const p = useModulePath();
  const poll = usePollOptions(20_000);
  const [selected, setSelected] = useState<Run | null>(null);
  const runs = useQuery({
    queryKey: ["runs", namespace ?? "", release ?? "", action ?? ""],
    queryFn: () => api.runs({ namespace, release, action, limit: 200 }),
    ...poll,
  });

  const columns: ResourceColumn<Run>[] = [
    { key: "startedAt", title: t("runs.columns.time"), width: 162, render: (r) => formatDateTime(r.startedAt) },
    { key: "action", title: t("runs.columns.action"), width: 76, render: (r) => t(`runsPage.actions.${r.action}`, { defaultValue: r.action }) },
    ...(showService
      ? [
          {
            key: "release",
            title: t("runsPage.service"),
            width: 210,
            render: (r: Run) => (
              <div className="min-w-0">
                <Link
                  to={p(detailPath(r.release, r.namespace))}
                  onClick={(e) => e.stopPropagation()}
                  title={r.release}
                  className="block truncate font-medium text-primary hover:underline"
                >
                  {r.release}
                </Link>
                <div className="truncate text-xs text-muted-foreground" title={r.namespace}>
                  {r.namespace}
                </div>
              </div>
            ),
          },
        ]
      : []),
    {
      key: "result",
      title: t("runs.columns.result"),
      width: 92,
      render: (r) => <RunResultBadge run={r} />,
    },
    { key: "took", title: t("runsPage.took"), width: 72, render: (r) => <span className="tabular-nums">{took(r)}</span> },
    { key: "revision", title: t("runs.columns.revision"), width: 68, render: (r) => (r.revision !== undefined ? <span className="font-mono">r{r.revision}</span> : "-") },
    { key: "planHash", title: t("runsPage.plan"), width: 118, defaultHidden: !showService, render: (r) => <span className="font-mono text-xs" title={r.planHash}>{r.planHash.replace(/^sha256:/, "").slice(0, 12)}</span> },
    { key: "actor", title: t("runs.columns.actor"), width: 92, render: (r) => r.actor || "-" },
    {
      key: "note",
      title: t("runs.columns.note"),
      render: (r) => {
        const text = r.error ?? r.note;
        return text ? (
          <span className={r.error ? "block truncate text-destructive" : "block truncate text-muted-foreground"} title={text}>
            {text}
          </span>
        ) : (
          "-"
        );
      },
    },
  ];

  return (
    <>
      <ResourceTable<Run>
        height={fill ? "fill" : "auto"}
        toolbarLayout="inline"
        showColumnToggle={!!showService}
        title={title}
        titleActions={titleActions}
        filters={filters}
        activeFilters={activeFilters}
        onRemoveFilter={onRemoveFilter}
        showRefresh={!!showService}
        onRefresh={() => void runs.refetch()}
        data={runs.data?.runs ?? []}
        loading={runs.isFetching}
        error={runs.error}
        onRetry={() => void runs.refetch()}
        rowKey="id"
        columns={columns}
        onRowClick={(r) => setSelected(r)}
        rowActions={[{ key: "output", label: t("runs.viewOutput"), onClick: (r) => setSelected(r) }]}
        emptyTitle={runs.data && !runs.data.hasStore ? t("overview.noStore") : t("runs.empty")}
      />
      <RunDetailSheet run={selected} onClose={() => setSelected(null)} />
    </>
  );
}

function RunResultBadge({ run }: { run: Run }) {
  const t = useT();
  if (run.error) return <Badge variant="destructive">{t("runs.failed")}</Badge>;
  return <Badge variant={run.changed ? "success" : "secondary"}>{t(run.changed ? "runs.changed" : "runs.unchanged")}</Badge>;
}

export function RunDetailSheet({ run, onClose }: { run: Run | null; onClose: () => void }) {
  const t = useT();
  const p = useModulePath();
  const detail = useQuery({
    queryKey: ["run", run?.id ?? 0],
    queryFn: () => api.run(run!.id),
    enabled: Boolean(run),
  });

  const actionLabel = run ? t(`runsPage.actions.${run.action}`, { defaultValue: run.action }) : "";
  const shortPlan = run ? run.planHash.replace(/^sha256:/, "").slice(0, 12) : "";
  const outputText = detail.data?.output?.replace(ANSI, "") ?? "";

  return (
    <Sheet dismissible open={Boolean(run)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" size="2xl" className="gap-0 p-0">
        {run && (
          <>
            <SheetHeader className="border-b px-6 py-4 pr-14">
              <div className="flex flex-wrap items-center gap-2">
                <SheetTitle className="text-base font-semibold">
                  {actionLabel} · {run.release}
                </SheetTitle>
                <RunResultBadge run={run} />
              </div>
              <SheetDescription className="flex flex-wrap items-center gap-2 text-xs">
                <Link to={p(detailPath(run.release, run.namespace))} onClick={onClose} className="font-mono text-primary hover:underline">
                  {run.namespace}/{run.release}
                </Link>
                <span>·</span>
                <span>{formatDateTime(run.startedAt)}</span>
                <span>·</span>
                <span className="tabular-nums">{took(run)}</span>
              </SheetDescription>
            </SheetHeader>

            <SheetBody className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-6 py-4">
              <div className="grid shrink-0 grid-cols-2 gap-3 rounded-lg border bg-muted/30 p-3.5 text-xs sm:grid-cols-4">
                <MetaCell label={t("runs.columns.revision")} value={run.revision !== undefined ? `r${run.revision}` : "-"} mono />
                <MetaCell label={t("runsPage.took")} value={took(run)} mono />
                <MetaCell label={t("runs.columns.actor")} value={run.actor || "-"} />
                <div className="flex flex-col gap-1">
                  <span className="text-muted-foreground">{t("runsPage.plan")}</span>
                  <div className="flex items-center gap-1">
                    <span className="truncate font-mono text-foreground" title={run.planHash}>{shortPlan || "-"}</span>
                    {run.planHash && <CopyButton text={run.planHash} className="size-6 px-0" />}
                  </div>
                </div>
              </div>

              {run.error && (
                <Alert variant="destructive" className="shrink-0">
                  <TriangleAlert />
                  <AlertDescription className="break-all font-mono text-xs">{run.error}</AlertDescription>
                </Alert>
              )}

              {run.note && (
                <div className="shrink-0 rounded-lg border bg-muted/20 px-3.5 py-2.5 text-xs">
                  <span className="text-muted-foreground">{t("runs.columns.note")}：</span>
                  <span className="break-all font-mono text-foreground">{run.note}</span>
                </div>
              )}

              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card">
                <div className="flex shrink-0 items-center justify-between border-b bg-muted/40 px-3.5 py-2">
                  <span className="text-xs font-medium text-foreground">{t("runs.output")}</span>
                  {outputText && <CopyButton text={outputText} label={t("runs.copyOutput")} />}
                </div>
                <div className="min-h-0 flex-1 overflow-auto p-3">
                  {detail.isPending ? (
                    <LoadingBlock className="min-h-24 bg-transparent" />
                  ) : detail.error ? (
                    <p className="text-sm text-destructive">{detail.error.message}</p>
                  ) : !outputText ? (
                    <p className="py-8 text-center text-xs text-muted-foreground">{t("runs.emptyOutput")}</p>
                  ) : (
                    <RunDiffLines text={outputText} />
                  )}
                </div>
              </div>
            </SheetBody>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function MetaCell({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground">{label}</span>
      <span className={mono ? "font-mono text-foreground" : "text-foreground"}>{value}</span>
    </div>
  );
}

function RunDiffLines({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <pre className="font-mono text-xs leading-relaxed">
      {lines.map((line, idx) => {
        const lineClass = line.startsWith("+")
          ? "bg-success/10 text-success"
          : line.startsWith("-")
            ? "bg-destructive/10 text-destructive"
            : line.startsWith("@@") || line.startsWith("Comparing ")
              ? "font-medium text-primary"
              : "text-foreground/85";
        return (
          <div key={idx} className={`whitespace-pre-wrap break-words px-2 py-0.5 ${lineClass}`}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}
