import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  DetailHeader,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyHeader,
  EmptyTitle,
  PanelTabs,
  PropertyList,
  SectionCard,
  DetailLoadState,
  LoadingOverlay,
  Tabs,
  TabsContent,
  cn,
} from "@modelsphere/ui";
import { MoreHorizontal, TriangleAlert } from "lucide-react";
import type { CatalogModelResource, CatalogVariantResource } from "../../../packages/plugin-sdk/src/types";
import { useResourcePresentations } from "@/extensions/surface";
import { useModulePath } from "@/shell";
import { api, ApiError, type GPUSpec, type ModelVariant, type Node } from "@swiss/lib/api";
import { comparison, httpLink, reportLink, sharedVersion, variantKind, type Kind } from "@swiss/lib/catalog";
import { gpuModels, vendorLabel } from "@swiss/lib/gpu";
import { useCatalogChoice } from "@swiss/components/CatalogChoice";
import { TuningBadge } from "./components/TuningBadge";
import { useT } from "@/modules/inferences/i18n";
import { catalogPath, fitness } from "@/modules/inferences/catalog-lib";
import { DeploySheet, type DeployTarget } from "@/modules/inferences/components/DeploySheet";
import { InferenceCreateDialog } from "@/modules/inferences/components/InferenceCreateDialog";
import { metadataFile } from "@/modules/inferences/catalog-write-api";
import { FileSheet, type FileTarget } from "@/modules/inferences/components/FileSheet";
import { useCatalogWrite } from "@/modules/inferences/components/useCatalogWrite";
import { VariantEditSheet, type VariantEdit } from "@/modules/inferences/components/VariantEditSheet";
import { VariantDeleteDialog, type VariantDeleteTarget } from "@/modules/inferences/components/VariantDeleteDialog";

