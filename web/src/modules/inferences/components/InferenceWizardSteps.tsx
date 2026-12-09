import { useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  CodeBlock,
  FieldInput,
  FieldSelect,
  FilterSelect,
  FloatingField,
  FormSection,
  Input,
  SectionCard,
  Switch,
} from "@modelsphere/ui";
import { FlaskConical, RefreshCw, Search, TriangleAlert } from "lucide-react";
import type {
  ApplyWith,
  CatalogInfo,
  CatalogModel,
  ClusterInfo,
  GPUSpec,
  ModelResponse,
  ModelVariant,
  Node,
  Preset,
  SiteProfile,
  Variant,
} from "@swiss/lib/api";
import type { Form } from "@swiss/components/DeploySettings";
import { cacheFieldError, type CacheCard } from "@swiss/lib/cache";
import { gpuShort, unlistedProducts, type GPUCapacity } from "@swiss/lib/gpu";
import { imagePatch, imageRows, imageText, type ImageSlot } from "@swiss/lib/imageSlots";
import { inputError, rememberable, type InputRow } from "@swiss/lib/inputs";
import { installMethod, type LLMSVCBlock } from "@swiss/lib/applyWith";
import { PD_ROLES, canonicalizeProducts, pdRoleCapacity, type PdInfo, type PdRole } from "@swiss/lib/pdRoles";
import { useT } from "@/modules/inferences/i18n";
import { fitness } from "@/modules/inferences/catalog-lib";
import {
  type ChartChoice,
  type ClusterTaint,
  fracOutOfRange,
  pickTaints,
  pickedTaints,
  serviceIdError,
} from "@/modules/inferences/deploy-lib";
import {
  configuredSharedKvInfo,
  effectiveWizardValues,
  getValuePath,
  isSglangStorageBackend,
  kvCachePatch,
  kvCacheTierOf,
  minimumGraceSeconds,
  patchEditsYaml,
  safeParseEdits,
  topologyKindOf,
  type KvCacheTier,
} from "@/modules/inferences/inference-wizard-lib";
import { computedYaml, keyLines, mergeValues, parseValues, readYaml, valuesYaml } from "@/modules/inferences/override-yaml";
import { RecoveryFields } from "./RecoveryFields";
import type { RecoverySettings } from "../recovery";
import { KeySearch } from "./KeySearch";
import { YamlTextarea, type YamlTextareaHandle } from "./YamlTextarea";
import type { HelmValuesSource } from "./OverrideYaml";

const KEEP = "__keep";

export interface WizardModelColumnProps {
  catalogs: CatalogInfo[];
  catalogName: string;
  onCatalogChange: (name: string) => void;
  catalogModels: CatalogModel[];
  catalogLoading: boolean;
  selectedModelName: string;
  onSelectModel: (name: string) => void;
  disabled?: boolean;
}

export function WizardModelColumn({
  catalogs,
  catalogName,
  onCatalogChange,
  catalogModels,
  catalogLoading,
  selectedModelName,
  onSelectModel,
  disabled,
}: WizardModelColumnProps) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();

  const filteredModels = useMemo(
    () =>
      catalogModels.filter((m) =>
        !needle
          ? true
          : [m.name, m.displayName, m.family, m.source.hf, ...(m.tags ?? [])]
              .filter(Boolean)
              .join(" ")
              .toLowerCase()
              .includes(needle),
      ),
    [catalogModels, needle],
  );

  return (
    <SectionCard
      title={t("wizard.basics.sectionModel")}
      className="flex min-h-0 flex-1 flex-col"
      contentClassName="flex min-h-0 flex-1 flex-col"
      actions={
        catalogs.length > 1 ? (
          <FilterSelect
            title={f("catalog")}
            value={catalogName}
            onValueChange={(v) => v && onCatalogChange(v)}
            options={catalogs.map((c) => ({ value: c.name, label: c.name }))}
          />
        ) : undefined
      }
    >
      <fieldset disabled={disabled} className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="relative shrink-0">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input
            aria-label={t("wizard.basics.searchModels")}
            placeholder={t("wizard.basics.searchModels")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        {catalogLoading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("wizard.basics.loadingModels")}</p>
        ) : filteredModels.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("wizard.basics.noModels")}</p>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
            {filteredModels.map((model) => {
              const active = model.name === selectedModelName;
              return (
                <button
                  key={model.name}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectModel(model.name)}
                  className="ms-wizard-choice-card"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-semibold">{model.displayName || model.name}</span>
                    <Badge variant={active ? "info" : "outline"}>
                      {t("wizard.basics.variantCount", { n: model.variants.length })}
                    </Badge>
                  </div>
                  <span className="truncate font-mono text-xs text-muted-foreground">{model.source.hf}</span>
                  {model.family && <span className="text-xs text-muted-foreground">{model.family}</span>}
                </button>
              );
            })}
          </div>
        )}
      </fieldset>
    </SectionCard>
  );
}

export interface WizardRecipeColumnProps {
  variants: ModelVariant[];
  selectedVariantId: string;
  onSelectVariant: (id: string) => void;
  nodes?: Node[];
  gpuSpecs?: GPUSpec[];
  disabled?: boolean;
}

