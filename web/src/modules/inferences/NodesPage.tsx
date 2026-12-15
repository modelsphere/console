import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  FilterSelect,
  Input,
  PageBanner,
  PropertyList,
  ResourceTable,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
  type ResourceColumn,
  type ResourceRowAction,
} from "@modelsphere/ui";
import { Server, TriangleAlert } from "lucide-react";
import { api } from "@swiss/lib/api";
import { useModulePath } from "@/shell";
import { useT } from "@/modules/inferences/i18n";
import {
  FOCUSES,
  acceleratorsOf,
  byInventory,
  conditionTone,
  countByFocus,
  formatMemoryMiB,
  formatTotalMemoryMiB,
  largestFree,
  matchesFocus,
  matchesQuery,
  nodeMeta,
  nodeState,
  nodeTypeBreakdown,
  taintTone,
  totalMemorySummary,
  totals,
  type ExtendedNode,
  type Focus,
} from "@/modules/inferences/nodes-lib";
import { CardSlotStrip, CopyTextButton, MetricBar, VendorBadge } from "@/modules/inferences/components/ResourceCards";

const BADGE = { success: "success", warning: "warning", error: "destructive", neutral: "secondary" } as const;

export function NodesPage() {
  const t = useT();
  const p = useModulePath();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: 30_000 });
  const [focus, setFocus] = useState<Focus>("all");
  const [statusFilter, setStatusFilter] = useState<"" | "ready" | "cordoned" | "notReady">("");
  const q = params.get("q") ?? "";
  const setQ = (next: string) =>
    setParams((prev) => {
      const copy = new URLSearchParams(prev);
      if (next) copy.set("q", next);
      else copy.delete("q");
      return copy;
    }, { replace: true });

  const all = (nodes.data?.nodes ?? []) as ExtendedNode[];
  const known = !!nodes.data && !nodes.data.usageError;
  const counts = countByFocus(all, known);
  const sum = totals(all);
  const largest = largestFree(all, known);
  const types = nodeTypeBreakdown(all);
  const mem = totalMemorySummary(all, known);
  const readyCount = all.filter((n) => n.Ready).length;
  const cordonedCount = all.filter((n) => !n.Schedulable).length;
  const notReadyCount = all.filter((n) => !n.Ready).length;
  const gpuUsedPct = known && sum.gpus > 0 ? Math.round((sum.used / sum.gpus) * 100) : 0;
  const memUsedPct = known && mem.totalMiB > 0 ? Math.round((mem.usedMiB / mem.totalMiB) * 100) : 0;

  const shown = all
    .filter((n) => {
      if (statusFilter && nodeState(n).key !== statusFilter) return false;
      return matchesFocus(n, focus, known) && matchesQuery(n, q.trim());
    })
    .sort(byInventory(focus));

  const columns: ResourceColumn<ExtendedNode>[] = [
    {
      key: "Name",
      title: t("nodes.columns.name"),
      width: 186,
      fixed: "left",
      hideable: false,
      render: (n) => {
        const meta = nodeMeta(n);
        return (
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-primary" title={n.Name}>
                {n.Name}
              </span>
              {meta.rdma && (
                <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal text-muted-foreground">
                  RDMA
                </Badge>
              )}
            </div>
            {n.InternalIP && (
              <div className="mt-0.5 flex items-center gap-1 font-mono text-xs text-muted-foreground">
                <span className="truncate">{n.InternalIP}</span>
                <CopyTextButton value={n.InternalIP} label={t("nodes.copyIP")} />
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: "state",
      title: t("nodes.columns.state"),
      width: 96,
      render: (n) => (
        <div className="space-y-0.5 text-xs">
          {!n.Schedulable && (
            <div className="flex items-center gap-1.5 text-warning-text">
              <span className="size-1.5 shrink-0 rounded-full bg-warning" />
              <span>{t("nodes.state.cordoned")}</span>
            </div>
          )}
          <div className={cn("flex items-center gap-1.5", n.Ready ? "text-foreground" : "text-destructive-text")}>
            <span className={cn("size-1.5 shrink-0 rounded-full", n.Ready ? "bg-success" : "bg-destructive")} />
            <span>{t(n.Ready ? "nodes.state.ready" : "nodes.state.notReady")}</span>
          </div>
        </div>
      ),
    },
    {
      key: "accelerators",
      title: t("nodes.columns.accelerators"),
      render: (n) => {
        const groups = acceleratorsOf(n, known);
        if (groups.length === 0) return <span className="text-muted-foreground">-</span>;
        return (
          <div className="space-y-2">
            {groups.map((g) => (
              <div key={g.id} className="min-w-0 space-y-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-medium text-foreground" title={g.product}>
                    {g.product}
                  </span>
                </div>
                <CardSlotStrip
                  total={g.total}
                  used={g.used}
                  known={known}
                  label={t("nodes.wholeCards", { n: g.total })}
                />
              </div>
            ))}
          </div>
        );
      },
    },
    {
      key: "allocation",
      title: t("nodes.columns.allocation"),
      width: 156,
      render: (n) => {
        const groups = acceleratorsOf(n, known);
        if (groups.length === 0) return <span className="text-muted-foreground">-</span>;
        return (
          <div className="space-y-2">
            {groups.map((g) => {
              const pct = known && g.used !== undefined ? Math.round((g.used / g.total) * 100) : null;
              return (
                <MetricBar
                  key={g.id}
                  primary={t("nodes.cardCount", { n: g.total })}
                  percent={pct}
                  secondary={known ? t("nodes.freeShort", { n: g.free ?? 0 }) : undefined}
                  warn={known && (g.free ?? 0) === 0}
                />
              );
            })}
          </div>
        );
      },
    },
    {
      key: "vram",
      title: t("nodes.columns.vram"),
      width: 152,
      render: (n) => {
        const groups = acceleratorsOf(n, known);
        if (groups.length === 0) return <span className="text-muted-foreground">-</span>;
        return (
          <div className="space-y-2">
            {groups.map((g) => {
              const totalLabel = g.memoryMiB ? formatTotalMemoryMiB(g.memoryMiB * g.total) : undefined;
              if (!totalLabel) return <span key={g.id} className="block text-muted-foreground">-</span>;
              const pct = known && g.used !== undefined ? Math.round((g.used / g.total) * 100) : null;
              const perCard = formatMemoryMiB(g.memoryMiB);
              return (
                <MetricBar
                  key={g.id}
                  primary={totalLabel}
                  percent={pct}
                  secondary={perCard ? `${perCard}/${t("nodes.units.card")}` : undefined}
                  warn={known && (g.free ?? 0) === 0}
                />
              );
            })}
          </div>
        );
      },
    },
    {
      key: "system",
      title: t("nodes.columns.system"),
      width: 172,
      render: (n) => {
        const meta = nodeMeta(n);
        const osArch = [meta.os, meta.arch].filter(Boolean).join(" · ");
        const runtime = [n.Kubelet, meta.runtime].filter(Boolean).join(" · ");
        return (
          <div className="min-w-0">
            <div className="truncate text-sm">{osArch || "-"}</div>
            {runtime && <div className="truncate font-mono text-xs text-muted-foreground">{runtime}</div>}
          </div>
        );
      },
    },
  ];

  const rowActions: ResourceRowAction<ExtendedNode>[] = [
    {
      key: "gpus",
      label: t("nodes.actions.viewCards"),
      disabled: (n) => (acceleratorsOf(n, known).length === 0 ? t("nodes.actions.noCards") : false),
      onClick: (n) => navigate(p(`gpus?node=${encodeURIComponent(n.Name)}`)),
    },
  ];

  return (
    <div className="flex h-full flex-col">
      <PageBanner title={t("nodes.title")} description={t("nodes.description")} icon={<Server className="size-5" />} />
      <div className="min-h-0 flex-1 space-y-4 overflow-auto bg-surface-page p-4">
        {nodes.data?.usageError && (
          <Alert variant="warning">
            <TriangleAlert />
            <AlertDescription>{t("nodes.usageError", { error: nodes.data.usageError })}</AlertDescription>
          </Alert>
        )}

        {/* Unified horizontal KPI strip matching Rise Global BOSS compute-core/nodes */}
        <div className="grid grid-cols-2 gap-4 rounded-lg border border-border bg-card px-5 py-4 lg:grid-cols-5">
          <SummaryCell label={t("nodes.kpi.totalNodes")} value={all.length} unit={t("nodes.units.node")}>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <span className="size-1.5 rounded-full bg-success" />
                {t("nodes.state.ready")} {readyCount}
              </span>
              {cordonedCount > 0 && (
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-warning" />
                  {t("nodes.state.cordoned")} {cordonedCount}
                </span>
              )}
              {notReadyCount > 0 && (
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-destructive" />
                  {t("nodes.state.notReady")} {notReadyCount}
                </span>
              )}
            </div>
          </SummaryCell>

          <SummaryCell label={t("nodes.kpi.nodeTypes")} value={types.length} unit={t("nodes.units.kind")}>
            <div className="truncate text-xs text-muted-foreground">
              {types.map((x) => `${x.label} ${x.count}`).join(" · ") || "-"}
            </div>
          </SummaryCell>

          <SummaryCell label={t("nodes.kpi.totalCards")} value={sum.gpus} unit={t("nodes.units.card")}>
            <div className="truncate text-xs text-muted-foreground">
              {known ? t("nodes.kpi.allocatedSummary", { used: sum.used, pct: gpuUsedPct }) : t("nodes.kpi.notMeasured")}
            </div>
          </SummaryCell>

          <SummaryCell
            label={t("nodes.kpi.totalVram")}
            value={mem.totalMiB > 0 ? formatTotalMemoryMiB(mem.totalMiB)!.split(" ")[0]! : "-"}
            unit={mem.totalMiB > 0 ? formatTotalMemoryMiB(mem.totalMiB)!.split(" ")[1] : undefined}
          >
            <div className="truncate text-xs text-muted-foreground">
              {mem.totalMiB > 0 && known
                ? t("nodes.kpi.vramUsedSummary", { used: formatTotalMemoryMiB(mem.usedMiB) ?? "0 GiB", pct: memUsedPct })
                : t("nodes.kpi.notMeasured")}
            </div>
          </SummaryCell>

          <SummaryCell label={t("nodes.kpi.free")} value={known ? sum.free : "-"} unit={known ? t("nodes.units.card") : undefined}>
            <div className={cn("truncate text-xs", known && sum.free > 0 && sum.placeableFree === 0 ? "text-warning" : "text-muted-foreground")}>
              {!known
                ? t("nodes.kpi.notMeasured")
                : largest.free > 0
                  ? t("nodes.kpi.largestInline", { n: largest.free })
                  : t("nodes.kpi.noRoom")}
            </div>
          </SummaryCell>
        </div>

        <ResourceTable<ExtendedNode>
          toolbarLayout="inline"
          data={shown}
          loading={nodes.isFetching}
          error={nodes.error}
          onRetry={() => void nodes.refetch()}
          rowKey="Name"
          columns={columns}
          rowActions={rowActions}
          showRefresh
          onRefresh={() => void nodes.refetch()}
          filters={
            <>
              <div className="w-60 shrink-0">
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("nodes.search")} className="w-full" />
              </div>
              <FilterSelect
                title={t("nodes.columns.state")}
                options={[
                  { value: "ready", label: t("nodes.state.ready"), description: String(all.filter((n) => nodeState(n).key === "ready").length) },
                  { value: "cordoned", label: t("nodes.state.cordoned"), description: String(all.filter((n) => nodeState(n).key === "cordoned").length) },
                  { value: "notReady", label: t("nodes.state.notReady"), description: String(all.filter((n) => nodeState(n).key === "notReady").length) },
                ]}
                value={statusFilter}
                onValueChange={(v) => setStatusFilter(v as "" | "ready" | "cordoned" | "notReady")}
              />
              <FilterSelect
                title={t("nodes.kpi.nodeTypes")}
                options={FOCUSES.filter((f) => f !== "all").map((f) => ({
                  value: f,
                  label: t(`nodes.focus.${f}`),
                  description: String(counts[f as Exclude<Focus, "all">]),
                }))}
                value={focus === "all" ? "" : focus}
                onValueChange={(v) => setFocus((v || "all") as Focus)}
              />
            </>
          }
          expandable={{ render: (n) => <NodeDetail n={n} known={known} /> }}
          emptyTitle={t("nodes.empty")}
        />
      </div>
    </div>
  );
}

function SummaryCell({
  label,
  value,
  unit,
  children,
}: {
  label: string;
  value: number | string;
  unit?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="flex items-baseline gap-1">
        <span className="text-2xl font-semibold tabular-nums text-foreground">{value}</span>
        {unit && <span className="text-xs text-muted-foreground">{unit}</span>}
      </div>
      {children}
    </div>
  );
}

function NodeDetail({ n, known }: { n: ExtendedNode; known: boolean }) {
  const t = useT();
  const groups = acceleratorsOf(n, known);
  const meta = nodeMeta(n);
  const defaultTab = groups.length > 0 ? "cards" : "node";

  return (
    <Tabs defaultValue={defaultTab} className="gap-3 p-4">
      <TabsList>
        {groups.length > 0 && (
          <TabsTrigger value="cards">
            {t("nodes.detail.cards")} <span className="text-xs text-muted-foreground">{groups.length}</span>
          </TabsTrigger>
        )}
        <TabsTrigger value="pods">
          {t("nodes.detail.pods")} {n.gpuPods?.length ? <span className="text-xs text-muted-foreground">{n.gpuPods.length}</span> : null}
        </TabsTrigger>
        <TabsTrigger value="node">{t("nodes.detail.node")}</TabsTrigger>
      </TabsList>

      {groups.length > 0 && (
        <TabsContent value="cards">
          <div className="overflow-hidden rounded-md border border-border bg-card">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-surface-toolbar text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("gpus.columns.model")}</th>
                  <th className="px-3 py-2 font-medium">{t("gpus.columns.vendor")}</th>
                  <th className="px-3 py-2 font-medium">{t("gpus.columns.resource")}</th>
                  <th className="px-3 py-2 font-medium">{t("gpus.columns.vram")}</th>
                  <th className="px-3 py-2 font-medium">{t("gpus.columns.total")}</th>
                  <th className="px-3 py-2 font-medium">{t("gpus.columns.free")}</th>
                  <th className="px-3 py-2 font-medium">{t("gpus.columns.driver")}</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.id} className="border-t border-border/60 first:border-t-0">
                    <td className="px-3 py-2 font-medium">{g.product}</td>
                    <td className="px-3 py-2"><VendorBadge vendor={g.vendor} /></td>
                    <td className="px-3 py-2 font-mono text-xs text-muted-foreground">{g.resource || "-"}</td>
                    <td className="px-3 py-2 tabular-nums">{formatMemoryMiB(g.memoryMiB) ?? "-"}</td>
                    <td className="px-3 py-2 tabular-nums">{g.total}</td>
                    <td className="px-3 py-2 tabular-nums">{known ? (g.free ?? 0) : "-"}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      {[g.driver, g.runtime].filter(Boolean).join(" · ") || "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TabsContent>
      )}

      <TabsContent value="pods">
        {n.gpuPods?.length ? (
          <div className="overflow-hidden rounded-md border border-border bg-card">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-surface-toolbar text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("nodes.detail.pod")}</th>
                  <th className="px-3 py-2 font-medium">{t("nodes.detail.namespace")}</th>
                  <th className="w-20 px-3 py-2 text-right font-medium">GPU</th>
                </tr>
              </thead>
              <tbody>
                {n.gpuPods.map((pod) => (
                  <tr key={`${pod.namespace}/${pod.name}`} className="border-t border-border/60 first:border-t-0">
                    <td className="px-3 py-2 font-mono text-xs">{pod.name}</td>
                    <td className="px-3 py-2">{pod.namespace}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{pod.gpus}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("nodes.detail.noPods")}</p>
        )}
      </TabsContent>

      <TabsContent value="node" className="space-y-3">
        <PropertyList
          columns={2}
          items={[
            { label: t("nodes.detail.kubelet"), value: n.Kubelet || "-" },
            { label: t("nodes.detail.system"), value: [meta.os, meta.arch].filter(Boolean).join(" · ") || "-" },
            { label: t("nodes.detail.internalIP"), value: n.InternalIP || "-" },
            { label: t("nodes.detail.externalIP"), value: n.ExternalIP || "-" },
            { label: t("gpus.columns.driver"), value: [meta.driver, meta.runtime].filter(Boolean).join(" · ") || "-" },
            { label: "RDMA", value: meta.rdma ? t("nodes.detail.rdmaReady") : "-" },
          ]}
        />
        {!!n.Taints?.length && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">{t("nodes.detail.taints")}:</span>
            {n.Taints.map((x) => (
              <Badge key={x} variant={BADGE[taintTone(x)]} className="font-mono font-normal">
                {x}
              </Badge>
            ))}
          </div>
        )}
        {!!n.Conditions?.length && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">{t("nodes.detail.conditions")}:</span>
            {n.Conditions.map((c) => (
              <Badge
                key={c.Type}
                variant={BADGE[conditionTone(c)]}
                title={[c.Reason, c.Message].filter(Boolean).join(" — ") || undefined}
                className="font-normal"
              >
                {c.Type}={c.Status}
              </Badge>
            ))}
          </div>
        )}
      </TabsContent>
    </Tabs>
  );
}