export function ModelPage() {
  const t = useT();
  const p = useModulePath();
  const navigate = useNavigate();
  const location = useLocation();
  const { name = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const choice = useCatalogChoice();
  const qc = useQueryClient();
  // The default variant resolved, for what only its file says: the served name.
  const model = useQuery({
    queryKey: ["model", choice.selected, name, "", ""],
    queryFn: () => api.model(name, { catalog: choice.selected }),
    enabled: !!choice.selected,
  });
  const modelResource: CatalogModelResource | undefined = model.data && !model.error && !choice.isPending ? {
    catalog: choice.selected,
    model: model.data.model,
    schema: model.data.schema,
    localPath: model.data.localPath,
    servedName: model.data.variant.servedName,
  } : undefined;
  const modelContext = modelResource ? {
    resourceType: "catalog-model",
    resourceKey: JSON.stringify([modelResource.catalog, modelResource.model.name]),
    resource: modelResource,
  } : null;
  const modelActions = useResourcePresentations(modelContext, "resource.header.actions", true);
  const extensionTabs = useResourcePresentations(modelContext, "resource.tabs")
    .flatMap(({ key, content, tab }) => tab ? [{
      value: `plugin:${key}`,
      label: tab.title,
      order: tab.order ?? 999,
      content,
    }] : [])
    .sort((a, b) => a.order - b.order || a.value.localeCompare(b.value));
  const requestedTab = params.get("tab");
  const requestedVariant = params.get("variant");
  const variantRef = useRef<HTMLDivElement>(null);
  const tab = requestedTab === "info" ? "info" : extensionTabs.find(({ value }) => value === requestedTab)?.value ?? "variants";
  const index = useQuery({ queryKey: ["catalog", choice.selected], queryFn: () => api.catalog(choice.selected), enabled: !!choice.selected });
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, retry: false });
  const gpus = useQuery({ queryKey: ["profile"], queryFn: api.profile, retry: false }).data?.profile?.nodes?.gpus;
  useEffect(() => {
    const card = variantRef.current;
    if (tab !== "variants" || !card || choice.isPending) return;
    const frame = requestAnimationFrame(() => {
      card.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      card.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, requestedVariant, choice.isPending, choice.selected, name, model.data, nodes.data, gpus]);
  const cluster = useQuery({ queryKey: ["cluster"], queryFn: api.cluster });
  const [deploying, setDeploying] = useState<{ model: string; catalog: string; variant?: string } | null>(null);
  const [classicDeploy, setClassicDeploy] = useState<DeployTarget | null>(null);
  const onDeploy = cluster.data?.allowDeploy ? (x: { model: string; catalog: string; variant?: string }) => setDeploying(x) : undefined;
  const w = useCatalogWrite(choice.selected);
  const writable = w.editable;
  const [editing, setEditing] = useState<VariantEdit | null>(null);
  const [editingFile, setEditingFile] = useState<FileTarget | null>(null);
  const [deleting, setDeleting] = useState<VariantDeleteTarget | null>(null);
  // swissd drops its cached index on a write, so a refetch shows the commit.
  const written = () => {
    void qc.invalidateQueries({ queryKey: ["model", choice.selected, name] });
    void qc.invalidateQueries({ queryKey: ["catalog", choice.selected] });
  };

  const setParam = (k: string, v?: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(k, v);
      else next.delete(k);
      return next;
    }, { replace: true, state: location.state });

  const back = () => location.state?.fromList ? navigate(-1) : navigate(p(catalogPath(choice.selected)));
  const page = (body: React.ReactNode) => (
    <div className="relative h-full overflow-auto bg-surface-page">
      <LoadingOverlay loading={model.isRefetching} className="top-0" />
      <div className="flex flex-col gap-4 p-4">{body}</div>
    </div>
  );

  if (!modelResource || !model.data || !choice.selected) {
    const error = choice.error || model.error;
    const pending = !error && (choice.isPending || (!!choice.selected && model.isPending));
    const forbidden = error instanceof ApiError && error.status === 403;
    return <DetailLoadState title={name} backLabel={t("model.back")} onBack={back}
      tabs={[{ value: "variants", label: t("model.tabs.variants") }, { value: "info", label: t("model.tabs.info") }]}
      tab={tab} onTabChange={(value) => setParam("tab", value)}
      situation={pending ? undefined : forbidden ? "forbidden" : choice.selected || error ? "error" : "unavailable"}
      message={forbidden ? undefined : t("loadState.model")}
      onRetry={error && !forbidden ? () => void (choice.error ? cluster.refetch() : model.refetch()) : undefined} />;
  }

  const { model: m, variant: resolved, schema } = model.data;
  const deprecated = m.deprecated;
  const comparisons = new Map<string, ReturnType<typeof comparison>>();
  if (m.tuning?.length) {
    for (const id of new Set(m.tuning.map((pair) => pair.optimized.id))) {
      comparisons.set(id, comparison(m.variants, m.tuning.filter((pair) => pair.optimized.id === id)));
    }
  } else {
    const legacy = comparison(m.variants);
    if (legacy) comparisons.set(legacy.optimized, legacy);
  }
  const site = index.data?.site;
  const variants = [...m.variants].sort((a, b) => Number(!!b.default) - Number(!!a.default));
  // On v1 every variant is at its entry's version; on v2 each is at its own.
  const shared = sharedVersion(variants);
  const digest = shared ? variants[0].digest : undefined;

  return page(
    <Tabs value={tab} onValueChange={(v) => setParam("tab", v === "variants" ? undefined : v)} className="flex-col gap-4">
      <DetailHeader
        onBack={back}
        backLabel={t("model.back")}
        title={m.displayName || m.name}
        subtitle={m.description}
        notice={deprecated ? { tone: "warning", title: t("model.deprecated", { reason: typeof deprecated === "string" ? deprecated : "" }) } : undefined}
        actions={[
          ...(writable
            ? [
                {
                  key: "edit-model",
                  label: t("catalogWrite.editModel"),
                  onClick: () =>
                    setEditingFile({
                      catalog: choice.selected,
                      file: metadataFile(name),
                      label: `models/${name}/metadata.yaml`,
                      title: t("catalogWrite.editModelTitle", { model: m.displayName || name }),
                      description: t("catalogWrite.editModelDescription", { model: name }),
                    }),
                },
                {
                  key: "add-variant",
                  label: t("variantWrite.add"),
                  onClick: () => setEditing({ kind: "add", catalog: choice.selected, model: name, from: resolved.id, ids: m.variants.map((v) => v.id) }),
                },
              ]
            : []),
          ...(onDeploy ? [{ key: "deploy", label: t("model.deploy"), onClick: () => onDeploy({ model: name, catalog: choice.selected }) }] : []),
        ]}
        additionalActions={modelActions.length ? modelActions.map(({ content }) => content) : undefined}
        meta={[
          { label: t("model.fields.family"), value: m.family || "-" },
          { label: t("model.fields.source"), value: <span title={m.source.hf}>{m.source.hf}</span> },
          { label: t("model.fields.version"), value: shared ?? t("model.perVariant") },
          {
            label: t("model.fields.schema"),
            value:
              schema === "v1" ? (
                <Badge variant="warning" title={t("catalog.legacyHint")}>
                  {t("catalog.legacy")}
                </Badge>
              ) : (
                schema
              ),
          },
        ]}
        metaColumns={4}
      />
      {w.missingToken && (
        <Alert variant="warning">
          <TriangleAlert />
          <AlertDescription>
            {t("variantWrite.noToken")}{" "}
            <Link to={p("site-profile")} className="underline">
              {t("variantWrite.setToken")}
            </Link>
          </AlertDescription>
        </Alert>
      )}
      <PanelTabs
        items={[
          { value: "variants", label: t("model.tabs.variants"), count: variants.length },
          { value: "info", label: t("model.tabs.info") },
          ...extensionTabs,
        ]}
      />

      <TabsContent value="variants" className="p-0">
        {variants.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{t("model.noVariants")}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {variants.map((v) => (
              <div key={v.id} ref={v.id === requestedVariant ? variantRef : undefined} data-variant-id={v.id}
                tabIndex={-1} className="h-full scroll-m-4 outline-none">
                <VariantCard
                  v={v}
                  highlighted={v.id === requestedVariant}
                  modelResource={modelResource}
                  kind={variantKind(v, m.tuning)}
                  version={shared ? undefined : v.version}
                  uplift={comparisons.get(v.id) ?? null}
                  report={reportLink(site, name, comparisons.get(v.id)?.report)}
                  nodes={nodes.data?.nodes}
                  gpus={gpus}
                  onDeploy={onDeploy ? () => onDeploy({ model: name, catalog: choice.selected, variant: v.id }) : undefined}
                  onEdit={writable ? () => setEditing({ kind: "edit", catalog: choice.selected, model: name, id: v.id }) : undefined}
                  onDelete={writable ? () => setDeleting({ catalog: choice.selected, model: name, id: v.id }) : undefined}
                />
              </div>
            ))}
          </div>
        )}
      </TabsContent>

      <TabsContent value="info" className="p-0">
        <SectionCard title={t("model.tabs.info")}>
          <PropertyList
            columns={1}
            labelClassName="w-28 shrink-0"
            items={[
              { label: t("model.fields.source"), value: [m.source.hf, m.source.revision].filter(Boolean).join(" @ ") },
              { label: t("model.fields.servedName"), value: resolved.servedName },
              { label: t("model.fields.version"), value: shared },
              { label: t("model.fields.digest"), value: digest && <code className="font-mono text-xs break-all">{digest}</code> },
              { label: t("model.fields.tags"), value: m.tags?.length ? m.tags.join(", ") : undefined },
              { label: t("model.fields.sizeLabel"), value: m.source.sizeGiB ? t("model.fields.size", { n: m.source.sizeGiB }) : undefined },
            ].filter((i) => i.value)}
          />
        </SectionCard>
      </TabsContent>
      {extensionTabs.map(({ value, content }) => (
        <TabsContent key={value} value={value} className="p-0">
          {content}
        </TabsContent>
      ))}
      <InferenceCreateDialog
        open={Boolean(deploying)}
        initialCatalog={deploying?.catalog}
        initialModel={deploying?.model}
        initialVariant={deploying?.variant}
        onClose={() => setDeploying(null)}
        onSwitchClassic={(target) => setClassicDeploy(target)}
      />
      <DeploySheet target={classicDeploy} onClose={() => setClassicDeploy(null)} />
      <VariantEditSheet target={editing} onClose={() => setEditing(null)} onSaved={written} />
      <VariantDeleteDialog target={deleting} onClose={() => setDeleting(null)} onDeleted={written} />
      <FileSheet target={editingFile} onClose={() => setEditingFile(null)} onSaved={written} />
    </Tabs>,
  );
}

