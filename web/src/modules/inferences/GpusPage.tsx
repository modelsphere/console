import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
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
} from "@modelsphere/ui";
import { Check, ChevronLeft, ChevronRight, Cpu, TriangleAlert, X } from "lucide-react";
import { api } from "@swiss/lib/api";
import { useModulePath } from "@/shell";
import { useT } from "@/modules/inferences/i18n";
import "./gpus-page.css";
import {
  acceleratorRows,
  formatMemoryMiB,
  formatTotalMemoryMiB,
  matchesAcceleratorQuery,
  productsOf,
  taintTone,
  type AcceleratorRow,
  type ExtendedNode,
  type Product,
} from "@/modules/inferences/nodes-lib";
import { CardSlotStrip, CopyTextButton, MetricBar, VendorBadge } from "@/modules/inferences/components/ResourceCards";

type Availability = "all" | "room" | "full" | "unavailable";
type ModelScope = "all" | "available";

interface WorkloadRow {
  id: string;
  pod: string;
  namespace: string;
  nodeName: string;
  product: string;
  gpus: number;
}

const BADGE = { success: "success", warning: "warning", error: "destructive", neutral: "secondary" } as const;

export function GpusPage() {
  const t = useT();
  const p = useModulePath();
  const [params, setParams] = useSearchParams();
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: 30_000 });

  const [modelQuery, setModelQuery] = useState("");
  const [modelScope, setModelScope] = useState<ModelScope>("all");
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [detailTab, setDetailTab] = useState<"nodes" | "workloads">("nodes");
  const [q, setQ] = useState("");
  const [availability, setAvailability] = useState<Availability>("all");

  const nodeParam = params.get("node") ?? "";
  const productParam = params.get("product") ?? "";

  const setParam = (patch: Record<string, string>) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      return next;
    }, { replace: true });

  const allNodes = (nodes.data?.nodes ?? []) as ExtendedNode[];
  const known = !!nodes.data && !nodes.data.usageError;
  const products = useMemo(() => productsOf(allNodes, known), [allNodes, known]);
  const allRows = useMemo(() => acceleratorRows(allNodes, known), [allNodes, known]);

  const filteredModels = useMemo(() => {
    const kw = modelQuery.trim().toLowerCase();
    return products.filter((pr) => {
      if (modelScope === "available" && (!known || pr.free <= 0)) return false;
      if (!kw) return true;
      return [pr.key, pr.vendor, pr.resource, pr.family ?? ""].join("\n").toLowerCase().includes(kw);
    });
  }, [products, modelQuery, modelScope, known]);

  // Resolve active model: explicit ?product=, else first model present on ?node=, else first visible model.
  const activeModel: Product | undefined = useMemo(() => {
    if (productParam) {
      const hit = products.find((pr) => pr.key === productParam);
      if (hit) return hit;
    }
    if (nodeParam) {
      const row = allRows.find((r) => r.nodeName === nodeParam);
      if (row) {
        const hit = products.find((pr) => pr.key === row.product);
        if (hit) return hit;
      }
    }
    return filteredModels[0] ?? products[0];
  }, [productParam, nodeParam, products, filteredModels, allRows]);

  const modelRows = useMemo(
    () => (activeModel ? allRows.filter((r) => r.product === activeModel.key) : []),
    [allRows, activeModel],
  );

  const modelNodeNames = useMemo(() => [...new Set(modelRows.map((r) => r.nodeName))].sort(), [modelRows]);

  const shownRows = useMemo(() => {
    const matchesAvail = (r: AcceleratorRow) => {
      const ok = r.ready && r.schedulable;
      if (availability === "room") return known && ok && (r.free ?? 0) > 0;
      if (availability === "full") return known && ok && (r.free ?? 0) === 0;
      if (availability === "unavailable") return !ok;
      return true;
    };
    return modelRows.filter(
      (r) => (!nodeParam || r.nodeName === nodeParam) && matchesAvail(r) && matchesAcceleratorQuery(r, q.trim()),
    );
  }, [modelRows, nodeParam, availability, known, q]);

  const workloads: WorkloadRow[] = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const list: WorkloadRow[] = [];
    for (const r of modelRows) {
      if (nodeParam && r.nodeName !== nodeParam) continue;
      for (const pod of r.pods) {
        if (kw && ![pod.name, pod.namespace, r.nodeName, r.product].join("\n").toLowerCase().includes(kw)) continue;
        list.push({
          id: `${r.nodeName}/${pod.namespace}/${pod.name}`,
          pod: pod.name,
          namespace: pod.namespace,
          nodeName: r.nodeName,
          product: r.product,
          gpus: pod.gpus,
        });
      }
    }
    return list;
  }, [modelRows, nodeParam, q]);

  const nodeColumns: ResourceColumn<AcceleratorRow>[] = [
    {
      key: "nodeName",
      title: t("gpus.columns.node"),
      width: 148,
      hideable: false,
      render: (r) => (
        <div className="min-w-0">
          <Link
            to={p(`nodes?q=${encodeURIComponent(r.nodeName)}`)}
            onClick={(e) => e.stopPropagation()}
            className="block truncate font-medium text-primary hover:underline"
            title={r.nodeName}
          >
            {r.nodeName}
          </Link>
          {r.internalIP && (
            <div className="mt-0.5 flex items-center gap-1 font-mono text-xs text-muted-foreground">
              <span className="truncate">{r.internalIP}</span>
              <CopyTextButton value={r.internalIP} label={t("nodes.copyIP")} />
            </div>
          )}
        </div>
      ),
    },
    {
      key: "state",
      title: t("gpus.columns.deviceState"),
      width: 84,
      render: (r) => (
        <div className="space-y-0.5 text-xs">
          <div className={cn("flex items-center gap-1.5", r.ready ? "text-foreground" : "text-destructive-text")}>
            <span className={cn("size-1.5 shrink-0 rounded-full", r.ready ? "bg-success" : "bg-destructive")} />
            <span>{t(r.ready ? "nodes.state.ready" : "nodes.state.notReady")}</span>
          </div>
          {!r.schedulable ? (
            <div className="flex items-center gap-1.5 text-warning-text">
              <span className="size-1.5 shrink-0 rounded-full bg-warning" />
              <span>{t("nodes.state.cordoned")}</span>
            </div>
          ) : known ? (
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <span className={cn("size-1.5 shrink-0 rounded-full", (r.free ?? 0) > 0 ? "bg-success" : "bg-warning")} />
              <span>{(r.free ?? 0) > 0 ? t("gpus.state.hasFree") : t("gpus.state.full")}</span>
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: "slots",
      title: t("gpus.columns.modelMode"),
      width: 184,
      render: (r) => (
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1.5">
            <VendorBadge vendor={r.vendor} />
            <span className="truncate font-mono text-xs text-muted-foreground">{r.resource || r.product}</span>
          </div>
          <CardSlotStrip
            total={r.total}
            used={r.used}
            known={known}
            label={t("nodes.wholeCards", { n: r.total })}
          />
        </div>
      ),
    },
    {
      key: "allocation",
      title: t("gpus.columns.allocation"),
      width: 134,
      render: (r) => (
        <MetricBar
          primary={t("nodes.cardCount", { n: r.total })}
          percent={known && r.used !== undefined ? Math.round((r.used / r.total) * 100) : null}
          secondary={known ? t("nodes.freeShort", { n: r.free ?? 0 }) : undefined}
          warn={known && (r.free ?? 0) === 0}
        />
      ),
    },
    {
      key: "vram",
      title: t("nodes.columns.vram"),
      width: 124,
      render: (r) => {
        const totalLabel = r.memoryMiB ? formatTotalMemoryMiB(r.memoryMiB * r.total) : undefined;
        if (!totalLabel) return <span className="text-muted-foreground">-</span>;
        return (
          <MetricBar
            primary={totalLabel}
            percent={known && r.used !== undefined ? Math.round((r.used / r.total) * 100) : null}
            secondary={formatMemoryMiB(r.memoryMiB)}
            warn={known && (r.free ?? 0) === 0}
          />
        );
      },
    },
    {
      key: "driver",
      title: t("gpus.columns.driver"),
      width: 118,
      render: (r) =>
        r.driver || r.runtime ? (
          <div className="min-w-0">
            <div className="truncate font-mono text-xs">{r.driver || "-"}</div>
            {r.runtime && <div className="truncate text-xs text-muted-foreground">{r.runtime}</div>}
          </div>
        ) : (
          "-"
        ),
    },
  ];

  const workloadColumns: ResourceColumn<WorkloadRow>[] = [
    {
      key: "pod",
      title: t("nodes.detail.pod"),
      hideable: false,
      render: (w) => (
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono text-xs font-medium text-foreground" title={w.pod}>
            {w.pod}
          </span>
          <CopyTextButton value={w.pod} label={w.pod} />
        </div>
      ),
    },
    { key: "namespace", title: t("nodes.detail.namespace"), width: 180 },
    {
      key: "nodeName",
      title: t("gpus.columns.node"),
      width: 160,
      render: (w) => (
        <Link to={p(`nodes?q=${encodeURIComponent(w.nodeName)}`)} className="font-medium text-primary hover:underline">
          {w.nodeName}
        </Link>
      ),
    },
    {
      key: "gpus",
      title: t("gpus.columns.allocatedCards"),
      width: 100,
      render: (w) => <span className="tabular-nums">{t("nodes.cardCount", { n: w.gpus })}</span>,
    },
  ];

  const activeTotalMem = activeModel?.memoryMiB ? formatTotalMemoryMiB(activeModel.memoryMiB * activeModel.gpus) : undefined;
  const activeUsedPct = activeModel && known && activeModel.gpus > 0 ? Math.round((activeModel.used / activeModel.gpus) * 100) : null;
  const activeUsedMem = activeModel?.memoryMiB && known ? formatTotalMemoryMiB(activeModel.memoryMiB * activeModel.used) : undefined;

  return (
    <div className="flex h-full flex-col">
      <PageBanner title={t("gpus.title")} description={t("gpus.description")} icon={<Cpu className="size-5" />} />
      <div className="min-h-0 flex-1 overflow-auto bg-surface-page p-4">
        {nodes.data?.usageError && (
          <Alert variant="warning" className="mb-4">
            <TriangleAlert />
            <AlertDescription>{t("nodes.usageError", { error: nodes.data.usageError })}</AlertDescription>
          </Alert>
        )}

        {nodes.error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{t("dashboard.nodesError", { error: nodes.error.message })}</span>
              <Button type="button" variant="outline" size="sm" onClick={() => void nodes.refetch()}>
                {t("dashboard.retry")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : !nodes.isLoading && products.length === 0 ? (
          <div className="rounded-lg border border-border bg-card p-10">
            <EmptyState title={t("gpus.empty")} />
          </div>
        ) : (
          <div className="flex min-h-full items-start gap-4">
            {/* Left Model Selector Panel — mirrors BOSS vast/device-models */}
            {!panelCollapsed && (
              <aside className="flex w-[260px] shrink-0 flex-col gap-3">
                <div className="flex items-center gap-2">
                  <Input
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder={t("gpus.modelSearch")}
                    className="h-8 flex-1 bg-card text-xs"
                  />
                  <div className="inline-flex shrink-0 rounded-md border border-border bg-card p-0.5 text-xs">
                    {(["all", "available"] as const).map((scope) => (
                      <button
                        key={scope}
                        type="button"
                        onClick={() => setModelScope(scope)}
                        className={cn(
                          "rounded px-2 py-1 transition-colors",
                          modelScope === scope
                            ? "bg-primary/10 font-medium text-primary"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {t(`gpus.scope.${scope}`)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  {filteredModels.map((pr) => {
                    const selected = activeModel?.key === pr.key;
                    const vram = formatMemoryMiB(pr.memoryMiB);
                    return (
                      <button
                        key={pr.key}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setParam({ product: pr.key })}
                        className={cn(
                          "w-full rounded-lg border bg-card p-3.5 text-left transition-colors",
                          selected
                            ? "border-primary/50 bg-primary/[0.04] ring-1 ring-primary/20"
                            : "border-border hover:border-primary/30",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-foreground" title={pr.key}>
                            {pr.key}
                          </span>
                          <VendorBadge vendor={pr.vendor} />
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="truncate font-mono">{pr.resource || "-"}</span>
                          <span className="shrink-0 font-medium tabular-nums text-foreground">
                            {t("nodes.cardCount", { n: pr.gpus })}
                          </span>
                        </div>
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          {vram && (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                              {vram}
                            </span>
                          )}
                          {pr.family && (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] capitalize text-muted-foreground">
                              {pr.family}
                            </span>
                          )}
                          {known && (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                              {t("nodes.freeShort", { n: pr.free })}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                  {filteredModels.length === 0 && (
                    <div className="rounded-lg border border-border bg-card p-6 text-center text-xs text-muted-foreground">
                      {t("gpus.empty")}
                    </div>
                  )}
                </div>
              </aside>
            )}

            {/* Panel Collapse Handle */}
            <button
              type="button"
              onClick={() => setPanelCollapsed((v) => !v)}
              aria-label={t(panelCollapsed ? "gpus.expandModels" : "gpus.collapseModels")}
              title={t(panelCollapsed ? "gpus.expandModels" : "gpus.collapseModels")}
              className="ms-gpus-collapse-handle"
            >
              {panelCollapsed ? <ChevronRight className="size-3.5" /> : <ChevronLeft className="size-3.5" />}
            </button>

            {/* Right Detail Panel — mirrors BOSS vast/device-models Basic Info + Device Details */}
            {activeModel && (
              <div className="min-w-0 flex-1 space-y-4">
                {/* Basic Info Summary Card */}
                <section className="rounded-lg border border-border bg-card p-5">
                  <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
                    {/* Left: specs + allocation/VRAM bars */}
                    <div className="min-w-0 space-y-3.5">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                        <span>{t("gpus.basicInfo")}</span>
                        <span className="text-muted-foreground">·</span>
                        <span className="truncate">{activeModel.key}</span>
                        <VendorBadge vendor={activeModel.vendor} />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {activeModel.memoryMiB && (
                          <span className="font-medium text-foreground">
                            {formatMemoryMiB(activeModel.memoryMiB)} / {t("nodes.units.card")}
                          </span>
                        )}
                        {activeModel.family && (
                          <span className="rounded-full border border-border px-2 py-0.5 capitalize">
                            {activeModel.family}
                          </span>
                        )}
                        {activeModel.resource && (
                          <span className="rounded-full border border-border px-2 py-0.5 font-mono">
                            {activeModel.resource}
                          </span>
                        )}
                        {activeModel.runtimes.map((rt) => (
                          <span key={rt} className="rounded-full border border-border px-2 py-0.5">
                            {rt}
                          </span>
                        ))}
                      </div>

                      <div className="space-y-3 pt-1">
                        <MetricBar
                          primary={`${t("gpus.columns.allocation")} · ${t("nodes.cardCount", { n: activeModel.gpus })}`}
                          percent={activeUsedPct}
                          secondary={known ? `${activeModel.used}/${activeModel.gpus}` : undefined}
                          warn={known && activeModel.free === 0}
                        />
                        {activeTotalMem && (
                          <MetricBar
                            primary={`${t("nodes.kpi.totalVram")} · ${activeTotalMem}`}
                            percent={activeUsedPct}
                            secondary={activeUsedMem ? `${activeUsedMem}` : undefined}
                            warn={known && activeModel.free === 0}
                          />
                        )}
                      </div>
                    </div>

                    {/* Right: big total count + capability tags + 2x2 pill summary grid */}
                    <div className="min-w-0 space-y-4 xl:border-l xl:border-border/70 xl:pl-6">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-3xl font-semibold tabular-nums text-foreground">{activeModel.gpus}</span>
                          <span className="text-xs text-muted-foreground">
                            {t("nodes.units.card")} {t("gpus.title")}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="gap-1 border-emerald-200 bg-emerald-50 font-normal text-emerald-700">
                            <Check className="size-3" />
                            {t("gpus.caps.wholeCard")}
                          </Badge>
                          {activeModel.rdmaNodes > 0 && (
                            <Badge variant="outline" className="gap-1 border-emerald-200 bg-emerald-50 font-normal text-emerald-700">
                              <Check className="size-3" />
                              RDMA ({activeModel.rdmaNodes})
                            </Badge>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 border-t border-border/70 pt-3 sm:grid-cols-2">
                        <PillMetric label={t("gpus.summary.usage")}>
                          <StatPill label={t("gpus.summary.used")} value={known ? activeModel.used : "-"} />
                          <StatPill label={t("gpus.summary.free")} value={known ? activeModel.free : "-"} />
                        </PillMetric>
                        <PillMetric label={t("gpus.summary.capacity")}>
                          <StatPill label={t("gpus.summary.nodes")} value={activeModel.nodes} />
                          <StatPill label={t("gpus.summary.largest")} value={known ? activeModel.largest : "-"} />
                        </PillMetric>
                        <PillMetric label={t("gpus.summary.state")}>
                          <StatPill label={t("nodes.state.ready")} value={activeModel.readyGpus} />
                          <StatPill label={t("gpus.summary.abnormal")} value={activeModel.abnormalGpus} />
                        </PillMetric>
                        <PillMetric label={t("gpus.summary.workloads")}>
                          <StatPill label="Pod" value={workloads.length} />
                          <StatPill label={t("gpus.summary.driver")} value={activeModel.drivers.length || "-"} />
                        </PillMetric>
                      </div>
                    </div>
                  </div>
                </section>

                {/* Device Details Section */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-medium text-foreground">{t("gpus.deviceDetails")}</h2>
                  </div>

                  <Tabs value={detailTab} onValueChange={(v) => setDetailTab(v as "nodes" | "workloads")} className="gap-3">
                    <TabsList variant="line">
                      <TabsTrigger value="nodes">
                        {t("gpus.tabs.byNode")} <span className="ms-1 text-xs text-muted-foreground">{modelRows.length}</span>
                      </TabsTrigger>
                      <TabsTrigger value="workloads">
                        {t("gpus.tabs.workloads")} <span className="ms-1 text-xs text-muted-foreground">{workloads.length}</span>
                      </TabsTrigger>
                    </TabsList>

                    <TabsContent value="nodes">
                      <ResourceTable<AcceleratorRow>
                        toolbarLayout="inline"
                        data={shownRows}
                        loading={nodes.isFetching}
                        error={nodes.error}
                        onRetry={() => void nodes.refetch()}
                        rowKey="id"
                        columns={nodeColumns}
                        showRefresh
                        onRefresh={() => void nodes.refetch()}
                        filters={
                          <>
                            <div className="w-56 shrink-0">
                              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("gpus.search")} className="w-full" />
                            </div>
                            <FilterSelect
                              title={t("gpus.columns.node")}
                              searchable
                              options={modelNodeNames.map((n) => ({ value: n, label: n }))}
                              value={nodeParam}
                              onValueChange={(v) => setParam({ node: v })}
                            />
                            <FilterSelect
                              title={t("gpus.columns.deviceState")}
                              options={[
                                { value: "room", label: t("nodes.focus.room") },
                                { value: "full", label: t("nodes.focus.full") },
                                { value: "unavailable", label: t("nodes.focus.unavailable") },
                              ]}
                              value={availability === "all" ? "" : availability}
                              onValueChange={(v) => setAvailability((v || "all") as Availability)}
                            />
                            {nodeParam && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => setParam({ node: "" })}
                                className="h-8 gap-1.5 border-dashed px-2.5 text-xs font-normal"
                              >
                                <span className="text-muted-foreground">{t("gpus.columns.node")}</span>
                                <span className="font-medium text-foreground">{nodeParam}</span>
                                <X className="size-3.5 text-muted-foreground" />
                              </Button>
                            )}
                          </>
                        }
                        expandable={{ render: (r) => <AcceleratorDetail r={r} /> }}
                        emptyTitle={t("gpus.empty")}
                      />
                    </TabsContent>

                    <TabsContent value="workloads">
                      <ResourceTable<WorkloadRow>
                        toolbarLayout="inline"
                        data={workloads}
                        loading={nodes.isFetching}
                        error={nodes.error}
                        onRetry={() => void nodes.refetch()}
                        rowKey="id"
                        columns={workloadColumns}
                        showRefresh
                        onRefresh={() => void nodes.refetch()}
                        filters={
                          <div className="w-56 shrink-0">
                            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("gpus.search")} className="w-full" />
                          </div>
                        }
                        emptyTitle={t("nodes.detail.noPods")}
                      />
                    </TabsContent>
                  </Tabs>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function PillMetric({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <div className="flex flex-wrap items-center justify-end gap-1.5">{children}</div>
    </div>
  );
}

function StatPill({ label, value }: { label: string; value: number | string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
      <span>{label}</span>
      <span className="font-medium tabular-nums text-foreground">{value}</span>
    </span>
  );
}

function AcceleratorDetail({ r }: { r: AcceleratorRow }) {
  const t = useT();
  return (
    <Tabs defaultValue="pods" className="gap-3 p-4">
      <TabsList>
        <TabsTrigger value="pods">
          {t("nodes.detail.pods")} {r.pods.length ? <span className="text-xs text-muted-foreground">{r.pods.length}</span> : null}
        </TabsTrigger>
        <TabsTrigger value="specs">{t("gpus.detail.specs")}</TabsTrigger>
      </TabsList>

      <TabsContent value="pods">
        {r.pods.length ? (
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
                {r.pods.map((pod) => (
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

      <TabsContent value="specs" className="space-y-3">
        <PropertyList
          columns={2}
          items={[
            { label: t("gpus.columns.model"), value: r.product },
            { label: t("gpus.columns.vendor"), value: r.vendor },
            { label: t("gpus.columns.resource"), value: r.resource || "-" },
            { label: t("gpus.columns.vram"), value: formatMemoryMiB(r.memoryMiB) ?? "-" },
            { label: t("gpus.detail.family"), value: r.family || "-" },
            { label: t("gpus.columns.driver"), value: [r.driver, r.runtime].filter(Boolean).join(" · ") || "-" },
            { label: t("gpus.columns.node"), value: r.nodeName },
            { label: t("nodes.detail.kubelet"), value: r.kubelet || "-" },
          ]}
        />
        {!!r.taints?.length && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">{t("nodes.detail.taints")}:</span>
            {r.taints.map((x) => (
              <Badge key={x} variant={BADGE[taintTone(x)]} className="font-mono font-normal">
                {x}
              </Badge>
            ))}
          </div>
        )}
      </TabsContent>
    </Tabs>
  );
}
