import { useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  FilterSelect,
  Input,
  PageBanner,
  ResourceNameCell,
  ResourceTable,
  useListState,
  ValueText,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  type ResourceColumn,
  type ResourceRowAction,
} from "@modelsphere/ui";
import { formatDateTime, useModulePath } from "@/shell";
import { api, type Deployment } from "@swiss/lib/api";
import { isUninstalling } from "@swiss/lib/phase";
import { pollOptions, usePollingPaused } from "@swiss/lib/polling";
import { useT } from "@/modules/inferences/i18n";
import { allDeploymentsQuery } from "./dashboard-api";
import { detailPath, modelLine, rowState } from "@/modules/inferences/lib";
import { useResourceActions } from "@/extensions/queries";
import { ResourceExtensionSurface } from "@/extensions/surface";
import { serviceRelationship } from "./service-relationship";
import { ServiceRelationshipBadge } from "@/modules/inferences/components/ServiceOwnership";
import { StatusDot } from "@/modules/inferences/components/StatusDot";
import { DeploySheet, type DeployTarget } from "@/modules/inferences/components/DeploySheet";
import { InferenceCreateDialog } from "@/modules/inferences/components/InferenceCreateDialog";
import { UninstallDialog, type UninstallTarget } from "@/modules/inferences/components/UninstallDialog";

// swissd caps a page at 100.
const LIST_STATES = ["applied", "applying", "uninstalling", "failed", "unknown", "other"];
const PAGE_SIZES = [10, 25, 50, 100];

type Row = Deployment & { key: string };

