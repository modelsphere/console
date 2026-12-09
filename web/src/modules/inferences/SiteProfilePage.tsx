import { useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  CodeBlock,
  EmptyState,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  LoadingBlock,
  LoadingOverlay,
  PageBanner,
  PropertyList,
  Sheet,
  SheetBody,
  SheetCancelButton,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@modelsphere/ui";
import {
  Cpu,
  FileCode2,
  Gauge,
  Globe,
  LayoutGrid,
  Network,
  Package,
  Search,
  SlidersHorizontal,
  ToggleLeft,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { useModulePath } from "@/shell";
import { api, type SiteProfile } from "@swiss/lib/api";
import { toYaml } from "@swiss/lib/yaml";
import { FEATURES, featureOn, withFeature, type FeatureKey } from "@swiss/lib/profile";
import { GpuTable } from "@/modules/inferences/components/GpuResources";
import { useT } from "@/modules/inferences/i18n";
import { ProfileEditorBody, SaveButton, useProfileEditor, type Mode } from "@/modules/inferences/components/ProfileEditor";
import type { ProfileSectionKey } from "@/modules/inferences/components/ProfileForm";
import { catalogTokenKey, listSecrets } from "@/modules/inferences/catalog-write-api";
import { markedWritable } from "@/modules/inferences/catalog-write-lib";
import { answerText, siteInputList } from "@swiss/lib/inputs";
import "./site-profile.css";

type CategoryId = "placement" | "catalog" | "deploy" | "defaults" | "routing" | "scaling" | "other";

type EditTarget =
  | { kind: "section"; section: ProfileSectionKey; title: string; description?: string }
  | { kind: "full"; mode: Mode };

interface SettingRow {
  key: string;
  category: CategoryId;
  title: string;
  description?: string;
  searchText: string;
  layout?: "inline" | "stack";
  summary?: ReactNode;
  edit?: EditTarget;
  feature?: FeatureKey;
}

interface CategoryMeta {
  id: CategoryId;
  icon: LucideIcon;
  label: string;
}

export function SiteProfilePage() {
  const t = useT();
  const p = useModulePath();
  const profile = useQuery({ queryKey: ["profile"], queryFn: api.profile });
  // A stored profile that does not parse has nothing for the form to bind to:
  // the form starts from the default, and the YAML tab holds the stored text,
  // which is what has to be fixed.
  const template = useQuery({ queryKey: ["profile-template"], queryFn: api.profileTemplate, enabled: !!profile.data && !profile.data.profile });
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);

  if (profile.data && !profile.data.profile && !profile.data.error) return <Navigate to={p("setup")} replace />;
  const d = profile.data;
  const start = d?.profile ?? template.data?.profile;

  return (
    <div className="flex h-full flex-col bg-surface-page">
      <PageBanner
        title={t("profile.title")}
        description={t("profile.description")}
        icon={<SlidersHorizontal className="size-5 text-muted-foreground" />}
        actions={
          start && (
            <Button variant="outline" onClick={() => setEditTarget({ kind: "full", mode: "yaml" })}>
              <FileCode2 className="size-4" />
              {t("profile.editYaml")}
            </Button>
          )
        }
      />
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden p-4">
        {profile.isPending ? (
          <div className="flex flex-1 items-center justify-center">
            <LoadingBlock />
          </div>
        ) : profile.error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertDescription>{profile.error.message}</AlertDescription>
          </Alert>
        ) : (
          <>
            {d?.error && (
              <Alert variant="destructive" className="mb-4 shrink-0">
                <TriangleAlert />
                <AlertDescription>
                  <p>{t("profile.parseError", { error: d.error })}</p>
                  <p>{t("profile.repairHint")}</p>
                </AlertDescription>
              </Alert>
            )}
            {d?.profile && (
              <ProfileSettingsView
                profile={d.profile}
                source={d.source}
                onEdit={(target) => setEditTarget(target)}
              />
            )}
          </>
        )}
        <LoadingOverlay loading={profile.isRefetching} className="top-0" />
      </div>
      {editTarget && d && start && (
        <EditSheet
          key={editTarget.kind === "section" ? `section:${editTarget.section}` : `full:${editTarget.mode}`}
          profile={start}
          yaml={d.yaml ?? ""}
          target={editTarget}
          onClose={() => setEditTarget(null)}
        />
      )}
    </div>
  );
}