function VariantCard({
  v,
  highlighted,
  modelResource,
  kind,
  version,
  uplift,
  report,
  nodes,
  gpus,
  onDeploy,
  onEdit,
  onDelete,
}: {
  v: ModelVariant;
  highlighted: boolean;
  modelResource: CatalogModelResource;
  kind: Kind;
  // The variant's own version, when the model's variants are not all at one.
  version?: string;
  uplift: ReturnType<typeof comparison>;
  report?: string;
  nodes?: Node[];
  gpus?: GPUSpec[];
  onDeploy?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const t = useT();
  const r = v.requires;
  const fit = fitness(v, nodes, gpus);
  const docs = httpLink(v.link);
  const extensionActions = useResourcePresentations<CatalogVariantResource>({
    resourceType: "catalog-variant",
    resourceKey: JSON.stringify([modelResource.catalog, modelResource.model.name, v.id, v.version, v.digest]),
    resource: { ...modelResource, variant: v },
  }, "collection.card.actions", true);
  const hasExtensionActions = extensionActions.length > 0;
  return (
    <SectionCard
      className={cn("h-full", hasExtensionActions && "flex flex-col", highlighted && "ring-2 ring-primary ring-offset-2 ring-offset-surface-page")}
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="font-mono">{v.id}</span>
          {version && <span className="text-xs text-muted-foreground">v{version}</span>}
          {v.default && <Badge variant="secondary">{t("model.default")}</Badge>}
          {v.deprecated && (
            <Badge variant="warning" title={typeof v.deprecated === "string" ? v.deprecated : undefined}>
              {t("catalog.deprecated")}
            </Badge>
          )}
          {(kind.optimized || uplift) && <TuningBadge result={uplift} />}
          {kind.baseline && <Badge variant="outline">{t("model.baseline")}</Badge>}
          <Badge variant="outline">{v.engine}</Badge>
        </span>
      }
      actions={
        (onDeploy || onEdit) && (
          <span className="flex items-center gap-1">
            {onDeploy && (
              <Button size="sm" onClick={onDeploy}>
                {t("model.deploy")}
              </Button>
            )}
            {onEdit && onDelete && (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="size-7" aria-label={t("common:table.actions")} />}>
                  <MoreHorizontal className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={onEdit}>{t("common:actions.edit")}</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onClick={onDelete}>
                    {t("common:actions.delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </span>
        )
      }
      footer={hasExtensionActions && extensionActions.map(({ content }) => content)}
      footerClassName="mt-auto flex flex-wrap items-center justify-end gap-2 empty:hidden"
    >
      <div className="space-y-3 text-sm">
        {v.description && <p className="text-muted-foreground">{v.description}</p>}
        <PropertyList
          columns={2}
          items={[
            { label: "GPU", value: r.nodes && r.nodes > 1 ? t("model.gpusNodes", { n: r.gpus, nodes: r.nodes }) : t("model.gpus", { n: r.gpus }) },
            { label: t("model.runsOn"), value: r.gpuProduct?.length ? gpuModels(r).join(" / ") : t("model.anyGpu", { vendor: vendorLabel(r.vendor) }) },
            { label: t("model.topology"), value: r.topology || "-" },
            { label: t("model.chart"), value: `${v.chart.name}-${v.chart.version}` },
            ...(r.rdma ? [{ label: t("model.rdma"), value: "✓" }] : []),
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn("text-xs", fit ? (fit.ok ? "text-success" : "text-warning") : "text-muted-foreground")}>
            {fit ? t(fit.ok ? "model.fitOk" : "model.fitBad", { n: fit.matching, needed: fit.needed }) : t("model.fitUnknown")}
          </span>
          <span className="ms-auto flex gap-3 text-xs">
            {report && (
              <a href={report} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                {t("model.report")}
              </a>
            )}
            {docs && (
              <a href={docs} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                {t("model.docs")}
              </a>
            )}
          </span>
        </div>
      </div>
    </SectionCard>
  );
}