export function InferenceList() {
  const t = useT();
  const p = useModulePath();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const location = useLocation();
  const [view, setView] = useListState("inferences.instances", location.state?.listEntry ?? location.key, {
    page: 1, pageSize: 25, columns: {} as Record<string, boolean>,
  });
  const { page, pageSize } = view;
  const setPage = (page: number) => setView((current) => ({ ...current, page }));
  const [uninstalling, setUninstalling] = useState<UninstallTarget | null>(null);
  const [upgrading, setUpgrading] = useState<DeployTarget | null>(null);
  const [manuallyCreating, setCreating] = useState(false);
  const [classicDeploy, setClassicDeploy] = useState<DeployTarget | null>(null);
  const paused = usePollingPaused();

  const [params, setParams] = useSearchParams();
  const cluster = useQuery({ queryKey: ["cluster"], queryFn: api.cluster });
  const readOnly = cluster.data ? !cluster.data.allowDeploy : false;
  const handoff = params.get("deploy") === "1";
  const creating = !readOnly && (manuallyCreating || handoff);
  const modelKey = params.get("modelKey");
  const search = params.get("q") ?? "";
  const needle = search.trim().toLowerCase();
  const namespace = params.get("namespace") ?? "";
  const states = params.getAll("state").filter((state) => LIST_STATES.includes(state));
  const filtered = Boolean(needle || namespace || states.length);
  const [loadNamespaces, setLoadNamespaces] = useState(false);

  function setFilters(patch: { q?: string; namespace?: string; state?: string[] }) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      next.delete(key);
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item) next.append(key, item);
      }
    }
    setPage(1);
    setParams(next, { replace: true, state: { ...location.state, listEntry: location.state?.listEntry ?? location.key } });
  }

  const paged = useQuery({
    queryKey: ["deployments", "inferences", page, pageSize],
    queryFn: () => api.deployments(page, pageSize),
    enabled: !filtered,
    ...pollOptions(!upgrading && !creating && !classicDeploy && !paused, 15_000),
    placeholderData: (prev) => prev,
  });
  const completePage = paged.data && !paged.isPlaceholderData && paged.data.deployments.length === paged.data.summary.total ? paged.data : undefined;
  const inventory = useQuery({
    ...allDeploymentsQuery,
    enabled: filtered || (loadNamespaces && !completePage),
    placeholderData: completePage,
    ...pollOptions(!upgrading && !creating && !classicDeploy && !paused, filtered ? 15_000 : false),
  });
  const list = filtered ? inventory : paged;
  const rows: Row[] = (list.data?.deployments ?? [])
    .filter((d) => (!namespace || d.namespace === namespace)
      && (!states.length || states.includes(rowState(d).key))
      && (!needle || [d.release, d.model, d.route && `/${d.route}/`].some((v) => v?.toLowerCase().includes(needle))))
    .map((d) => ({ ...d, key: `${d.namespace}/${d.release}` }));

  const evaluateAction = useResourceActions("inference-service", rows.map((resource) => ({ resourceKey: resource.key, resource })));

  const namespaceData = filtered ? inventory.data : completePage ?? inventory.data;
  const namespaces = new Set(namespaceData?.deployments.map((d) => d.namespace));
  const namespaceError = loadNamespaces && !namespaceData ? inventory.error : null;
  if (namespace) namespaces.add(namespace);
  const stateOptions = LIST_STATES.map((value) => ({
    value,
    label: value === "other" ? t("list.otherStates") : t(`state.${value}`),
  }));
  const activeFilters = [
    { key: "q", label: t("list.search"), display: search.trim() },
    { key: "namespace", label: t("list.columns.namespace"), display: namespace },
    { key: "state", label: t("list.columns.state"), display: stateOptions.filter((o) => states.includes(o.value)).map((o) => o.label).join(", ") },
  ].filter((f) => f.display);

  const open = (d: Deployment) => navigate(p(detailPath(d.release, d.namespace)), { state: { fromList: true } });

  const columns: ResourceColumn<Row>[] = [
    {
      key: "release",
      title: t("list.columns.name"),
      width: 196,
      fixed: "left",
      hideable: false,
      render: (d) => (
        <div className="min-w-0">
          <ResourceNameCell name={
            <Link state={{ fromList: true }} to={p(detailPath(d.release, d.namespace))} title={d.release} className="block truncate rounded text-primary hover:bg-foreground/[0.06]">
              {d.release}
            </Link>
          } />
          {d.editedInPlace && <div className="truncate text-xs text-muted-foreground">{t("list.editedInPlace")}</div>}
          <ResourceExtensionSurface
            resourceType="inference-service"
            resourceKey={`${d.namespace}/${d.release}`}
            resource={d}
            placement="collection.row"
            fallback={<ServiceRelationshipBadge service={d} compact />}
          />
        </div>
      ),
    },
    { key: "state", title: t("list.columns.state"), width: 88, render: (d) => <StatusDot state={rowState(d)} /> },
    {
      key: "model",
      title: t("list.columns.model"),
      render: (d) => d.model ? (
        <div title={modelLine(d)}>
          <div className="truncate">{d.model}</div>
          <div className="truncate text-xs text-muted-foreground">{[d.version && `v${d.version}`, d.variant].filter(Boolean).join(" · ")}</div>
        </div>
      ) : t("list.untracked"),
    },
    { key: "namespace", title: t("list.columns.namespace"), width: 136 },
    {
      key: "route",
      title: t("list.columns.route"),
      render: (d) => (d.route ? <ValueText value={`/${d.route}/`} mono truncate valueClassName="text-xs" /> : <span className="text-muted-foreground">-</span>),
    },
    { key: "chart", title: t("list.columns.chart"), width: 120, render: (d) => <span className="text-sm">{d.chart || "-"}</span> },
    { key: "revision", title: t("list.columns.revision"), width: 56, render: (d) => <span className="tabular-nums">{d.revision ?? "-"}</span> },
    {
      key: "updated",
      title: t("list.columns.updated"),
      width: 164,
      render: (d) => <span className="tabular-nums">{d.updated ? formatDateTime(d.updated) : "-"}</span>,
    },
    {
      key: "drift",
      title: t("list.columns.catalog"),
      width: 92,
      render: (d) =>
        d.drift ? (
          <Tooltip>
            <TooltipTrigger render={<span />}>
              <Badge variant="warning">{t("list.behind")}</Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-sm">{d.drift}</TooltipContent>
          </Tooltip>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
  ];

  const writeBlocked = (d: Deployment, untracked = false, adaptive = false): boolean | string => {
    const action = adaptive ? "upgrade" : "uninstall";
    const extensionBlocked = evaluateAction(`${d.namespace}/${d.release}`, d, action);
    if (extensionBlocked) return extensionBlocked;
    const rel = serviceRelationship(d);
    if (rel.owned) return t("disabled.serviceManaged");
    if (action === "uninstall" && rel.uninstallLocked) return t("disabled.serviceAssigned");
    if (rel.assignmentLocked && !(adaptive && rel.adaptiveOnly)) return t("disabled.serviceAssigned");
    return readOnly ? t("disabled.readOnly") : isUninstalling(d) ? t("disabled.uninstalling") : untracked && d.external ? t("disabled.external") : untracked && !d.model ? t("disabled.untracked") : false;
  };

  const rowActions: ResourceRowAction<Row>[] = [
    { key: "detail", label: t("actions.detail"), onClick: open },
    { key: "upgrade", label: t("actions.upgrade"), onClick: (d) => setUpgrading({ kind: "upgrade", namespace: d.namespace, release: d.release }), disabled: (d) => writeBlocked(d, true, true) },
    { key: "versions", label: t("actions.versions"), onClick: (d) => navigate(p(detailPath(d.release, d.namespace, "versions")), { state: { fromList: true } }) },
    {
      key: "uninstall",
      label: t("actions.uninstall"),
      danger: true,
      onClick: (d) => setUninstalling({ namespace: d.namespace, release: d.release }),
      disabled: (d) => writeBlocked(d),
    },
  ];

  const deploy = (
    <Button disabled={readOnly} onClick={() => setCreating(true)}>
      {t("list.createWizard")}
    </Button>
  );

  return (
    <div className="flex h-full flex-col bg-surface-page">
      <PageBanner title={t("list.title")} description={t("list.description")} />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
        <ResourceTable<Row>
          height="fill"
          toolbarLayout="inline"
          unpinBelow={640}
          mode={filtered ? "static" : "remote"}
          filters={
            <>
              <Input type="search" placeholder={t("list.search")} value={search} onChange={(e) => setFilters({ q: e.target.value })} />
              <span className="inline-flex" onFocusCapture={() => setLoadNamespaces(true)} onPointerDownCapture={() => setLoadNamespaces(true)}>
                <FilterSelect
                  title={t("list.columns.namespace")}
                  searchable
                  openWhileLoading
                  options={[...namespaces].sort().map((value) => ({ value, label: value }))}
                  value={namespace}
                  onValueChange={(value) => setFilters({ namespace: value })}
                  loading={loadNamespaces && !namespaces.size && inventory.isFetching}
                />
              </span>
              <FilterSelect title={t("list.columns.state")} multiple values={states} options={stateOptions} onValuesChange={(value) => setFilters({ state: value })} />
            </>
          }
          activeFilters={activeFilters}
          onClearFilters={() => setFilters({ q: "", namespace: "", state: [] })}
          data={rows}
          loading={list.isFetching}
          error={list.error ?? namespaceError}
          onRetry={() => void (namespaceError ? inventory : list).refetch()}
          rowKey="key"
          onRowClick={open}
          columns={columns}
          columnVisibility={view.columns}
          onColumnVisibilityChange={(columns) => setView((current) => ({ ...current, columns }))}
          page={filtered ? Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize))) : page}
          pageSize={pageSize}
          total={list.data?.summary.total ?? 0}
          pageSizeOptions={PAGE_SIZES}
          onPageChange={setPage}
          onPageSizeChange={(n) => {
            setView((current) => ({ ...current, pageSize: n, page: 1 }));
          }}
          showRefresh
          onRefresh={() => qc.invalidateQueries({ queryKey: ["deployments"] })}
          rowActions={rowActions}
          toolbarLeft={deploy}
          emptyTitle={t("list.empty")}
          emptyAction={deploy}
        />
      </div>
      <UninstallDialog target={uninstalling} onClose={() => setUninstalling(null)} />
      <DeploySheet
        target={upgrading ?? classicDeploy}
        onClose={() => {
          setUpgrading(null);
          setClassicDeploy(null);
        }}
      />
      <InferenceCreateDialog
        open={creating}
        initialCatalog={handoff ? params.get("catalog") ?? undefined : undefined}
        initialModel={handoff ? params.get("model") ?? undefined : undefined}
        initialVariant={handoff ? params.get("variant") ?? undefined : undefined}
        initialLocalPath={handoff ? params.get("localPath") ?? undefined : undefined}
        initialPinnedNode={handoff ? params.get("node") ?? undefined : undefined}
        initialModelLabel={handoff && modelKey ? `${params.get("labelPrefix") || "model.modelsphere.dev"}/${modelKey}` : undefined}
        onClose={() => {
          setCreating(false);
          const next = new URLSearchParams(params);
          for (const key of ["deploy", "node", "localPath", "modelKey", "labelPrefix", "catalog", "model", "variant"]) next.delete(key);
          setParams(next, { replace: true, state: { ...location.state, listEntry: location.state?.listEntry ?? location.key } });
        }}
        onSwitchClassic={(target) => setClassicDeploy(target)}
      />
    </div>
  );
}