function ProfileSettingsView({
  profile: p,
  source,
  onEdit,
}: {
  profile: SiteProfile;
  source?: string;
  onEdit: (target: EditTarget) => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const f = (k: string) => t(`profile.fields.${k}`);
  const [category, setCategory] = useState<"" | CategoryId>("");
  const [query, setQuery] = useState("");
  const [savingFeatures, setSavingFeatures] = useState<Record<string, number>>({});
  const contentRef = useRef<HTMLDivElement>(null);
  const latestProfileRef = useRef(p);
  const pendingCountRef = useRef(0);
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (pendingCountRef.current === 0) {
      latestProfileRef.current = p;
    }
  }, [p]);

  const toggleFeature = useMutation({
    mutationFn: ({ key, on }: { key: FeatureKey; on: boolean }) => {
      pendingCountRef.current += 1;
      setSavingFeatures((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
      const run = saveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          const base = latestProfileRef.current;
          const nextProfile: SiteProfile = { ...base, defaults: withFeature(base.defaults, key, on) };
          const saved = await api.saveProfile({ profile: nextProfile });
          latestProfileRef.current = saved.profile ?? nextProfile;
          qc.setQueryData(["profile"], saved);
          return saved;
        });
      saveQueueRef.current = run;
      return run.finally(() => {
        pendingCountRef.current -= 1;
        setSavingFeatures((prev) => {
          const remaining = (prev[key] ?? 1) - 1;
          if (remaining > 0) return { ...prev, [key]: remaining };
          const next = { ...prev };
          delete next[key];
          return next;
        });
        if (pendingCountRef.current === 0) {
          for (const qk of [["profile"], ["cluster"], ["catalog"]]) qc.invalidateQueries({ queryKey: qk });
        }
      });
    },
  });

  const term = query.trim().toLocaleLowerCase();
  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [category, term]);

  const inputs = siteInputList(p.inputs);
  const v = (x: unknown) =>
    x === undefined || x === null || x === "" ? <span className="text-muted-foreground">{t("profile.unset")}</span> : String(x);
  const onOff = (on: boolean) => t(on ? "profile.on" : "profile.off");
  const unsetIs = (d: string) => <span className="text-muted-foreground">{t("profile.unsetIs", { value: d })}</span>;
  const mono = (x?: string) => (x ? <code className="font-mono text-xs break-all">{x}</code> : v(x));
  const aliases = (a?: Record<string, string[]>) =>
    a && Object.keys(a).length ? (
      <span className="flex flex-col gap-1">
        {Object.entries(a).map(([product, sels]) => (
          <span key={product} className="flex flex-wrap items-center gap-1">
            <span className="font-medium">{product}</span>
            {sels.map((sel) => (
              <Badge key={sel} variant="secondary" className="font-mono font-normal">
                {sel}
              </Badge>
            ))}
          </span>
        ))}
      </span>
    ) : (
      v(undefined)
    );
  const kv = (r?: Record<string, string>) =>
    r && Object.keys(r).length ? (
      <span className="flex flex-wrap gap-1">
        {Object.entries(r).map(([k, x]) => (
          <Badge key={k} variant="secondary" className="font-mono font-normal">
            {k}={x}
          </Badge>
        ))}
      </span>
    ) : (
      v(undefined)
    );
  const propsSummary = (items: { label: string; value: ReactNode }[]) => (
    <PropertyList columns={1} className="min-w-0 text-xs" labelClassName="w-32 shrink-0" valueClassName="min-w-0" items={items} />
  );

  const categories: CategoryMeta[] = [
    { id: "placement", icon: Cpu, label: t("profile.categories.placement") },
    { id: "catalog", icon: Package, label: t("profile.categories.catalog") },
    { id: "deploy", icon: SlidersHorizontal, label: t("profile.categories.deploy") },
    { id: "defaults", icon: ToggleLeft, label: t("profile.categories.defaults") },
    { id: "routing", icon: Network, label: t("profile.categories.routing") },
    { id: "scaling", icon: Gauge, label: t("profile.categories.scaling") },
    { id: "other", icon: Globe, label: t("profile.categories.other") },
  ];

  const rows: SettingRow[] = [
    {
      key: "placement",
      category: "placement",
      title: t("profile.groups.placement"),
      description: t("profile.hints.placement"),
      searchText: [p.name, p.namespace, p.schedule?.schedulerName, p.schedule?.priorityClassName, p.nodes?.gpusPerNode, f("name"), f("namespace"), f("scheduler"), f("priorityClass"), f("gpusPerNode")].join(" "),
      summary: propsSummary([
        { label: f("name"), value: v(p.name) },
        { label: f("namespace"), value: v(p.namespace) },
        { label: f("scheduler"), value: v(p.schedule?.schedulerName) },
        { label: f("priorityClass"), value: v(p.schedule?.priorityClassName) },
        { label: f("gpusPerNode"), value: v(p.nodes?.gpusPerNode) },
        ...(p.nodes?.gpuProductAliases ? [{ label: f("gpuAliasesIgnoredLabel"), value: aliases(p.nodes.gpuProductAliases) }] : []),
      ]),
      edit: { kind: "section", section: "placement", title: t("profile.groups.placement"), description: t("profile.hints.placement") },
    },
    {
      key: "gpus",
      category: "placement",
      title: f("gpus"),
      description: f("gpusHint"),
      layout: "stack",
      searchText: [f("gpus"), ...(p.nodes?.gpus ?? []).flatMap((g) => [g.vendor, g.resource, g.labelKey, ...(g.products ?? []).map((x) => x.product)])].join(" "),
      summary: <GpuTable gpus={p.nodes?.gpus} />,
      edit: { kind: "section", section: "gpus", title: f("gpus"), description: f("gpusHint") },
    },
    {
      key: "catalog",
      category: "catalog",
      title: t("profile.groups.catalog"),
      description: t("profile.hints.catalog"),
      searchText: [
        ...(p.catalogs ?? []).flatMap((c) => [c.name, c.url]),
        p.catalog,
        p.chartRepo,
        p.chartPath,
        p.registry?.mirror,
        f("catalogs"),
        f("chartRepo"),
        f("chartPath"),
        f("mirror"),
      ].join(" "),
      summary: propsSummary([
        {
          label: f("catalogs"),
          value: p.catalogs?.length ? (
            <span className="flex flex-col gap-1">
              {p.catalogs.map((c) => (
                <span key={c.name} className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{c.name}</span>
                  {c.default && <Badge variant="secondary">{f("catalogDefault")}</Badge>}
                  {c.schemaVersion === "v2" ? (
                    <Badge variant="outline">v2</Badge>
                  ) : (
                    <Badge variant="warning" title={t("catalog.legacyHint")}>
                      {t("catalog.legacy")}
                    </Badge>
                  )}
                  <code className="truncate font-mono text-xs text-muted-foreground">{c.url}</code>
                  {markedWritable(p, c.name) && <CatalogToken catalog={c.name} />}
                </span>
              ))}
            </span>
          ) : (
            mono(p.catalog)
          ),
        },
        { label: f("chartRepo"), value: mono(p.chartRepo) },
        { label: f("chartPath"), value: mono(p.chartPath) },
        { label: f("mirror"), value: mono(p.registry?.mirror) },
      ]),
      edit: { kind: "section", section: "catalog", title: t("profile.groups.catalog"), description: t("profile.hints.catalog") },
    },
    {
      key: "model",
      category: "catalog",
      title: t("profile.groups.model"),
      description: t("profile.hints.model"),
      searchText: [p.model?.pathTemplate, ...Object.entries(p.model?.overrides ?? {}).flat(), f("pathTemplate"), f("overrides")].join(" "),
      summary: propsSummary([
        { label: f("pathTemplate"), value: mono(p.model?.pathTemplate) },
        { label: f("overrides"), value: kv(p.model?.overrides) },
      ]),
      edit: { kind: "section", section: "model", title: t("profile.groups.model"), description: t("profile.hints.model") },
    },
    {
      key: "inputs",
      category: "deploy",
      title: t("profile.groups.inputs"),
      description: t("profile.hints.inputs"),
      layout: "stack",
      searchText: [f("inputs"), ...inputs.flatMap((s) => [s.key, s.value == null ? "" : answerText(s.value)])].join(" "),
      summary: inputs.length ? (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-surface-toolbar hover:bg-surface-toolbar">
                <TableHead>{f("key")}</TableHead>
                <TableHead>{f("value")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inputs.map((s, i) => (
                <TableRow key={`${s.key}-${i}`} className="[&>td]:h-11 [&>td]:py-2">
                  <TableCell className="font-mono text-xs whitespace-normal break-all">{s.key}</TableCell>
                  <TableCell className="font-mono text-xs whitespace-normal break-all">{s.value == null ? v(undefined) : answerText(s.value)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("profile.unset")}</p>
      ),
      edit: { kind: "section", section: "inputs", title: t("profile.groups.inputs"), description: t("profile.hints.inputs") },
    },
    {
      key: "presets",
      category: "deploy",
      title: t("profile.groups.presets"),
      description: t("profile.hints.presets"),
      layout: "stack",
      searchText: [
        t("profile.groups.presets"),
        ...Object.entries(p.presets ?? {}).flatMap(([name, preset]) => [name, preset.description ?? ""]),
      ].join(" "),
      summary:
        p.presets && Object.keys(p.presets).length > 0 ? (
          <div className="flex flex-col gap-3">
            {Object.entries(p.presets).map(([name, preset]) => (
              <div key={name} className="flex flex-col gap-1.5">
                <div className="text-sm">
                  <span className="font-mono font-medium">{name}</span>
                  {preset.description && <span className="ms-2 text-muted-foreground">{preset.description}</span>}
                </div>
                <CodeBlock language="yaml" value={toYaml(preset.values ?? {})} />
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t("profile.fields.presetsNone")}</p>
        ),
      edit: { kind: "section", section: "presets", title: t("profile.groups.presets"), description: t("profile.hints.presets") },
    },
    ...FEATURES.map<SettingRow>((feature) => ({
      key: `defaults.${feature}`,
      category: "defaults",
      title: t(`profile.features.${feature}`),
      description: t(`profile.features.${feature}Hint`),
      searchText: [feature, t(`profile.features.${feature}`), t(`profile.features.${feature}Hint`), t("profile.groups.defaults")].join(" "),
      feature,
    })),
    {
      key: "routing",
      category: "routing",
      title: t("profile.groups.routing"),
      description: t("profile.hints.routing"),
      searchText: [
        p.route?.gateway,
        p.route?.nginxConfigMap,
        p.route?.nginxService,
        p.route?.nginxSelector,
        p.route?.nginxPort,
        p.route?.monitorConfigMap,
        f("routeEnabled"),
        f("gateway"),
        f("nginxConfigMap"),
        f("nginxService"),
      ].join(" "),
      summary: propsSummary([
        { label: f("routeEnabled"), value: onOff(!!p.route?.enabled) },
        { label: f("gateway"), value: mono(p.route?.gateway) },
        { label: f("nginxConfigMap"), value: mono(p.route?.nginxConfigMap) },
        { label: f("nginxService"), value: mono(p.route?.nginxService) },
        { label: f("nginxSelector"), value: mono(p.route?.nginxSelector) },
        { label: f("nginxPort"), value: v(p.route?.nginxPort) },
        { label: f("monitorConfigMap"), value: mono(p.route?.monitorConfigMap) },
      ]),
      edit: { kind: "section", section: "routing", title: t("profile.groups.routing"), description: t("profile.hints.routing") },
    },
    {
      key: "auth",
      category: "routing",
      title: t("profile.groups.auth"),
      description: t("profile.hints.auth"),
      searchText: [
        p.route?.auth?.secretRef,
        p.route?.auth?.secretKey,
        p.route?.auth?.header,
        p.route?.auth?.prefix,
        ...Object.entries(p.route?.auth?.headers ?? {}).flat(),
        f("secretRef"),
        f("header"),
      ].join(" "),
      summary: propsSummary([
        { label: f("secretRef"), value: mono(p.route?.auth?.secretRef) },
        { label: f("secretKey"), value: mono(p.route?.auth?.secretKey) },
        { label: f("header"), value: v(p.route?.auth?.header) },
        { label: f("prefix"), value: v(p.route?.auth?.prefix) },
        { label: f("headers"), value: kv(p.route?.auth?.headers) },
      ]),
      edit: { kind: "section", section: "auth", title: t("profile.groups.auth"), description: t("profile.hints.auth") },
    },
    {
      key: "scaler",
      category: "scaling",
      title: t("profile.groups.scaler"),
      searchText: [
        p.cache?.hostPath,
        p.scaler?.serverAddress,
        p.scaler?.sloAddress,
        p.scaler?.sloTokenSecret,
        p.scaler?.sloTokenKey,
        ...Object.entries(p.scaler?.serverHeaders ?? {}).flat(),
        f("cache"),
        f("serverAddress"),
        f("sloAddress"),
      ].join(" "),
      summary: propsSummary([
        { label: f("cache"), value: p.cache?.enabled ? mono(p.cache.hostPath) || "✓" : v(undefined) },
        { label: f("serverAddress"), value: mono(p.scaler?.serverAddress) },
        { label: f("sloAddress"), value: mono(p.scaler?.sloAddress) },
        { label: f("sloTokenSecret"), value: mono(p.scaler?.sloTokenSecret) },
        { label: f("sloTokenKey"), value: mono(p.scaler?.sloTokenKey) },
        { label: f("serverHeaders"), value: kv(p.scaler?.serverHeaders) },
      ]),
      edit: { kind: "section", section: "scaler", title: t("profile.groups.scaler") },
    },
    {
      key: "pdScale",
      category: "scaling",
      title: t("profile.groups.pdScale"),
      description: t("profile.hints.pdScale"),
      searchText: [p.pdScale?.syncPeriodSeconds, p.pdScale?.deferTimeoutSeconds, f("syncPeriod"), f("deferTimeout")].join(" "),
      summary: propsSummary([
        {
          label: f("syncPeriod"),
          value: p.pdScale?.syncPeriodSeconds ? t("profile.seconds", { n: p.pdScale.syncPeriodSeconds }) : unsetIs(t("profile.seconds", { n: 60 })),
        },
        {
          label: f("deferTimeout"),
          value:
            p.pdScale?.deferTimeoutSeconds === 0
              ? f("deferTimeoutNever")
              : p.pdScale?.deferTimeoutSeconds
                ? t("profile.seconds", { n: p.pdScale.deferTimeoutSeconds })
                : unsetIs(t("profile.seconds", { n: 600 })),
        },
      ]),
      edit: { kind: "section", section: "pdScale", title: t("profile.groups.pdScale"), description: t("profile.hints.pdScale") },
    },
    {
      key: "sites",
      category: "other",
      title: t("profile.groups.sites"),
      description: t("profile.hints.sites"),
      searchText: [...(p.sites ?? []).flatMap((s) => [s.name, s.url]), t("profile.groups.sites")].join(" "),
      summary: p.sites?.length ? propsSummary(p.sites.map((s) => ({ label: s.name, value: mono(s.url) }))) : v(undefined),
      edit: { kind: "section", section: "sites", title: t("profile.groups.sites"), description: t("profile.hints.sites") },
    },
    ...(p.extra && Object.keys(p.extra).length > 0
      ? [
          {
            key: "extra",
            category: "other" as const,
            title: t("profile.groups.extra"),
            layout: "stack" as const,
            searchText: [t("profile.groups.extra"), ...Object.keys(p.extra)].join(" "),
            summary: <CodeBlock language="yaml" value={toYaml(p.extra)} />,
            edit: { kind: "full" as const, mode: "yaml" as const },
          },
        ]
      : []),
  ];

  const categoryOptions = [
    { value: "" as const, label: t("profile.tabAll"), icon: LayoutGrid, count: rows.length },
    ...categories.map((cat) => ({
      value: cat.id,
      label: cat.label,
      icon: cat.icon,
      count: rows.filter((row) => row.category === cat.id).length,
    })),
  ];

  const activeCategory = categoryOptions.some((o) => o.value === category) ? category : "";
  const matches = (row: SettingRow) => {
    if (!term) return true;
    const catLabel = categories.find((c) => c.id === row.category)?.label ?? "";
    return `${catLabel} ${row.title} ${row.description ?? ""} ${row.searchText}`.toLocaleLowerCase().includes(term);
  };
  const visibleRows = rows.filter((row) => (term || !activeCategory || row.category === activeCategory) && matches(row));
  const visibleCategories = categories.filter((cat) => visibleRows.some((row) => row.category === cat.id));

  return (
    <div className="ms-profile-shell">
      <div className="ms-profile-layout">
        <nav aria-label={t("profile.categoriesTitle")} className="ms-profile-nav">
          <div className="mb-3 hidden px-2 text-xs text-muted-foreground md:block">{t("profile.categoriesTitle")}</div>
          <div className="ms-profile-nav-list">
            {categoryOptions.map((option) => {
              const Icon = option.icon;
              const active = (term ? "" : activeCategory) === option.value;
              return (
                <Button
                  key={option.value || "all"}
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-category={option.value}
                  data-active={active ? "true" : undefined}
                  aria-pressed={active}
                  className="ms-profile-cat"
                  onClick={() => {
                    setCategory(option.value);
                    setQuery("");
                  }}
                >
                  <Icon className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 whitespace-normal break-words text-left">{option.label}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{option.count}</span>
                </Button>
              );
            })}
          </div>
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="ms-profile-toolbar">
            <InputGroup className="w-full max-w-xs bg-background">
              <InputGroupAddon className="pl-2.5">
                <Search className="size-4" />
              </InputGroupAddon>
              <InputGroupInput
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("profile.searchPlaceholder")}
                aria-label={t("profile.searchPlaceholder")}
              />
              {query && (
                <InputGroupAddon align="inline-end">
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={t("profile.clearSearch")} onClick={() => setQuery("")}>
                    <X className="size-3.5" />
                  </Button>
                </InputGroupAddon>
              )}
            </InputGroup>
            <div className="ml-auto flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {source && <span className="font-mono">{t("profile.source", { source })}</span>}
              <span aria-live="polite">{t("profile.count", { count: visibleRows.length })}</span>
            </div>
          </div>

          <div ref={contentRef} className="ms-profile-content">
            {toggleFeature.error && (
              <Alert variant="destructive" className="mb-4">
                <TriangleAlert />
                <AlertDescription>{toggleFeature.error.message}</AlertDescription>
              </Alert>
            )}
            {visibleRows.length === 0 ? (
              <EmptyState situation="noMatch" title={t("profile.noResults")} onClearFilters={term ? () => setQuery("") : undefined} />
            ) : (
              <div className="space-y-8">
                {visibleCategories.map((cat) => {
                  const groupRows = visibleRows.filter((row) => row.category === cat.id);
                  return (
                    <section key={cat.id} aria-label={cat.label}>
                      <div className="ms-profile-section-head">
                        <h2 className="text-sm font-medium text-foreground">{cat.label}</h2>
                        <span className="text-xs text-muted-foreground">{t("profile.count", { count: groupRows.length })}</span>
                      </div>
                      <div>
                        {groupRows.map((row) =>
                          row.layout === "stack" ? (
                            <div key={row.key} data-config-key={row.key} className="ms-profile-row-stack">
                              <div className="flex items-start justify-between gap-4">
                                <div className="min-w-0 space-y-1.5">
                                  <div className="text-sm font-medium leading-relaxed text-foreground">{row.title}</div>
                                  {row.description && <p className="text-xs leading-[1.75] text-muted-foreground">{row.description}</p>}
                                </div>
                                {row.edit && (
                                  <Button size="sm" variant="outline" className="shrink-0" onClick={() => onEdit(row.edit!)}>
                                    {row.edit.kind === "full" ? t("profile.editYaml") : t("profile.settings")}
                                  </Button>
                                )}
                              </div>
                              <div className="min-w-0">{row.summary}</div>
                            </div>
                          ) : (
                            <div key={row.key} data-config-key={row.key} className="ms-profile-row">
                              <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="text-sm font-medium leading-relaxed text-foreground">{row.title}</div>
                                {row.description && <p className="text-xs leading-[1.75] text-muted-foreground">{row.description}</p>}
                              </div>
                              <div className="ms-profile-row-actions">
                                {row.feature ? (
                                  <div className="flex items-center gap-2.5">
                                    <span className="text-xs text-muted-foreground">{onOff(featureOn(p.defaults, row.feature))}</span>
                                    <Switch
                                      aria-label={row.title}
                                      checked={featureOn(p.defaults, row.feature)}
                                      disabled={Boolean(savingFeatures[row.feature])}
                                      onCheckedChange={(on) => toggleFeature.mutate({ key: row.feature!, on })}
                                    />
                                  </div>
                                ) : (
                                  <>
                                    <div className="min-w-0 flex-1 text-sm text-foreground/80 lg:flex-initial">{row.summary}</div>
                                    {row.edit && (
                                      <Button size="sm" variant="outline" className="shrink-0" onClick={() => onEdit(row.edit!)}>
                                        {t("profile.settings")}
                                      </Button>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          ),
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// A writable catalog, and whether swissd holds its token; the token is set in the editor.
function CatalogToken({ catalog }: { catalog: string }) {
  const t = useT();
  const secrets = useQuery({ queryKey: ["secrets"], queryFn: listSecrets, retry: false });
  const set = !!secrets.data?.keys.includes(catalogTokenKey(catalog));
  return (
    <>
      <Badge variant="outline">{t("profile.fields.catalogWritable")}</Badge>
      {secrets.data && <Badge variant={set ? "success" : "warning"}>{t(set ? "profile.token.set" : "profile.token.none")}</Badge>}
    </>
  );
}

function EditSheet({ profile, yaml, target, onClose }: { profile: SiteProfile; yaml: string; target: EditTarget; onClose: () => void }) {
  const t = useT();
  const editor = useProfileEditor(profile, yaml, onClose, target.kind === "full" ? target.mode : "form");
  const title = target.kind === "section" ? target.title : t("profile.editTitle");
  const description = target.kind === "section" ? (target.description ?? t("profile.editDescription")) : t("profile.editDescription");
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} dirty={editor.dirty} onDiscard={onClose}>
      <SheetContent size="auto" className="ms-profile-sheet sm:max-w-full">
        <SheetHeader className="border-b px-5 py-3.5">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <SheetBody className="min-h-0 flex-1 overflow-auto bg-surface-page px-5 py-4">
          <ProfileEditorBody editor={editor} collapsible={target.kind === "full"} section={target.kind === "section" ? target.section : undefined} />
        </SheetBody>
        <SheetFooter className="flex-row justify-end border-t">
          <SheetCancelButton />
          <SaveButton editor={editor} label={t("profile.save")} />
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