export function WizardRecipeColumn({
  variants,
  selectedVariantId,
  onSelectVariant,
  nodes,
  gpuSpecs,
  disabled,
}: WizardRecipeColumnProps) {
  const t = useT();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const filtered = variants.filter((item) =>
    !needle
      ? true
      : [item.id, item.engine, item.description, ...(item.requires.gpuProduct ?? [])]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(needle),
  );

  return (
    <SectionCard
      title={t("wizard.recipes.title")}
      className="flex min-h-0 flex-1 flex-col"
      contentClassName="flex min-h-0 flex-1 flex-col"
      actions={
        variants.length > 0 ? (
          <Badge variant="outline">{t("wizard.recipes.count", { shown: filtered.length, total: variants.length })}</Badge>
        ) : undefined
      }
    >
      <fieldset disabled={disabled} className="flex min-h-0 flex-1 flex-col gap-3">
        {variants.length > 0 ? (
          <>
            <Input
              aria-label={t("wizard.recipes.search")}
              placeholder={t("wizard.recipes.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
              {filtered.map((item) => {
                const active = item.id === selectedVariantId;
                const fit = fitness(item, nodes, gpuSpecs);
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectVariant(item.id)}
                    className="ms-wizard-choice-card"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{item.id}</span>
                      {active && <Badge variant="info">{t("wizard.recipes.current")}</Badge>}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {item.engine} · {gpuShort(item.requires)}
                    </span>
                    {fit && (
                      <span className={fit.ok ? "text-xs text-muted-foreground" : "text-xs text-warning"}>
                        {t("wizard.recipes.fit", { matching: fit.matching, needed: fit.needed })}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          <p className="py-6 text-center text-xs text-muted-foreground">{t("wizard.recipes.empty")}</p>
        )}
      </fieldset>
    </SectionCard>
  );
}

export interface WizardDetailColumnProps {
  catalogName: string;
  selectedModel?: CatalogModel;
  entry?: ModelResponse;
  variant?: Variant;
  version: string;
  latestVersion?: string;
  versions: string[];
  onVersionChange: (v: string) => void;
  chartRange: boolean;
  chart: ChartChoice;
  chartVersion: string;
  onChartVersionChange: (v: string) => void;
  nodes?: Node[];
  gpuSpecs?: GPUSpec[];
  disabled?: boolean;
}

export function WizardDetailColumn({
  catalogName,
  selectedModel,
  entry,
  variant,
  version,
  latestVersion,
  versions,
  onVersionChange,
  chartRange,
  chart,
  chartVersion,
  onChartVersionChange,
  nodes,
  gpuSpecs,
  disabled,
}: WizardDetailColumnProps) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const fit = variant ? fitness(variant, nodes, gpuSpecs) : null;
  const activeChartLabel = variant ? `${variant.chart.name} ${chart.resolved ?? variant.chart.version}` : "-";

  return (
    <SectionCard
      title={t("wizard.detail.title")}
      className="flex min-h-0 flex-1 flex-col"
      contentClassName="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      {!selectedModel ? (
        <p className="py-6 text-center text-xs text-muted-foreground">{t("wizard.detail.empty")}</p>
      ) : (
        <fieldset disabled={disabled} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">{catalogName}</Badge>
              {selectedModel.family && <Badge variant="secondary">{selectedModel.family}</Badge>}
              {variant && <Badge variant="info">{variant.engine}</Badge>}
            </div>
            <div className="text-base font-semibold">
              {entry?.model.displayName || selectedModel.displayName || selectedModel.name}
            </div>
            {selectedModel.description && (
              <p className="text-xs leading-relaxed text-muted-foreground">{selectedModel.description}</p>
            )}
            <p className="break-all font-mono text-xs text-muted-foreground">
              {entry?.model.source.hf || selectedModel.source.hf}
            </p>
          </div>

          {variant && (
            <div className="flex flex-col gap-2 rounded-lg border p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{variant.id}</span>
                <span className="font-mono text-muted-foreground">{activeChartLabel}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                <span>{gpuShort(variant.requires)}</span>
                {fit && (
                  <span className={fit.ok ? "text-muted-foreground" : "text-warning"}>
                    {t("wizard.recipes.fit", { matching: fit.matching, needed: fit.needed })}
                  </span>
                )}
              </div>
              {variant.description && <p className="text-muted-foreground">{variant.description}</p>}
            </div>
          )}

          {variant && (
            <div className="flex flex-col gap-3 border-t pt-3.5">
              <h4 className="text-xs font-medium text-muted-foreground">{t("wizard.detail.sectionVersion")}</h4>
              <div className="grid gap-3 sm:grid-cols-2">
                {versions.length > 0 && (
                  <FloatingField label={t(entry?.schema === "v2" ? "deploy.fields.variantVersion" : "deploy.fields.version")}>
                    <FieldSelect
                      value={version || latestVersion || ""}
                      onValueChange={(x) => onVersionChange(x === latestVersion ? "" : x)}
                      options={versions.map((x) => ({
                        value: x,
                        label: x === latestVersion ? `${x} (${t("model.latest")})` : x,
                      }))}
                    />
                  </FloatingField>
                )}
                <FloatingField label={f("chartVersion")}>
                  {chartRange ? (
                    <FieldSelect
                      value={chartVersion || KEEP}
                      onValueChange={(x) => onChartVersionChange(x === KEEP ? "" : x)}
                      disabled={chart.loading || chart.pinned}
                      options={[
                        {
                          value: KEEP,
                          label: chart.loading
                            ? f("chartListing")
                            : chart.fallback
                              ? t(chart.pinned ? "deploy.fields.chartPinned" : "deploy.fields.chartNewest", { v: chart.fallback })
                              : f("chartNone"),
                        },
                        ...chart.options.map((x) => ({ value: x, label: x })),
                      ]}
                    />
                  ) : (
                    <FieldInput value={activeChartLabel} readOnly disabled />
                  )}
                </FloatingField>
              </div>
            </div>
          )}
        </fieldset>
      )}
    </SectionCard>
  );
}

export interface WizardRuntimeProps {
  form: Form;
  onChange: (patch: Partial<Form>) => void;
  defaultId: string;
  submitted: boolean;
  entry?: ModelResponse;
  inputs: InputRow[];
  remember?: Record<string, boolean>;
  onRemember?: (key: string, on: boolean) => void;
  variant?: Variant;
  chartLabel: string;
  cluster?: ClusterInfo;
  nodes?: Node[];
  gpuSpecs?: GPUSpec[];
  gpuOptions: string[];
  gpuResources?: string[];
  capacity?: { value?: GPUCapacity; perPod: number; needNodes: number; refreshing: boolean; onRefresh: () => void };
  pd?: PdInfo;
  slots?: ImageSlot[];
  defaultImage?: { catalog: string; site: string };
  cache?: CacheCard;
  presets?: Record<string, Preset>;
  taints: ClusterTaint[];
  llm?: ClusterInfo["llmservice"];
  llmsvcBlock?: LLMSVCBlock;
  method: ApplyWith;
  onMethodChange: (m: ApplyWith) => void;
  disabled?: boolean;
}

export function WizardRuntimeStep({
  form,
  onChange,
  defaultId,
  submitted,
  entry,
  inputs,
  remember,
  onRemember,
  variant,
  chartLabel,
  cluster,
  nodes,
  gpuSpecs,
  gpuOptions,
  gpuResources,
  capacity,
  pd,
  slots,
  defaultImage,
  cache,
  presets,
  taints,
  llm,
  llmsvcBlock: block,
  method,
  onMethodChange,
  disabled,
}: WizardRuntimeProps) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const [editingImages, setEditingImages] = useState(false);
  const [openSections, setOpenSections] = useState({
    identity: true,
    loading: true,
    topology: true,
    engine: false,
    cache: false,
    scheduling: false,
  });
  const toggleSection = (key: keyof typeof openSections) => (open: boolean) =>
    setOpenSections((prev) => ({ ...prev, [key]: open }));
  const idErr = submitted ? serviceIdError(form.serviceId || defaultId) : undefined;
  const shown = (value: string, fallback?: string) => value || fallback || "";
  const topology = topologyKindOf(variant, pd);
  const forced = unlistedProducts(variant?.requires.gpuProduct, form.gpuProducts);
  const images = imageRows(slots, defaultImage, form.images);
  const primaryImage = images[0];
  const cacheOn = !!cache && !cache.unsupported && form.cache;
  const selectedTaints = pickedTaints(form.tolerations, taints);

  const priorityOptions = useMemo(() => {
    const defaultName = cluster?.priorityClassName?.trim() || "";
    const extras = new Set<string>();
    for (const preset of Object.values(presets ?? {})) {
      const val = preset.values?.priorityClassName;
      if (typeof val === "string" && val.trim() && val.trim() !== defaultName) extras.add(val.trim());
    }
    if (form.priorityClassName && form.priorityClassName !== defaultName) extras.add(form.priorityClassName);
    return [
      {
        value: KEEP,
        label: defaultName || t("wizard.runtime.chartDefault"),
        badge: defaultName ? f("applyWithDefault") : undefined,
      },
      ...[...extras].map((name) => ({ value: name, label: name })),
    ];
  }, [cluster?.priorityClassName, presets, form.priorityClassName, t]);

  const schedulerOptions = useMemo(() => {
    const defaultName = cluster?.schedulerName?.trim() || "";
    const extras = new Set<string>();
    if (defaultName !== "default-scheduler") extras.add("default-scheduler");
    for (const preset of Object.values(presets ?? {})) {
      const val = preset.values?.schedulerName;
      if (typeof val === "string" && val.trim() && val.trim() !== defaultName) extras.add(val.trim());
    }
    if (form.schedulerName && form.schedulerName !== defaultName) extras.add(form.schedulerName);
    return [
      {
        value: KEEP,
        label: defaultName || t("wizard.runtime.chartDefault"),
        badge: defaultName ? f("applyWithDefault") : undefined,
      },
      ...[...extras].map((name) => ({ value: name, label: name })),
    ];
  }, [cluster?.schedulerName, presets, form.schedulerName, t]);

  const patchPdRole = (role: PdRole, products: string[]) =>
    onChange({ pd: { ...form.pd, [role]: { ...form.pd[role], gpuProducts: products } } });

  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-5">
      <FormSection
        title={t("wizard.basics.sectionIdentity")}
        summary={[form.namespace || cluster?.namespace || "default", form.serviceId || defaultId].filter(Boolean).join(" / ")}
        expanded={openSections.identity}
        onExpandedChange={toggleSection("identity")}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FloatingField
            value={shown(form.serviceId, defaultId)}
            label={t("wizard.basics.serviceName")}
            required
            hint={t("wizard.basics.serviceNameHint")}
            error={idErr && t(`deploy.errors.${idErr}`)}
          >
            <FieldInput
              aria-label={t("wizard.basics.serviceName")}
              maxLength={53}
              value={form.serviceId}
              placeholder={defaultId}
              onChange={(e) => onChange({ serviceId: e.target.value })}
            />
          </FloatingField>
          <FloatingField
            value={shown(form.namespace, cluster?.namespace)}
            label={f("namespace")}
            required
          >
            <FieldInput
              aria-label={f("namespace")}
              value={form.namespace}
              placeholder={cluster?.namespace || "default"}
              onChange={(e) => onChange({ namespace: e.target.value })}
            />
          </FloatingField>
        </div>
        <FloatingField layout="inline" label={f("createNamespace")} hint={f("createNamespaceHint")}>
          <Switch
            aria-label={f("createNamespace")}
            checked={form.createNamespace}
            onCheckedChange={(v) => onChange({ createNamespace: v })}
          />
        </FloatingField>
      </FormSection>

      <FormSection
        title={t("wizard.basics.sectionLoading")}
        summary={form.localPath || entry?.localPath || entry?.pathTemplate || undefined}
        expanded={openSections.loading}
        onExpandedChange={toggleSection("loading")}
      >
        <FloatingField
          value={shown(form.localPath, entry?.localPath || entry?.pathTemplate)}
          label={f("localPath")}
          hint={f("localPathHint")}
        >
          <FieldInput
            aria-label={f("localPath")}
            value={form.localPath}
            placeholder={entry?.localPath || entry?.pathTemplate}
            onChange={(e) => onChange({ localPath: e.target.value })}
          />
        </FloatingField>
        {inputs.map((row) => {
          const { input, answer, site } = row;
          const val = form.inputs[input.key] ?? "";
          const err = inputError({ input, answer }, val);
          return (
            <div key={input.key} className="flex flex-col gap-1.5">
              <FloatingField
                value={shown(val, answer)}
                label={input.title}
                required
                hint={input.description ? `${input.description} (${input.key})` : input.key}
                error={err && (err === "required" ? f("inputRequired") : t(`deploy.fields.inputProblem.${input.type ?? "string"}`, { pattern: input.pattern ?? "" }))}
              >
                <FieldInput
                  aria-label={input.title}
                  value={val}
                  placeholder={answer}
                  onChange={(e) => onChange({ inputs: { ...form.inputs, [input.key]: e.target.value } })}
                />
              </FloatingField>
              {remember && onRemember && rememberable(row, val) && (
                <label className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
                  <Checkbox checked={!!remember[input.key]} onCheckedChange={(on) => onRemember(input.key, !!on)} />
                  {f("inputRemember")}
                  {site && <span>· {t("deploy.fields.inputReplaces", { answer: site.written })}</span>}
                </label>
              )}
            </div>
          );
        })}
      </FormSection>

      <FormSection
        title={t("wizard.runtime.sectionTopology")}
        summary={variant ? `${t(`wizard.topology.${topology}`)} · ${gpuShort(variant.requires)}` : t(`wizard.topology.${topology}`)}
        expanded={openSections.topology}
        onExpandedChange={toggleSection("topology")}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="info">{t(`wizard.topology.${topology}`)}</Badge>
          {variant && <Badge variant="outline">{gpuShort(variant.requires)}</Badge>}
        </div>
        <p className="text-xs text-muted-foreground">{t(`wizard.topologyDesc.${topology}`)}</p>

        <div className="grid gap-4 sm:grid-cols-2">
          {gpuResources && gpuResources.length > 0 && (
            <FloatingField value={form.gpuResource || gpuResources[0]} label={f("gpuResource")} hint={f("gpuResourceHint")}>
              {gpuResources.length === 1 ? (
                <FieldInput value={gpuResources[0]} readOnly />
              ) : (
                <FieldSelect
                  value={form.gpuResource || "auto"}
                  onValueChange={(v) => onChange({ gpuResource: v === "auto" ? "" : v })}
                  options={[
                    { value: "auto", label: t("deploy.fields.gpuResourceAuto", { resource: gpuResources[0] }) },
                    ...gpuResources.map((r) => ({ value: r, label: r })),
                  ]}
                />
              )}
            </FloatingField>
          )}
          {(!pd?.enabled || pd.colocate) && (
            <FloatingField
              value={form.gpuProducts.length ? form.gpuProducts.join(", ") : variant?.requires.gpuProduct?.join(", ") || ""}
              label={f("gpuProducts")}
              hint={f("gpuProductsHint")}
              notice={forced.length > 0 ? t("deploy.fields.gpuForced", { products: forced.join(", ") }) : undefined}
            >
              <FieldSelect
                multiple
                values={form.gpuProducts}
                onValuesChange={(gpuProducts) => onChange({ gpuProducts })}
                options={gpuOptions.map((o) => ({
                  value: o,
                  label: o,
                  badge: unlistedProducts(variant?.requires.gpuProduct, [o]).length ? (
                    <Badge variant="warning">{f("gpuUnverified")}</Badge>
                  ) : (
                    <Badge variant="success">{f("gpuVerified")}</Badge>
                  ),
                }))}
                placeholder={gpuOptions.length ? variant?.requires.gpuProduct?.join(", ") : f("gpuProductsEmpty")}
                disabled={!gpuOptions.length}
              />
            </FloatingField>
          )}
        </div>

        {pd?.enabled && !pd.colocate && (
          <div className="grid gap-3 md:grid-cols-2">
            {PD_ROLES.map((role) => {
              const selected = canonicalizeProducts(form.pd[role].gpuProducts, gpuSpecs);
              const roleCap = pdRoleCapacity(pd[role], form.pd[role], {
                nodes,
                gpuSpecs,
                gpuVendor: variant?.requires.vendor,
                gpuResource: form.gpuResource,
                topGpuProducts: form.gpuProducts,
                supportedGpus: variant?.requires.gpuProduct,
              });
              return (
                <div key={role} className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3">
                  <span className="text-xs font-semibold">
                    {f(role === "prefill" ? "pdRolePrefill" : "pdRoleDecode")}
                  </span>
                  <FloatingField label={f("pdGpuProducts")}>
                    <FieldSelect
                      multiple
                      values={selected}
                      onValuesChange={(next) => patchPdRole(role, next)}
                      options={gpuOptions.map((o) => ({ value: o, label: o }))}
                    />
                  </FloatingField>
                  {roleCap?.value && (
                    <span className="text-xs text-muted-foreground">
                      {t("deploy.fields.gpuCapacity", { nodes: roleCap.value.nodes, gpus: roleCap.value.gpus })}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {capacity?.value && (
          <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
            <span className={capacity.value.nodes === 0 ? "text-warning" : "text-muted-foreground"}>
              {capacity.value.nodes === 0
                ? f("gpuCapacityNone")
                : `${t("deploy.fields.gpuCapacity", { nodes: capacity.value.nodes, gpus: capacity.value.gpus })}${
                    capacity.value.free
                      ? ` · ${t("deploy.fields.gpuCapacityFree", { nodes: capacity.value.free.nodes, gpus: capacity.value.free.gpus })}`
                      : ""
                  }`}
            </span>
            <Button type="button" variant="ghost" size="icon" className="size-6" onClick={capacity.onRefresh}>
              <RefreshCw className={capacity.refreshing ? "size-3.5 animate-spin" : "size-3.5"} />
            </Button>
          </div>
        )}
      </FormSection>

      <FormSection
        title={t("wizard.runtime.sectionEngine")}
        summary={[variant?.engine, chartLabel].filter(Boolean).join(" · ") || undefined}
        expanded={openSections.engine}
        onExpandedChange={toggleSection("engine")}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="info">{variant?.engine || "-"}</Badge>
          <Badge variant="outline">{chartLabel || "-"}</Badge>
        </div>
        <div className="flex items-start justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{t("wizard.runtime.engineImage")}</p>
            <p className="mt-1 break-all font-mono text-xs">
              {primaryImage ? imageText(form.images[primaryImage.path]) || primaryImage.value || "-" : "-"}
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditingImages((v) => !v)}>
            {editingImages ? t("wizard.runtime.doneEdit") : t("common:actions.edit")}
          </Button>
        </div>
        {editingImages && (
          <div className="flex flex-col gap-3">
            {images.map((slot) => {
              const current = imageText(form.images[slot.path]);
              return (
                <FloatingField key={slot.path} value={current || slot.value} label={slot.path}>
                  <FieldInput
                    aria-label={slot.path}
                    value={current}
                    placeholder={slot.value || "repository:tag"}
                    onChange={(e) => onChange({ images: imagePatch(form.images, slot.path, slot.kind, e.target.value) })}
                    className="font-mono text-xs"
                  />
                </FloatingField>
              );
            })}
          </div>
        )}
      </FormSection>

      {cache && (
        <FormSection
          title={f("cache")}
          summary={cacheOn ? `${t("deploy.routeOptions.on")} · ${form.cacheHostPath || cache.defaults.hostPath}` : t("deploy.routeOptions.off")}
          expanded={openSections.cache}
          onExpandedChange={toggleSection("cache")}
        >
          <FloatingField
            layout="inline"
            label={f("cache")}
            hint={f("cacheHint")}
            disabled={!!cache.unsupported}
          >
            <Switch
              aria-label={f("cache")}
              checked={cacheOn}
              disabled={!!cache.unsupported}
              onCheckedChange={(v) => onChange({ cache: v })}
            />
          </FloatingField>
          {cacheOn && (
            <div className="grid gap-3 sm:grid-cols-2">
              <FloatingField value={form.cacheHostPath || cache.defaults.hostPath} label={f("cacheHostPath")}>
                <FieldInput
                  value={form.cacheHostPath}
                  placeholder={cache.defaults.hostPath}
                  onChange={(e) => onChange({ cacheHostPath: e.target.value })}
                />
              </FloatingField>
              <FloatingField value={shown(form.cacheHostPathSuffix, defaultId || f("cacheModelName"))} label={f("cacheHostPathSuffix")}>
                <FieldInput
                  value={form.cacheHostPathSuffix}
                  placeholder={defaultId || f("cacheModelName")}
                  onChange={(e) => onChange({ cacheHostPathSuffix: e.target.value })}
                />
              </FloatingField>
              <FloatingField
                value={shown(form.cacheHistoryLimit, String(cache.defaults.historyLimit))}
                label={f("cacheHistoryLimit")}
                error={cacheFieldError("historyLimit", form.cacheHistoryLimit) ? f("cacheHistoryRange") : undefined}
              >
                <FieldInput
                  inputMode="numeric"
                  value={form.cacheHistoryLimit}
                  placeholder={String(cache.defaults.historyLimit)}
                  onChange={(e) => onChange({ cacheHistoryLimit: e.target.value.replace(/\D/g, "") })}
                />
              </FloatingField>
              <FloatingField
                value={shown(form.cacheMaxSlots, String(cache.defaults.maxSlotsPerNode))}
                label={f("cacheMaxSlots")}
                error={cacheFieldError("maxSlotsPerNode", form.cacheMaxSlots) ? f("cacheSlotsRange") : undefined}
              >
                <FieldInput
                  inputMode="numeric"
                  value={form.cacheMaxSlots}
                  placeholder={String(cache.defaults.maxSlotsPerNode)}
                  onChange={(e) => onChange({ cacheMaxSlots: e.target.value.replace(/\D/g, "") })}
                />
              </FloatingField>
            </div>
          )}
        </FormSection>
      )}

      <FormSection
        title={t("wizard.runtime.sectionScheduling")}
        summary={t(`deploy.fields.applyWithMethod.${method}`)}
        expanded={openSections.scheduling}
        onExpandedChange={toggleSection("scheduling")}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <FloatingField label={f("priorityClass")} hint={t("wizard.runtime.priorityClassHint")}>
            <FieldSelect
              aria-label={f("priorityClass")}
              value={form.priorityClassName || KEEP}
              onValueChange={(v) => onChange({ priorityClassName: !v || v === KEEP ? "" : v })}
              options={priorityOptions}
            />
          </FloatingField>
          <FloatingField label={f("scheduler")} hint={t("wizard.runtime.schedulerHint")}>
            <FieldSelect
              aria-label={f("scheduler")}
              value={form.schedulerName || KEEP}
              onValueChange={(v) => onChange({ schedulerName: !v || v === KEEP ? "" : v })}
              options={schedulerOptions}
            />
          </FloatingField>
        </div>
        {presets && Object.keys(presets).length > 0 && (
          <FloatingField label={f("preset")} hint={f("presetHint")}>
            <FieldSelect
              value={form.preset || KEEP}
              onValueChange={(v) => onChange({ preset: v === KEEP ? "" : v })}
              options={[
                { value: KEEP, label: f("presetNone") },
                ...Object.entries(presets).map(([name, item]) => ({ value: name, label: name, description: item.description })),
              ]}
            />
          </FloatingField>
        )}
        {taints.length > 0 && (
          <FloatingField label={f("tolTaints")} hint={f("tolTaintsHint")}>
            <FieldSelect
              multiple
              values={selectedTaints}
              onValuesChange={(picked) => onChange({ tolerations: pickTaints(form.tolerations, taints, picked) })}
              options={taints.map((item) => ({
                value: item.taint,
                label: item.taint,
                description: t("deploy.fields.tolTaintNodes", { n: item.nodes }),
              }))}
            />
          </FloatingField>
        )}
        <FloatingField label={f("applyWith")} hint={block ? t(`deploy.fields.applyWithBlocked.${block}`) : f("applyWithHint")}>
          <FieldSelect
            value={method}
            onValueChange={(x) => x && onMethodChange(x as ApplyWith)}
            options={(["helm", "llmsvc"] as const).map((m) => ({
              value: m,
              label: t(`deploy.fields.applyWithMethod.${m}`),
              description: t(`deploy.fields.applyWithDesc.${m}`),
              badge: m === installMethod(undefined, llm, "v2") ? f("applyWithDefault") : undefined,
              disabled: m === "llmsvc" && !!block,
            }))}
          />
        </FloatingField>
        {method === "llmsvc" && (
          <p className="flex items-center gap-1.5 text-xs text-warning">
            <FlaskConical className="size-3.5 shrink-0" />
            {f("applyWithExperimentalNote")}
          </p>
        )}
      </FormSection>
    </fieldset>
  );
}

export function WizardCacheStep({
  form,
  onChange,
  variant,
  profile,
  pd,
  disabled,
}: {
  form: Form;
  onChange: (patch: Partial<Form>) => void;
  variant?: Variant;
  profile?: SiteProfile;
  pd?: PdInfo;
  disabled?: boolean;
}) {
  const t = useT();
  const engine = (variant?.engine ?? "sglang").toLowerCase();
  const editsMap = useMemo(() => safeParseEdits(form.edits), [form.edits]);
  const merged = useMemo(
    () => effectiveWizardValues(variant?.values, form.edits, { profile, preset: form.preset }),
    [variant?.values, form.edits, profile, form.preset],
  );
  const tier = kvCacheTierOf(merged);
  const hostPath = tier === "shared" ? "storageKVOffload.hicache.size" : "localKVOffload.hicache.size";
  const hostBudgetVal = getValuePath(merged, hostPath);
  const sharedKv = useMemo(
    () => configuredSharedKvInfo({ profile, variant, preset: form.preset, edits: editsMap }),
    [profile, variant, form.preset, editsMap],
  );
  const pdColocate = Boolean(pd?.enabled && pd?.colocate);
  const sharedDisabled = engine === "vllm" || pdColocate || sharedKv.backends.length === 0;
  const sharedBadge =
    engine === "vllm"
      ? t("wizard.cache.vllmUnsupportedBadge")
      : pdColocate
        ? t("wizard.cache.pdColocateBadge")
        : sharedKv.backends.length === 0
          ? t("wizard.cache.unconfiguredBadge")
          : undefined;
  const sharedDesc =
    engine === "vllm"
      ? t("wizard.cache.vllmUnsupportedDesc")
      : pdColocate
        ? t("wizard.cache.pdColocateDesc")
        : sharedKv.backends.length === 0
          ? t("wizard.cache.unconfiguredDesc")
          : t("wizard.cache.tiers.shared.desc");

  const applyPatch = (patches: Record<string, unknown>) =>
    onChange({ edits: patchEditsYaml(form.edits, patches) });

  const tiers: { id: KvCacheTier; disabled?: boolean; badge?: string; desc: string }[] = [
    { id: "gpu", desc: t("wizard.cache.tiers.gpu.desc") },
    { id: "host", desc: t("wizard.cache.tiers.host.desc") },
    { id: "shared", disabled: sharedDisabled, badge: sharedBadge, desc: sharedDesc },
  ];

  const activeBackend = isSglangStorageBackend(getValuePath(merged, "storageKVOffload.storage_backend"))
    ? String(getValuePath(merged, "storageKVOffload.storage_backend"))
    : (sharedKv.backends[0] ?? "");

  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-5">
      <FormSection title={t("wizard.cache.sectionTitle")}>
        <p className="text-xs text-muted-foreground">{t("wizard.cache.description")}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {tiers.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={tier === item.id}
              disabled={item.disabled}
              onClick={() => applyPatch(kvCachePatch(item.id, engine, merged, sharedKv.backends[0]))}
              className="ms-wizard-choice-card"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{t(`wizard.cache.tiers.${item.id}.label`)}</span>
                {item.badge && <Badge variant="warning">{item.badge}</Badge>}
              </div>
              <span className="text-xs text-muted-foreground">{item.desc}</span>
            </button>
          ))}
        </div>

        {tier !== "gpu" && engine !== "vllm" && (
          <FloatingField
            value={hostBudgetVal === undefined ? t("wizard.cache.hostBudgetAuto") : String(hostBudgetVal)}
            label={t("wizard.cache.hostBudgetGb")}
            hint={t("wizard.cache.hostBudgetHint")}
          >
            <FieldInput
              type="number"
              min={1}
              step={1}
              aria-label={t("wizard.cache.hostBudgetGb")}
              value={hostBudgetVal === undefined ? "" : String(hostBudgetVal)}
              placeholder={t("wizard.cache.hostBudgetAuto")}
              onChange={(e) => {
                const raw = e.target.value.trim();
                const parsed = raw === "" ? undefined : Math.floor(Number(raw));
                applyPatch({ [hostPath]: parsed && parsed >= 1 ? parsed : undefined });
              }}
            />
          </FloatingField>
        )}

        {tier === "host" && engine === "vllm" && (
          <FloatingField
            value={String(getValuePath(merged, "localKVOffload.mooncakeStore.globalSegmentSize") ?? "64GB")}
            label={t("wizard.cache.vllmSegmentSize")}
            hint={t("wizard.cache.vllmSegmentHint")}
          >
            <FieldInput
              aria-label={t("wizard.cache.vllmSegmentSize")}
              value={String(getValuePath(merged, "localKVOffload.mooncakeStore.globalSegmentSize") ?? "")}
              placeholder="64GB"
              onChange={(e) =>
                applyPatch({ "localKVOffload.mooncakeStore.globalSegmentSize": e.target.value || undefined })
              }
            />
          </FloatingField>
        )}

        {tier === "shared" && sharedKv.backends.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FloatingField label={t("wizard.cache.storageBackend")} hint={t("wizard.cache.storageBackendHint")}>
              <FieldSelect
                aria-label={t("wizard.cache.storageBackend")}
                value={activeBackend}
                onValueChange={(next) => next && applyPatch({ "storageKVOffload.storage_backend": next })}
                options={sharedKv.backends.map((backend) => ({ value: backend, label: backend }))}
              />
            </FloatingField>
            {activeBackend === "mooncake" && (
              <FloatingField
                value={String(getValuePath(merged, "storageKVOffload.mooncake.master") ?? sharedKv.mooncakeMaster)}
                label={t("wizard.cache.mooncakeMaster")}
                hint={t("wizard.cache.mooncakeMasterHint")}
              >
                <FieldInput
                  aria-label={t("wizard.cache.mooncakeMaster")}
                  value={String(getValuePath(editsMap, "storageKVOffload.mooncake.master") ?? "")}
                  placeholder={sharedKv.mooncakeMaster || "mooncake-master.svc:50051"}
                  onChange={(e) =>
                    applyPatch({ "storageKVOffload.mooncake.master": e.target.value.trim() || undefined })
                  }
                />
              </FloatingField>
            )}
          </div>
        )}
      </FormSection>
    </fieldset>
  );
}

export function WizardScaleStep({
  form,
  onChange,
  variant,
  profile,
  pd,
  disabled,
}: {
  form: Form;
  onChange: (patch: Partial<Form>) => void;
  variant?: Variant;
  profile?: SiteProfile;
  pd?: PdInfo;
  disabled?: boolean;
}) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const merged = useMemo(
    () => effectiveWizardValues(variant?.values, form.edits, { profile, preset: form.preset }),
    [variant?.values, form.edits, profile, form.preset],
  );
  const isPd = Boolean(pd?.enabled);
  const shown = (value: string, fallback: string) => value || fallback;
  const defaultMinReplicas = String(getValuePath(merged, "scaler.minReplicas") ?? 1);
  const defaultMaxReplicas = String(getValuePath(merged, "scaler.maxReplicas") ?? 1000);
  const defaultReplicas = String(getValuePath(merged, "replicaCount") ?? 1);

  const patchSlo = (key: "ttftMs" | "tpotMs", raw: string) =>
    onChange({
      edits: patchEditsYaml(form.edits, {
        [`sloRequirement.extraSpec.${key}`]: raw === "" ? undefined : Number(raw),
      }),
    });

  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-5">
      <FormSection title={t("wizard.scale.sectionElasticity")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            aria-pressed={!form.scaler}
            onClick={() => onChange({ scaler: false })}
            className="ms-wizard-choice-card"
          >
            <span className="text-sm font-medium">{t("wizard.scale.fixedTitle")}</span>
            <span className="text-xs text-muted-foreground">{t("wizard.scale.fixedDesc")}</span>
          </button>
          <button
            type="button"
            aria-pressed={form.scaler}
            disabled={isPd}
            onClick={() => onChange({ scaler: true })}
            className="ms-wizard-choice-card"
          >
            <span className="text-sm font-medium">{t("wizard.scale.autoTitle")}</span>
            <span className="text-xs text-muted-foreground">
              {isPd ? t("wizard.scale.pdUnsupported") : t("wizard.scale.autoDesc")}
            </span>
          </button>
        </div>

        {form.scaler ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <FloatingField value={shown(form.scalerMin, defaultMinReplicas)} label={f("scalerMin")}>
              <FieldInput
                aria-label={f("scalerMin")}
                inputMode="numeric"
                value={form.scalerMin}
                placeholder={defaultMinReplicas}
                onChange={(e) => onChange({ scalerMin: e.target.value })}
              />
            </FloatingField>
            <FloatingField value={shown(form.scalerMax, defaultMaxReplicas)} label={f("scalerMax")}>
              <FieldInput
                aria-label={f("scalerMax")}
                inputMode="numeric"
                value={form.scalerMax}
                placeholder={defaultMaxReplicas}
                onChange={(e) => onChange({ scalerMax: e.target.value })}
              />
            </FloatingField>
          </div>
        ) : (
          <FloatingField value={shown(form.replicaCount, defaultReplicas)} label={f("replicas")}>
            <FieldInput
              aria-label={f("replicas")}
              inputMode="numeric"
              value={form.replicaCount}
              placeholder={defaultReplicas}
              onChange={(e) => onChange({ replicaCount: e.target.value })}
            />
          </FloatingField>
        )}
      </FormSection>

      <FormSection title={t("wizard.scale.sectionSlo")}>
        <FloatingField layout="inline" label={f("slo")} hint={f("sloHint")}>
          <Switch aria-label={f("slo")} checked={form.slo} onCheckedChange={(slo) => onChange({ slo })} />
        </FloatingField>
        {form.slo && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FloatingField label={t("wizard.scale.ttftMs")} hint={t("wizard.scale.optionalHint")}>
              <FieldInput
                type="number"
                min={0}
                aria-label={t("wizard.scale.ttftMs")}
                value={String(getValuePath(merged, "sloRequirement.extraSpec.ttftMs") ?? "")}
                onChange={(e) => patchSlo("ttftMs", e.target.value)}
              />
            </FloatingField>
            <FloatingField label={t("wizard.scale.tpotMs")} hint={t("wizard.scale.optionalHint")}>
              <FieldInput
                type="number"
                min={0}
                aria-label={t("wizard.scale.tpotMs")}
                value={String(getValuePath(merged, "sloRequirement.extraSpec.tpotMs") ?? "")}
                onChange={(e) => patchSlo("tpotMs", e.target.value)}
              />
            </FloatingField>
          </div>
        )}
      </FormSection>
    </fieldset>
  );
}

export function WizardOperationsStep({
  form,
  onChange,
  variant,
  profile,
  defaultId,
  routeEntrypointMissing,
  recovery,
  onRecoveryChange,
  disabled,
}: {
  form: Form;
  onChange: (patch: Partial<Form>) => void;
  variant?: Variant;
  profile?: SiteProfile;
  defaultId: string;
  routeEntrypointMissing: boolean;
  recovery: RecoverySettings;
  onRecoveryChange: (patch: Partial<RecoverySettings>) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const engine = (variant?.engine ?? "sglang").toLowerCase();
  const merged = useMemo(
    () => effectiveWizardValues(variant?.values, form.edits, { profile, preset: form.preset }),
    [variant?.values, form.edits, profile, form.preset],
  );
  const hangWatcher = getValuePath(merged, "hangWatcher.enabled") !== false;
  const preStop = getValuePath(merged, "lifecycle.preStop.enabled") !== false;
  const endpointSyncVal = getValuePath(merged, "lifecycle.preStop.endpointSyncSeconds");
  const drainVal = getValuePath(merged, "lifecycle.preStop.drainSeconds");
  const reserveVal = getValuePath(merged, "lifecycle.shutdownReserveSeconds");
  const graceRaw = getValuePath(merged, "terminationGracePeriodSeconds");
  const effectiveLifecycle = useMemo(
    () => ({
      ...merged,
      lifecycle: {
        preStop: {
          enabled: preStop,
          endpointSyncSeconds: endpointSyncVal ?? 5,
          drainSeconds: drainVal ?? 600,
        },
        shutdownReserveSeconds: reserveVal ?? 20,
        shutdownTimeout: getValuePath(merged, "lifecycle.shutdownTimeout") ?? 0,
      },
    }),
    [merged, preStop, endpointSyncVal, drainVal, reserveVal],
  );
  const minGrace = minimumGraceSeconds(effectiveLifecycle, engine);
  const graceTooLow = Number(graceRaw ?? 3600) < minGrace;

  const patch = (updates: Record<string, unknown>) =>
    onChange({ edits: patchEditsYaml(form.edits, updates) });

  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-5">
      <FormSection title={t("wizard.operations.sectionAccess")}>
        <FloatingField
          layout="inline"
          label={f("modelRoute")}
          hint={f("modelRouteHint")}
          notice={routeEntrypointMissing && form.modelRoute ? f("modelRouteNoService") : undefined}
          expanded={form.modelRoute}
          expandedContent={
            <div className="pb-3">
              <FieldInput
                aria-label={f("route")}
                value={form.route}
                placeholder={form.serviceId || defaultId}
                onChange={(e) => onChange({ route: e.target.value })}
              />
            </div>
          }
        >
          <Switch
            aria-label={f("modelRoute")}
            checked={form.modelRoute}
            onCheckedChange={(v) => onChange(v ? { modelRoute: true } : { modelRoute: false, route: "" })}
          />
        </FloatingField>

        <FloatingField
          layout="inline"
          label={f("cart")}
          hint={f("cartHint")}
          expanded={form.cart}
          expandedContent={
            <div className="pb-3">
              <FieldInput
                aria-label={f("cartMaxLoad")}
                inputMode="numeric"
                placeholder={f("cartMaxLoad")}
                value={form.cartMaxLoad}
                onChange={(e) => onChange({ cartMaxLoad: e.target.value })}
              />
            </div>
          }
        >
          <Switch aria-label={f("cart")} checked={form.cart} onCheckedChange={(cart) => onChange({ cart })} />
        </FloatingField>

        <RecoveryFields settings={recovery} onChange={onRecoveryChange} />

        <FloatingField layout="inline" label={f("exposeRoutedPeer")} hint={f("exposeRoutedPeerHint")}>
          <Switch
            aria-label={f("exposeRoutedPeer")}
            checked={form.exposeRoutedPeer}
            onCheckedChange={(exposeRoutedPeer) => onChange({ exposeRoutedPeer })}
          />
        </FloatingField>

        <div className="grid gap-4 sm:grid-cols-2">
          <FloatingField label={f("backendMaxConcurrency")} hint={f("backendMaxConcurrencyHint")}>
            <FieldInput
              inputMode="numeric"
              value={form.backendMaxConcurrency}
              onChange={(e) => onChange({ backendMaxConcurrency: e.target.value })}
            />
          </FloatingField>
          <FloatingField
            layout="inline"
            label={f("adaptiveCc")}
            hint={f("adaptiveCcHint")}
            expanded={form.adaptiveCc}
            expandedContent={
              <div className="pb-3">
                <FloatingField
                  label={f("adaptiveCcMinFrac")}
                  error={fracOutOfRange(form.adaptiveCcMinFrac) ? f("fracRange") : undefined}
                >
                  <FieldInput
                    inputMode="decimal"
                    value={form.adaptiveCcMinFrac}
                    onChange={(e) => onChange({ adaptiveCcMinFrac: e.target.value })}
                  />
                </FloatingField>
              </div>
            }
          >
            <Switch
              aria-label={f("adaptiveCc")}
              checked={form.adaptiveCc}
              onCheckedChange={(adaptiveCc) => onChange({ adaptiveCc })}
            />
          </FloatingField>
        </div>

        <FloatingField layout="inline" label={f("serviceMonitor")} hint={f("serviceMonitorHint")}>
          <Switch
            aria-label={f("serviceMonitor")}
            checked={form.serviceMonitor}
            onCheckedChange={(serviceMonitor) => onChange({ serviceMonitor })}
          />
        </FloatingField>
      </FormSection>

      <FormSection title={t("wizard.operations.sectionGuards")}>
        <FloatingField
          layout="inline"
          label={t("wizard.operations.hangWatcher")}
          hint={t("wizard.operations.hangWatcherHint")}
        >
          <Switch
            aria-label={t("wizard.operations.hangWatcher")}
            checked={hangWatcher}
            onCheckedChange={(enabled) => patch({ "hangWatcher.enabled": enabled })}
          />
        </FloatingField>

        <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium">{t("wizard.operations.graceBudget")}</summary>
          <div className="mt-3 flex flex-col gap-3">
            <FloatingField layout="inline" label={t("wizard.operations.preStop")}>
              <Switch
                aria-label={t("wizard.operations.preStop")}
                checked={preStop}
                onCheckedChange={(enabled) => patch({ "lifecycle.preStop.enabled": enabled })}
              />
            </FloatingField>
            <div className="grid gap-3 sm:grid-cols-2">
              {preStop && (
                <>
                  <FloatingField value={String(endpointSyncVal ?? 5)} label={t("wizard.operations.endpointSyncSeconds")}>
                    <FieldInput
                      type="number"
                      min={0}
                      value={endpointSyncVal === undefined ? "" : String(endpointSyncVal)}
                      placeholder="5"
                      onChange={(e) =>
                        patch({ "lifecycle.preStop.endpointSyncSeconds": e.target.value === "" ? undefined : Number(e.target.value) })
                      }
                    />
                  </FloatingField>
                  <FloatingField value={String(drainVal ?? 600)} label={t("wizard.operations.drainSeconds")}>
                    <FieldInput
                      type="number"
                      min={0}
                      value={drainVal === undefined ? "" : String(drainVal)}
                      placeholder="600"
                      onChange={(e) =>
                        patch({ "lifecycle.preStop.drainSeconds": e.target.value === "" ? undefined : Number(e.target.value) })
                      }
                    />
                  </FloatingField>
                </>
              )}
              <FloatingField value={String(reserveVal ?? 20)} label={t("wizard.operations.shutdownReserveSeconds")}>
                <FieldInput
                  type="number"
                  min={0}
                  value={reserveVal === undefined ? "" : String(reserveVal)}
                  placeholder="20"
                  onChange={(e) =>
                    patch({ "lifecycle.shutdownReserveSeconds": e.target.value === "" ? undefined : Number(e.target.value) })
                  }
                />
              </FloatingField>
              <FloatingField value={String(graceRaw ?? 3600)} label={t("wizard.operations.terminationGraceSeconds")}>
                <FieldInput
                  type="number"
                  min={0}
                  value={graceRaw === undefined ? "" : String(graceRaw)}
                  placeholder="3600"
                  onChange={(e) =>
                    patch({ terminationGracePeriodSeconds: e.target.value === "" ? undefined : Number(e.target.value) })
                  }
                />
              </FloatingField>
            </div>
            <p className={graceTooLow ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {t("wizard.operations.minGraceHint", { seconds: minGrace })}
            </p>
          </div>
        </details>

        <FloatingField layout="inline" label={f("skipSchemaValidation")} hint={f("skipSchemaValidationHint")}>
          <Switch
            aria-label={f("skipSchemaValidation")}
            checked={form.skipSchemaValidation}
            onCheckedChange={(skipSchemaValidation) => onChange({ skipSchemaValidation })}
          />
        </FloatingField>
      </FormSection>
    </fieldset>
  );
}

export function WizardYamlWorkspace({
  draft,
  onDraftChange,
  source,
  engine,
  chartLabel,
}: {
  draft: string;
  onDraftChange: (text: string) => void;
  source?: HelmValuesSource;
  engine: string;
  chartLabel: string;
}) {
  const t = useT();
  const editorRef = useRef<YamlTextareaHandle>(null);
  const parsed = useMemo(() => readYaml(draft), [draft]);

  const defaultText = source?.data?.defaults ?? "";
  const finalPreview = useMemo(() => {
    if (!source?.data) return { text: draft, error: parsed.error };
    if (parsed.error || !parsed.values) return { text: "", error: parsed.error };
    try {
      const merged = valuesYaml(mergeValues(parseValues(source.data.overrides), parsed.values));
      return { text: computedYaml(source.data.defaults, merged), error: undefined };
    } catch (err) {
      return { text: "", error: err instanceof Error ? err.message : String(err) };
    }
  }, [source?.data, draft, parsed]);

  const keys = useMemo(() => (parsed.keys.length ? parsed.keys : keyLines(defaultText)), [parsed.keys, defaultText]);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{t("wizard.yaml.title")}</h3>
          <p className="text-xs text-muted-foreground">{t("wizard.yaml.description")}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="info">{engine || "-"}</Badge>
          <Badge variant="outline">{chartLabel || "-"}</Badge>
        </div>
      </div>

      <KeySearch keys={keys} onJump={(line) => editorRef.current?.jumpTo(line)} />

      {(parsed.error || source?.error) && (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertDescription>{parsed.error ?? source?.error?.message}</AlertDescription>
        </Alert>
      )}

      <div className="ms-wizard-yaml-grid">
        <section className="ms-wizard-yaml-pane" aria-label={t("wizard.yaml.defaults")}>
          <div className="ms-wizard-yaml-head">
            <span className="text-xs font-medium">{t("wizard.yaml.defaults")}</span>
            <Badge variant="outline">{t("deploy.overrides.readOnly")}</Badge>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {defaultText ? (
              <CodeBlock language="yaml" lineNumbers value={defaultText} maxHeight="100%" className="min-h-0 flex-1 rounded-none border-0" />
            ) : (
              <p className="p-3 text-xs text-muted-foreground">
                {source?.loading ? t("deploy.overrides.loading") : t("deploy.overrides.notLoaded")}
              </p>
            )}
          </div>
        </section>

        <section className="ms-wizard-yaml-pane" data-editable="true" aria-label={t("wizard.yaml.custom")}>
          <div className="ms-wizard-yaml-head">
            <span className="text-xs font-medium">{t("wizard.yaml.custom")}</span>
            <Badge variant="info">{t("wizard.yaml.editable")}</Badge>
          </div>
          <div className="flex min-h-0 flex-1 p-2">
            <YamlTextarea
              ref={editorRef}
              aria-label={t("wizard.yaml.custom")}
              invalid={Boolean(parsed.error)}
              value={draft}
              onChange={onDraftChange}
              className="min-h-0 flex-1"
            />
          </div>
        </section>

        <section className="ms-wizard-yaml-pane" aria-label={t("wizard.yaml.final")}>
          <div className="ms-wizard-yaml-head">
            <span className="text-xs font-medium">{t("wizard.yaml.final")}</span>
            <Badge variant="outline">{t("deploy.overrides.readOnly")}</Badge>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {finalPreview.text ? (
              <CodeBlock language="yaml" lineNumbers value={finalPreview.text} maxHeight="100%" className="min-h-0 flex-1 rounded-none border-0" />
            ) : (
              <p className="p-3 text-xs text-muted-foreground">{t("wizard.yaml.fixToPreview")}</p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
