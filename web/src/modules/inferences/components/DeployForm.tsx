import { useId, useState, type ReactNode } from "react";
import {
  Badge,
  Button,
  Checkbox,
  CodeBlock,
  DataSelect,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  FieldHint,
  FieldInput,
  FieldSelect,
  FloatingField,
  FormSection,
  Input,
  Switch,
  cn,
} from "@modelsphere/ui";
import { Plus, RefreshCw, RotateCcw, TriangleAlert, X } from "lucide-react";
import type { ClusterInfo, GPUSpec, Node, Preset } from "@swiss/lib/api";
import { editRule, listLabel, type AffinityRule } from "@swiss/lib/affinity";
import { toYaml } from "@swiss/lib/yaml";
import { cacheFieldError, type CacheCard, type CacheDefaults } from "@swiss/lib/cache";
import { pickableProducts, productChoices, unlistedProducts, type GPUCapacity } from "@swiss/lib/gpu";
import { CHECK_MS, inputError, rememberable, type DroppedInput, type InputRow } from "@swiss/lib/inputs";
import { useDebounced } from "@swiss/lib/useDebounced";
import { effective, tolerationExtras, type Form, type Toleration } from "@swiss/components/DeploySettings";
import { imagePatch, imageRows, imageText, slotImageChoices, type ImageSlot } from "@swiss/lib/imageSlots";
import {
  canonicalizeProducts,
  gpuSpecForRole,
  pdRoleCapacity,
  PD_ROLES,
  type PdInfo,
  type PdOverrides,
  type PdRole,
  type PdRoleInfo,
} from "@swiss/lib/pdRoles";
import { gpuRequestSummary, useResourceRows, type CustomResourceRow, type HelmResources, type ResourceEdits } from "@swiss/lib/resources";
import { MAX_VALUES, rejectKey } from "@swiss/lib/routeDirectives";
import { FALLBACK_ROUTE_OPTIONS, routeDirectives, runtimeValue, type RouteDirective, type RouteOptions } from "@/modules/inferences/routeOptions";
import { useT } from "@/modules/inferences/i18n";
import { isAdaptiveOption, toggleAdaptive } from "../adaptive-concurrency";
import { OverrideYaml, type HelmValuesSource } from "./OverrideYaml";
import { NAMED_VALUES, bodySizeInvalid, extraValue, fracOutOfRange, pickTaints, pickedTaints, serviceIdError, type ClusterTaint, type Section } from "@/modules/inferences/deploy-lib";

const EFFECTS = ["", "NoSchedule", "PreferNoSchedule", "NoExecute"];

export interface DeployFormProps {
  form: Form;
  onChange: (patch: Partial<Form>) => void;
  upgrade?: boolean;
  disabled?: boolean;
  adaptiveOnly?: boolean;
  bindingLocked?: boolean;
  routeEntrypointMissing?: boolean;
  submitted: boolean;
  target: ReactNode;
  cluster?: ClusterInfo;
  defaults: { serviceId?: string; localPath?: string; localPathTemplate?: string; image?: { catalog: string; site: string }; imageMirror?: string; cache?: CacheCard };
  gpuOptions: string[];
  // The variant's own products, verified with it; any other option is unverified.
  gpuListed?: string[];
  // The resources the site lists for the variant's vendor, its default first;
  // absent for a variant without GPUs or a profile this page cannot read.
  gpuResources?: string[];
  // What the picked resource and products can land on; absent without GPUs.
  capacity?: CapacityProps;
  expanded: Record<Section, boolean>;
  onExpand: (s: Section, open: boolean) => void;
  idPrefix: string;
  routeOptions?: RouteOptions | null;
  catalogRoute?: string;
  // The chart's values and swissd's layers for the Override YAML editor.
  helmValues?: HelmValuesSource;
  onHelmValuesOpenChange?: (open: boolean) => void;
  // Every image the chart renders, from the compose dry run. Absent until that
  // returns; the engine row still shows from defaults.image.
  slots?: ImageSlot[];
  slotsError?: Error | null;
  // Effective top-level resources and model GPU request from the compose dry run.
  resources?: HelmResources;
  // Effective PD role info from dry-run helmValues, plus cluster nodes/GPU specs for per-role affinity & capacity.
  pd?: PdInfo;
  nodes?: Node[];
  gpuSpecs?: GPUSpec[];
  gpuVendor?: string;
  recovery?: ReactNode;
  // The variant's inputs, each with the answer that applies when its field is left empty.
  inputs?: InputRow[];
  // Old answers the new variant no longer accepts.
  droppedInputs?: DroppedInput[];
  // Which typed answers to save to the site profile once the deploy applies; absent where it cannot be saved.
  remember?: Record<string, boolean>;
  onRemember?: (key: string, on: boolean) => void;
  // The site profile's presets, on a deploy.
  presets?: Record<string, Preset>;
  // The taints the cluster's nodes carry, to pick tolerations from.
  taints?: ClusterTaint[];
}

export function DeployForm({ form, onChange, upgrade, disabled, adaptiveOnly, bindingLocked, routeEntrypointMissing, submitted, target, cluster, defaults, gpuOptions, gpuListed, gpuResources, capacity, expanded, onExpand, idPrefix, routeOptions, catalogRoute, helmValues, onHelmValuesOpenChange, slots, slotsError, resources, pd, nodes, gpuSpecs, gpuVendor, recovery, inputs, droppedInputs, remember, onRemember, presets, taints }: DeployFormProps) {
  const t = useT();
  const checked = useDebounced(form.inputs, CHECK_MS);
  const on = effective(form);
  const f = (k: string) => t(`deploy.fields.${k}`);
  const forced = unlistedProducts(gpuListed, form.gpuProducts);
  const byKey = new Map(routeDirectives(routeOptions).map((d) => [d.key, d]));
  const showRuntime = !!upgrade && routeOptions?.route === (catalogRoute ?? (form.route || form.serviceId));
  const label = (key: string, fallback: string) => directiveText(t, byKey.get(key), "label") || f(fallback);
  const hint = (key: string, fallback: string) => {
    const d = byKey.get(key);
    const detail = routeOptions ? directiveText(t, d, "detail") || f(fallback) : f(fallback);
    return showRuntime && d?.set !== undefined ? `${detail} · ${runtimeText(t, d)}` : detail;
  };
  const text = (k: keyof Form) => ({ value: form[k] as string, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ [k]: e.target.value }) });
  const sw = (k: keyof Form, label: string) => <Switch disabled={adaptiveOnly} aria-label={label} checked={form[k] as boolean} onCheckedChange={(v) => onChange({ [k]: v })} />;
  const idError = submitted ? serviceIdError(form.serviceId || defaults.serviceId || "") : undefined;
  const cache = defaults.cache;
  const cacheOn = !!cache && !cache.unsupported && form.cache;
  // A float label hides the placeholder until it floats; float it whenever there is a default to show.
  const shown = (value: string, fallback?: string) => value || fallback || "";
  const section = (id: Section, children: ReactNode) => (
    <div id={`${idPrefix}${id}`}>
      <FormSection id={`${idPrefix}${id}-section`} title={t(`deploy.sections.${upgrade && id === "basic" ? "target" : id}`)} expanded={expanded[id]} onExpandedChange={(o) => onExpand(id, o)}>
        <fieldset disabled={adaptiveOnly && id !== "routing"} className="flex min-w-0 flex-col gap-3 disabled:opacity-50">{children}</fieldset>
      </FormSection>
    </div>
  );

  return (
    <fieldset
      disabled={disabled}
      inert={disabled || undefined}
      aria-busy={disabled || undefined}
      className={cn("flex min-w-0 flex-col gap-4", disabled && "pointer-events-none select-none opacity-60")}
    >
      {section(
        "basic",
        <>
          {target}
          <FloatingField value={shown(form.serviceId, defaults.serviceId)} label={f("serviceId")} required hint={upgrade ? f("serviceIdLocked") : f("serviceIdHint")} error={idError && t(`deploy.errors.${idError}`)} disabled={upgrade}>
            <Suggest value={form.serviceId} onChange={(serviceId) => onChange({ serviceId })} suggestion={defaults.serviceId} disabled={upgrade} />
          </FloatingField>
          <FloatingField
            layout="inline"
            label={f("modelRoute")}
            hint={f("modelRouteHint")}
            notice={routeEntrypointMissing && on.modelRoute ? f("modelRouteNoService") : undefined}
            expanded={on.modelRoute}
            expandedContent={
              <div className="pb-3">
                <Suggest bare disabled={bindingLocked || adaptiveOnly} value={form.route} onChange={(route) => onChange({ route })} suggestion={form.serviceId || defaults.serviceId} aria-label={f("route")} />
              </div>
            }
          >
            <Switch disabled={adaptiveOnly || bindingLocked} aria-label={f("modelRoute")} checked={on.modelRoute} onCheckedChange={(v) => onChange(v ? { modelRoute: true } : { modelRoute: false, route: "" })} />
          </FloatingField>
          <div className={cn(!upgrade && "grid grid-cols-2 gap-3")}>
            <FloatingField value={shown(form.namespace, cluster?.namespace)} label={f("namespace")} hint={upgrade ? f("namespaceLocked") : undefined} disabled={upgrade}>
              <Suggest value={form.namespace} onChange={(namespace) => onChange({ namespace })} suggestion={cluster?.namespace} disabled={upgrade} />
            </FloatingField>
            {!upgrade && (
              <FloatingField layout="inline" label={f("createNamespace")} hint={f("createNamespaceHint")}>
                {sw("createNamespace", f("createNamespace"))}
              </FloatingField>
            )}
          </div>
          <FloatingField layout="inline" label={f("slo")} hint={f("sloHint")}>
            {sw("slo", f("slo"))}
          </FloatingField>
        </>,
      )}

      {section(
        "resources",
        <>
          <FloatingField layout="inline" label={f("scaler")} hint={f("scalerHint")}>
            {sw("scaler", f("scaler"))}
          </FloatingField>
          {form.scaler ? (
            <div className="grid grid-cols-2 gap-3">
              <FloatingField label={f("scalerMin")}>
                <FieldInput {...text("scalerMin")} inputMode="numeric" aria-label={f("scalerMin")} />
              </FloatingField>
              <FloatingField label={f("scalerMax")}>
                <FieldInput {...text("scalerMax")} inputMode="numeric" aria-label={f("scalerMax")} />
              </FloatingField>
            </div>
          ) : (
            <FloatingField label={f("replicas")}>
              <FieldInput {...text("replicaCount")} inputMode="numeric" aria-label={f("replicas")} />
            </FloatingField>
          )}
          {gpuResources && <GpuResource resources={gpuResources} value={form.gpuResource} onChange={(gpuResource) => onChange({ gpuResource })} />}
          {(!pd?.enabled || pd.colocate || form.gpuProducts.length > 0) && (
            <FloatingField label={f("gpuProducts")} hint={f("gpuProductsHint")} notice={forced.length > 0 ? t("deploy.fields.gpuForced", { products: forced.join(", ") }) : undefined}>
              <FieldSelect multiple values={form.gpuProducts} onValuesChange={(v) => onChange({ gpuProducts: v })} options={gpuOptions.map((o) => ({ value: o, label: o, badge: unlistedProducts(gpuListed, [o]).length ? <Badge variant="warning">{f("gpuUnverified")}</Badge> : <Badge variant="success">{f("gpuVerified")}</Badge> }))} placeholder={gpuOptions.length ? undefined : f("gpuProductsEmpty")} disabled={!gpuOptions.length} />
            </FloatingField>
          )}
          {capacity && (!pd?.enabled || pd.colocate) && <CapacityHint {...capacity} />}
          {pd?.enabled && (
            <PdRolesFields
              pd={pd}
              value={form.pd}
              onChange={(next) => onChange({ pd: next })}
              topGpuProducts={form.gpuProducts}
              gpuResource={form.gpuResource}
              gpuVendor={gpuVendor}
              gpuSpecs={gpuSpecs}
              nodes={nodes}
              gpuOptions={gpuOptions}
              gpuListed={gpuListed}
              refreshing={!!capacity?.refreshing}
              onRefresh={capacity?.onRefresh}
            />
          )}
          <ResourceRows
            base={resources}
            resources={form.resources}
            custom={form.customResources}
            gpu={gpuRequestSummary({
              base: resources,
              formGpuResource: form.gpuResource,
              gpuResources,
              perPodGpus: capacity?.perPod,
            })}
            onChange={onChange}
          />
          {presets && Object.keys(presets).length > 0 && <PresetField presets={presets} value={form.preset} onChange={(preset) => onChange({ preset })} />}
          <Tolerations rows={form.tolerations} taints={taints ?? []} onChange={(v) => onChange({ tolerations: v })} />
          {form.affinity.length > 0 && <AffinityRules rules={form.affinity} onChange={(affinity) => onChange({ affinity })} />}
          <div className="grid grid-cols-2 gap-3">
            <FloatingField value={shown(form.priorityClassName, cluster?.priorityClassName)} label={f("priorityClass")}>
              <Suggest value={form.priorityClassName} onChange={(priorityClassName) => onChange({ priorityClassName })} suggestion={cluster?.priorityClassName} />
            </FloatingField>
            <FloatingField value={shown(form.schedulerName, cluster?.schedulerName)} label={f("scheduler")}>
              <Suggest value={form.schedulerName} onChange={(schedulerName) => onChange({ schedulerName })} suggestion={cluster?.schedulerName} />
            </FloatingField>
          </div>
          {/* The template is only a fallback to show: Tab fills the resolved path, never the template. */}
          <FloatingField value={shown(form.localPath, defaults.localPath || defaults.localPathTemplate)} label={f("localPath")} hint={f("localPathHint")}>
            <Suggest value={form.localPath} onChange={(localPath) => onChange({ localPath })} suggestion={defaults.localPath} placeholder={defaults.localPath || defaults.localPathTemplate} />
          </FloatingField>
          {!!droppedInputs?.length && (
            <div className="flex items-start gap-2 text-sm text-warning">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0 space-y-1">
                {droppedInputs.map((d) => (
                  <p key={d.key} className="break-all">
                    {t(d.reason === "deprecated" ? "deploy.fields.inputDroppedDeprecated" : "deploy.fields.inputDroppedBroken", { key: d.key, value: d.value })}
                  </p>
                ))}
              </div>
            </div>
          )}
          {inputs?.map((row) => {
            const { input, answer, choices, site } = row;
            const value = form.inputs[input.key] ?? "";
            const error = inputError({ input, answer }, checked[input.key]);
            const set = (v: string) => onChange({ inputs: { ...form.inputs, [input.key]: v } });
            return (
              <div key={input.key} className="flex flex-col gap-1.5">
                <FloatingField
                  value={shown(value, answer)}
                  label={input.title}
                  required
                  hint={input.description ? `${input.description} (${input.key})` : input.key}
                  aside={t("deploy.fields.inputExample", { example: String(input.example) })}
                  error={error && (error === "required" ? t("deploy.fields.inputRequired") : t(`deploy.fields.inputProblem.${input.type ?? "string"}`, { pattern: input.pattern ?? "" }))}
                >
                  <Suggest value={value} onChange={set} suggestion={answer} placeholder={answer} choices={choices?.map((c) => ({ value: c.answer, label: f(`inputFrom.${c.from}`) }))} />
                </FloatingField>
                {remember && onRemember && rememberable(row, checked[input.key]) && (
                  <label className="flex flex-wrap items-center gap-1.5 px-1 text-xs text-muted-foreground">
                    <Checkbox checked={!!remember[input.key]} onCheckedChange={(on) => onRemember(input.key, !!on)} />
                    {f("inputRemember")}
                    <FieldHint>{f("inputRememberHint")}</FieldHint>
                    {site && <span className="break-all">· {t("deploy.fields.inputReplaces", { answer: site.written })}</span>}
                  </label>
                )}
              </div>
            );
          })}
          <ImageRows form={form} onChange={onChange} image={defaults.image} mirror={defaults.imageMirror} slots={slots} error={slotsError} />
        </>,
      )}

      {section(
        "routing",
        <>
          <fieldset disabled={adaptiveOnly} className="flex min-w-0 flex-col gap-3 disabled:opacity-50">
            {recovery}
            <FloatingField layout="inline" label={label("expose_routed_peer", "exposeRoutedPeer")} hint={hint("expose_routed_peer", "exposeRoutedPeerHint")}>
              {sw("exposeRoutedPeer", f("exposeRoutedPeer"))}
            </FloatingField>
            <FloatingField label={f("backendMaxConcurrency")} hint={f("backendMaxConcurrencyHint")}>
              <FieldInput {...text("backendMaxConcurrency")} inputMode="numeric" />
            </FloatingField>
            <FloatingField
              layout="inline"
              label={f("cart")}
              hint={f("cartHint")}
              expanded={form.cart}
              expandedContent={
                <div className="pb-3">
                  <Input {...text("cartMaxLoad")} inputMode="numeric" placeholder={f("cartMaxLoad")} aria-label={f("cartMaxLoad")} />
                </div>
              }
            >
              {sw("cart", f("cart"))}
            </FloatingField>
          </fieldset>
          <FloatingField
            layout="inline"
            label={label("adaptive_cc", "adaptiveCc")}
            hint={hint("adaptive_cc", "adaptiveCcHint")}
            expanded={form.adaptiveCc}
            expandedContent={
              <div className="space-y-3 pb-3">
                <FloatingField layout={byKey.get("adaptive_cc_min_frac")?.fallback ? "block" : "float"} label={t("deploy.routeOptions.options.adaptive_cc_min_frac.label")} hint={hint("adaptive_cc_min_frac", "adaptiveCcMinFracHint")} error={fracOutOfRange(form.adaptiveCcMinFrac) ? f("fracRange") : undefined}>
                  <FieldInput value={form.adaptiveCcMinFrac} onChange={(e) => onChange({ adaptiveCcMinFrac: e.target.value })} inputMode="decimal" placeholder={byKey.get("adaptive_cc_min_frac")?.fallback || undefined} aria-label={f("adaptiveCcMinFrac")} aria-invalid={fracOutOfRange(form.adaptiveCcMinFrac)} disabled={!!extraValue(form, "adaptive_cc_min")} />
                </FloatingField>
                <RouteExtras form={form} onChange={onChange} options={routeOptions} showRuntime={showRuntime} mode="adaptive" />
              </div>
            }
          >
            <Switch aria-label={f("adaptiveCc")} checked={form.adaptiveCc} onCheckedChange={(value) => onChange(toggleAdaptive(form, value, routeOptions))} />
          </FloatingField>
          <fieldset disabled={adaptiveOnly} className="flex min-w-0 flex-col gap-3 disabled:opacity-50">
            <RouteExtras form={form} onChange={onChange} options={routeOptions} showRuntime={showRuntime} mode="other" />
            <FloatingField layout="inline" label={f("serviceMonitor")} hint={f("serviceMonitorHint")}>
              {sw("serviceMonitor", f("serviceMonitor"))}
            </FloatingField>
          </fieldset>
        </>,
      )}

      {section(
        "advanced",
        <>
          {cache && (
            <FloatingField
              layout="inline"
              label={f("cache")}
              hint={f("cacheHint")}
              description={cache.unsupported?.chart ? t(cache.unsupported.since ? "deploy.fields.cacheSince" : "deploy.fields.cacheNone", { chart: cache.unsupported.chart, since: cache.unsupported.since ?? "" }) : undefined}
              notice={cache.unsupported && cache.siteOn ? f("cacheSiteOff") : undefined}
              disabled={!!cache.unsupported}
              expanded={cacheOn}
              expandedContent={<CacheFields form={form} onChange={onChange} defaults={cache.defaults} />}
            >
              <Switch aria-label={f("cache")} checked={cacheOn} disabled={adaptiveOnly || !!cache.unsupported} onCheckedChange={(v) => onChange({ cache: v })} />
            </FloatingField>
          )}
          <FloatingField layout="inline" label={f("skipSchemaValidation")} hint={f("skipSchemaValidationHint")}>
            {sw("skipSchemaValidation", f("skipSchemaValidation"))}
          </FloatingField>
          <OverrideYaml value={form.edits} onChange={(edits) => onChange({ edits })} source={helmValues} onOpenChange={onHelmValuesOpenChange} />
        </>,
      )}
    </fieldset>
  );
}

function ResourceRows({
  base,
  resources,
  custom,
  gpu,
  onChange,
}: {
  base?: HelmResources;
  resources: ResourceEdits;
  custom: CustomResourceRow[];
  gpu?: ReturnType<typeof gpuRequestSummary>;
  onChange: (patch: Partial<Pick<Form, "resources" | "customResources">>) => void;
}) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const {
    defaultRows,
    customRows,
    setDefaultValue,
    resetDefaultKey,
    addCustomRow,
    updateCustomRow,
    removeCustomRow,
  } = useResourceRows({
    base,
    resources,
    custom,
    gpuResource: gpu?.resource,
    onResources: (next) => onChange({ resources: next }),
    onCustom: (next) => onChange({ customResources: next }),
  });

  const problemText = (problem: "gpuReserved" | "exists" | "duplicate") =>
    problem === "gpuReserved" ? f("resourceGpuReserved") : problem === "exists" ? f("resourceExists") : f("resourceDuplicate");

  const hasRows = !!gpu || defaultRows.length > 0 || customRows.length > 0;
  return (
    <Group label={f("containerResources")} hint={f("containerResourcesHint")}>
      {hasRows ? (
        <div className="grid grid-cols-[minmax(8rem,1.2fr)_1fr_1fr_auto] items-center gap-x-2 gap-y-2 text-xs">
          <span className="text-muted-foreground">{f("resourceColName")}</span>
          <span className="text-muted-foreground">{f("resourceColRequest")}</span>
          <span className="text-muted-foreground">{f("resourceColLimit")}</span>
          <span />
          {gpu && (
            <>
              <span className="truncate font-mono" title={gpu.resource}>{gpu.resource}</span>
              <span className="truncate font-mono text-muted-foreground">{gpu.gpus || "—"}</span>
              <span className="truncate font-mono">
                {gpu.gpus || "—"}
                {gpu.pdRoles?.length ? ` (${gpu.pdRoles.map((p) => `${p.role} ${p.gpus}`).join(", ")})` : ""}
              </span>
              <span className="text-[11px] text-muted-foreground">{f("resourceGpuAuto")}</span>
            </>
          )}
          {defaultRows.map((r) => (
            <div key={`default:${r.key}`} className="contents">
              <span className="truncate font-mono" title={r.key}>{r.key}</span>
              <Suggest
                bare
                value={r.request}
                onChange={(v) => setDefaultValue(r.key, "requests", v)}
                suggestion={r.defaultRequest || undefined}
                placeholder={r.defaultRequest || "—"}
                aria-label={`${r.key} ${f("resourceColRequest")}`}
                className="font-mono text-xs"
              />
              <Suggest
                bare
                value={r.limit}
                onChange={(v) => setDefaultValue(r.key, "limits", v)}
                suggestion={r.defaultLimit || undefined}
                placeholder={r.defaultLimit || "—"}
                aria-label={`${r.key} ${f("resourceColLimit")}`}
                className="font-mono text-xs"
              />
              {r.dirty ? (
                <Button variant="ghost" size="icon" className="size-8" aria-label={`${f("resourceReset")} ${r.key}`} title={f("resourceReset")} onClick={() => resetDefaultKey(r.key)}>
                  <RotateCcw className="size-3.5" />
                </Button>
              ) : (
                <span className="size-8" />
              )}
              {r.keyProblem && <p className="col-span-4 text-xs text-warning">{problemText(r.keyProblem)}</p>}
            </div>
          ))}
          {customRows.map((r, i) => (
            <div key={i} className="contents">
              <Input
                value={r.key}
                onChange={(e) => updateCustomRow(i, { key: e.target.value })}
                placeholder={f("resourceKeyPlaceholder")}
                aria-invalid={r.error ? true : undefined}
                aria-label={f("resourceColName")}
                className="font-mono text-xs"
              />
              <Input
                value={r.request}
                onChange={(e) => updateCustomRow(i, { request: e.target.value })}
                placeholder={f("resourceColRequest")}
                aria-label={`${r.key.trim() || f("resourceColName")} ${f("resourceColRequest")}`}
                className="font-mono text-xs"
              />
              <Input
                value={r.limit}
                onChange={(e) => updateCustomRow(i, { limit: e.target.value })}
                placeholder={f("resourceColLimit")}
                aria-label={`${r.key.trim() || f("resourceColName")} ${f("resourceColLimit")}`}
                className="font-mono text-xs"
              />
              <Button variant="ghost" size="icon" className="size-8" aria-label={t("common:actions.delete")} onClick={() => removeCustomRow(i)}>
                <X className="size-4" />
              </Button>
              {r.error && <p className="col-span-4 text-xs text-destructive">{problemText(r.error)}</p>}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{f("resourceEmpty")}</p>
      )}
      <Button variant="ghost" size="sm" className="w-fit" onClick={addCustomRow}>
        <Plus className="size-3.5" /> {f("resourceAdd")}
      </Button>
    </Group>
  );
}

// One row per chart image, merged directly into Resources and scheduling.
// Empty keeps the image shown as the placeholder; a typed ref is the form layer.
function PdRolesFields({
  pd,
  value,
  onChange,
  topGpuProducts,
  gpuResource,
  gpuVendor,
  gpuSpecs,
  nodes,
  gpuOptions,
  gpuListed,
  refreshing,
  onRefresh,
}: {
  pd: PdInfo;
  value: PdOverrides;
  onChange: (next: PdOverrides) => void;
  topGpuProducts: string[];
  gpuResource: string;
  gpuVendor?: string;
  gpuSpecs?: GPUSpec[];
  nodes?: Node[];
  gpuOptions: string[];
  gpuListed?: string[];
  refreshing: boolean;
  onRefresh?: () => void;
}) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);

  if (pd.colocate) {
    const badges = PD_ROLES.map((role) => {
      const info = pd[role];
      return info
        ? t("deploy.fields.pdColocateRoleGpus", {
            role: f(role === "prefill" ? "pdRolePrefill" : "pdRoleDecode"),
            gpus: info.gpus,
          })
        : null;
    }).filter(Boolean);
    return (
      <div className="rounded-lg border bg-muted/20 p-3 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium">{f("pdColocateTitle")}</span>
          {badges.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {badges.map((b) => (
                <Badge key={b} variant="secondary" className="font-mono text-[11px]">
                  {b}
                </Badge>
              ))}
            </div>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{f("pdColocateNote")}</p>
      </div>
    );
  }

  const labelSpec = gpuSpecForRole(gpuSpecs, gpuResource, gpuVendor);
  const missingLabelKey = gpuSpecs !== undefined && !labelSpec?.labelKey;
  const clusterPool = nodes ? pickableProducts(nodes, gpuVendor, gpuSpecs, gpuResource) : undefined;
  const patchRole = (role: PdRole, patch: Partial<PdOverrides[PdRole]>) =>
    onChange({ ...value, [role]: { ...value[role], ...patch } });

  const roleMeta = (info?: PdRoleInfo) => {
    if (!info) return undefined;
    return info.size > 1
      ? t("deploy.fields.pdRoleMetaMultiNode", { gpus: info.gpus, replicas: info.replicas, size: info.size })
      : t("deploy.fields.pdRoleMeta", { gpus: info.gpus, replicas: info.replicas });
  };

  return (
    <Group label={f("pdSectionTitle")} hint={f("pdSectionHint")}>
      <div className="grid gap-3 md:grid-cols-2">
        {PD_ROLES.map((role) => {
          const info = pd[role];
          const edit = value[role];
          const roleLabel = f(role === "prefill" ? "pdRolePrefill" : "pdRoleDecode");
          const selected = canonicalizeProducts(edit.gpuProducts, gpuSpecs);
          const options = clusterPool ? productChoices(gpuListed, clusterPool, selected) : [...new Set([...gpuOptions, ...selected])];
          const forced = unlistedProducts(gpuListed, selected);
          const roleCap = pdRoleCapacity(info, edit, {
            nodes,
            gpuSpecs,
            gpuVendor,
            gpuResource,
            topGpuProducts,
            supportedGpus: gpuListed,
          });
          const gpuPlaceholder = missingLabelKey
            ? t("deploy.fields.pdGpuMissingLabelKey", { role })
            : !options.length
              ? f("gpuProductsEmpty")
              : info?.hasAffinityReplace
                ? info.gpuProducts.length > 0
                  ? t("deploy.fields.pdGpuFromChart", { products: info.gpuProducts.join(", ") })
                  : f("pdGpuCustomReplace")
                : f("pdGpuInherit");

          return (
            <div key={role} className="space-y-2.5 rounded-lg border bg-background/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold">{roleLabel}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">pd.{role}</span>
                </div>
                {roleMeta(info) && (
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {roleMeta(info)}
                  </Badge>
                )}
              </div>
              {missingLabelKey && (
                <p className="flex items-start gap-1.5 text-xs text-warning">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                  <span>{t("deploy.fields.pdGpuMissingLabelKey", { role })}</span>
                </p>
              )}
              <FloatingField
                label={f("pdGpuProducts")}
                hint={t("deploy.fields.pdGpuProductsHint", { role })}
                notice={forced.length > 0 ? t("deploy.fields.gpuForced", { products: forced.join(", ") }) : undefined}
              >
                <FieldSelect
                  multiple
                  values={selected}
                  onValuesChange={(next) => patchRole(role, { gpuProducts: next })}
                  options={options.map((o) => ({
                    value: o,
                    label: o,
                    badge: unlistedProducts(gpuListed, [o]).length ? (
                      <Badge variant="warning">{f("gpuUnverified")}</Badge>
                    ) : (
                      <Badge variant="success">{f("gpuVerified")}</Badge>
                    ),
                  }))}
                  placeholder={gpuPlaceholder}
                  disabled={(!options.length || missingLabelKey) && !selected.length}
                />
              </FloatingField>
              {roleCap && (
                <CapacityHint
                  value={roleCap.value}
                  perPod={roleCap.perPod}
                  needNodes={roleCap.needNodes}
                  refreshing={refreshing}
                  onRefresh={onRefresh}
                />
              )}
            </div>
          );
        })}
      </div>
    </Group>
  );
}

function ImageRows({
  form,
  onChange,
  image,
  mirror,
  slots,
  error,
}: {
  form: Form;
  onChange: (patch: Partial<Form>) => void;
  image?: { catalog: string; site: string };
  mirror?: string;
  slots?: ImageSlot[];
  error?: Error | null;
}) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const rows = imageRows(slots, image, form.images);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1.5 text-sm font-medium">
        <span>{f("images")}</span>
        <FieldHint>{f("imagesHint")}</FieldHint>
      </div>
      {error && <p className="text-xs text-warning">{error.message}</p>}
      {rows.map((slot) => {
        const value = imageText(form.images[slot.path]);
        const set = (raw: string) => onChange({ images: imagePatch(form.images, slot.path, slot.kind, raw) });
        const fallback = slot.value || "repository:tag";
        const choices = slotImageChoices(slot, image, mirror).map((c) => ({
          value: c.ref,
          label: f(c.key === "site" ? "imageSite" : c.key === "catalog" ? "imageCatalog" : "imageDefault"),
        }));
        return (
          <FloatingField key={slot.path} value={value || fallback} label={slot.path}>
            <Suggest
              value={value}
              onChange={set}
              suggestion={slot.value || undefined}
              placeholder={fallback}
              choices={choices.length ? choices : undefined}
              aria-label={slot.path}
              className="font-mono text-xs"
            />
          </FloatingField>
        );
      })}
    </div>
  );
}

function CacheFields({ form, onChange, defaults }: { form: Form; onChange: (patch: Partial<Form>) => void; defaults: CacheDefaults }) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const digits = (k: "cacheHistoryLimit" | "cacheMaxSlots") => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ [k]: e.target.value.replace(/\D/g, "") });
  const history = String(defaults.historyLimit);
  const slots = String(defaults.maxSlotsPerNode);
  return (
    <div className="grid grid-cols-2 gap-3 pb-3">
      <FloatingField value={form.cacheHostPath || defaults.hostPath} label={f("cacheHostPath")}>
        <FieldInput value={form.cacheHostPath} onChange={(e) => onChange({ cacheHostPath: e.target.value })} placeholder={defaults.hostPath} className="font-mono text-xs" />
      </FloatingField>
      <FloatingField value={form.cacheHostPathSuffix || f("cacheModelName")} label={f("cacheHostPathSuffix")} hint={f("cacheHostPathSuffixHint")}>
        <FieldInput value={form.cacheHostPathSuffix} onChange={(e) => onChange({ cacheHostPathSuffix: e.target.value })} placeholder={f("cacheModelName")} className="font-mono text-xs" />
      </FloatingField>
      <FloatingField value={form.cacheHistoryLimit || history} label={f("cacheHistoryLimit")} hint={f("cacheHistoryLimitHint")} error={cacheFieldError("historyLimit", form.cacheHistoryLimit) ? f("cacheHistoryRange") : undefined}>
        <FieldInput value={form.cacheHistoryLimit} onChange={digits("cacheHistoryLimit")} inputMode="numeric" placeholder={history} />
      </FloatingField>
      <FloatingField value={form.cacheMaxSlots || slots} label={f("cacheMaxSlots")} hint={f("cacheMaxSlotsHint")} error={cacheFieldError("maxSlotsPerNode", form.cacheMaxSlots) ? f("cacheSlotsRange") : undefined}>
        <FieldInput value={form.cacheMaxSlots} onChange={digits("cacheMaxSlots")} inputMode="numeric" placeholder={slots} />
      </FloatingField>
    </div>
  );
}

export interface CapacityProps {
  // Absent until the nodes are read.
  value?: GPUCapacity;
  perPod: number;
  needNodes: number;
  refreshing: boolean;
  onRefresh?: () => void;
}

// Nodes and GPUs the picked resource and products can land on, total and free.
// No node is a resource and product that do not meet: the pods would stay Pending.
function CapacityHint({ value, perPod, needNodes, refreshing, onRefresh }: CapacityProps) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const short = !!value?.free && value.free.nodes < needNodes;
  return (
    <div className="flex items-start gap-2 text-xs">
      <span className={cn("flex-1 pt-1", value && (value.nodes === 0 || short) ? "text-warning" : "text-muted-foreground")}>
        {!value ? (
          f("gpuCapacityUnread")
        ) : value.nodes === 0 ? (
          f("gpuCapacityNone")
        ) : (
          <>
            {t("deploy.fields.gpuCapacity", { nodes: value.nodes, gpus: value.gpus })}
            {" · "}
            {value.free ? (
              <span className="cursor-help underline decoration-dotted underline-offset-2" title={t("deploy.fields.gpuCapacityFreeHint", { perPod })}>
                {t("deploy.fields.gpuCapacityFree", { gpus: value.free.gpus, nodes: value.free.nodes })}
              </span>
            ) : (
              f("gpuCapacityUsageUnknown")
            )}
            {short && <> · {t("deploy.fields.gpuCapacityShort", { need: needNodes })}</>}
          </>
        )}
      </span>
      {onRefresh && (
        <Button variant="ghost" size="icon" className="size-6" aria-label={t("common:actions.refresh")} disabled={refreshing} onClick={onRefresh}>
          <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
        </Button>
      )}
    </div>
  );
}

// The vendor's resource to request: a choice only where the site lists several.
function GpuResource({ resources, value, onChange }: { resources: string[]; value: string; onChange: (v: string) => void }) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  if (resources.length < 2) {
    return (
      <FloatingField label={f("gpuResource")} hint={resources.length ? f("gpuResourceOnly") : undefined} notice={resources.length ? undefined : f("gpuResourceNone")}>
        <FieldInput value={resources[0] ?? ""} readOnly className="font-mono text-xs text-muted-foreground" />
      </FloatingField>
    );
  }
  // The select reads "" as nothing chosen, so auto has a value of its own.
  const AUTO = "auto";
  const options = [...new Set([...resources, value].filter(Boolean))];
  return (
    <FloatingField label={f("gpuResource")} hint={f("gpuResourceHint")}>
      <FieldSelect
        value={value || AUTO}
        onValueChange={(v) => v && onChange(v === AUTO ? "" : v)}
        options={[{ value: AUTO, label: t("deploy.fields.gpuResourceAuto", { resource: resources[0] }) }, ...options.map((r) => ({ value: r, label: r }))]}
      />
    </FloatingField>
  );
}

function Tolerations({ rows, taints, onChange }: { rows: Toleration[]; taints: ClusterTaint[]; onChange: (v: Toleration[]) => void }) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const patch = (i: number, p: Partial<Toleration>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <Group label={f("tolerations")} hint={f("tolerationsHint")}>
        {taints.length > 0 && (
          <FloatingField label={f("tolTaints")} hint={f("tolTaintsHint")}>
            <FieldSelect multiple values={pickedTaints(rows, taints)} onValuesChange={(v) => onChange(pickTaints(rows, taints, v))} options={taints.map((c) => ({ value: c.taint, label: c.taint, description: t("deploy.fields.tolTaintNodes", { n: c.nodes }) }))} />
          </FloatingField>
        )}
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_7rem_1fr_9rem_auto] items-center gap-2">
            <Input value={r.key} onChange={(e) => patch(i, { key: e.target.value })} placeholder={r.raw && !r.raw.key ? f("tolAny") : f("tolKey")} aria-label={f("tolKey")} />
            <DataSelect value={r.operator} onValueChange={(v) => patch(i, { operator: v as Toleration["operator"], value: v === "Exists" ? "" : r.value })} options={["Equal", "Exists"].map((o) => ({ value: o, label: o }))} />
            <Input value={r.value} onChange={(e) => patch(i, { value: e.target.value })} placeholder={f("tolValue")} aria-label={f("tolValue")} disabled={r.operator === "Exists"} />
            <DataSelect value={r.effect} onValueChange={(v) => patch(i, { effect: v })} options={EFFECTS.map((e) => ({ value: e, label: e || f("anyEffect") }))} />
            <Button variant="ghost" size="icon" className="size-8" aria-label={t("common:actions.delete")} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <X className="size-4" />
            </Button>
            {tolerationExtras(r).length > 0 && <span className="col-span-5 font-mono text-xs text-muted-foreground">{tolerationExtras(r).join(" · ")}</span>}
          </div>
        ))}
        <Button variant="ghost" size="sm" className="w-fit" onClick={() => onChange([...rows, { key: "", operator: "Equal", value: "", effect: "" }])}>
          <Plus className="size-3.5" /> {f("tolAdd")}
        </Button>
    </Group>
  );
}

const NO_PRESET = "__none";

function PresetField({ presets, value, onChange }: { presets: Record<string, Preset>; value: string; onChange: (v: string) => void }) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const picked = presets[value];
  return (
    <div className="flex flex-col gap-1.5">
      <FloatingField label={f("preset")} hint={f("presetHint")}>
        <FieldSelect
          value={value || NO_PRESET}
          onValueChange={(v) => v && onChange(v === NO_PRESET ? "" : v)}
          options={[{ value: NO_PRESET, label: f("presetNone") }, ...Object.keys(presets).sort().map((n) => ({ value: n, label: n }))]}
        />
      </FloatingField>
      {picked?.description && <p className="text-xs text-muted-foreground">{picked.description}</p>}
      {picked && <CodeBlock language="yaml" value={toYaml(picked.values ?? {})} />}
    </div>
  );
}

function AffinityRules({ rules, onChange }: { rules: AffinityRule[]; onChange: (v: AffinityRule[]) => void }) {
  const t = useT();
  const f = (k: string) => t(`deploy.fields.${k}`);
  const patch = (i: number, r: AffinityRule) => onChange(rules.map((x, j) => (i === j ? r : x)));
  return (
    <Group label={f("affinity")} hint={f("affinityHint")}>
      {rules.map((r, i) => (
        <div key={i} className={cn("flex flex-col gap-1 rounded-md border p-2", r.drop && "opacity-50")}>
          <div className="flex items-center gap-2 text-xs">
            <span className="min-w-0 truncate font-mono text-muted-foreground">
              {r.scope} · {listLabel(r.list)}
            </span>
            <Button variant="ghost" size="sm" className="ms-auto h-7" onClick={() => patch(i, { ...r, drop: !r.drop })}>
              {r.drop ? f("affinityUndo") : f("affinityRemove")}
            </Button>
          </div>
          <textarea
            value={r.text}
            onChange={(e) => patch(i, editRule(r, e.target.value))}
            disabled={r.drop}
            spellCheck={false}
            aria-label={`${r.scope} ${listLabel(r.list)}`}
            aria-invalid={!!r.error}
            rows={Math.max(2, r.text.split("\n").length)}
            className={cn("w-full rounded-md border bg-background px-2 py-1 font-mono text-[11px] leading-snug", r.drop && "line-through", r.error && "border-destructive")}
          />
          {r.error && <p className="text-xs text-destructive">{t("deploy.fields.affinityInvalid", { error: r.error })}</p>}
        </div>
      ))}
    </Group>
  );
}

function directiveText(t: ReturnType<typeof useT>, d: RouteDirective | undefined, field: "label" | "detail"): string {
  return d ? t(`deploy.routeOptions.options.${d.key}.${field}`, { defaultValue: d[field] }) : "";
}

function runtimeText(t: ReturnType<typeof useT>, d: RouteDirective): string {
  return t("deploy.routeOptions.current", { value: runtimeValue(d.value), source: t(d.set ? "deploy.routeOptions.configured" : "deploy.routeOptions.inherited") });
}

export function RouteExtras({ form, onChange, options, showRuntime = false, mode = "other" }: { form: Form; onChange: (patch: Partial<Form>) => void; options?: RouteOptions | null; showRuntime?: boolean; mode?: "adaptive" | "other" }) {
  const t = useT();
  const f = (k: string, v?: Record<string, string | number>) => t(`deploy.fields.${k}`, v);
  const [custom, setCustom] = useState("");
  const controlsId = useId();
  const catalog = options === null ? FALLBACK_ROUTE_OPTIONS : options ?? { route: "", directives: [], advanced: [] };
  const byKey = new Map(routeDirectives(catalog).map((d) => [d.key, d]));
  const includes = (key: string) => (mode === "adaptive") === (key === "adaptive_cc" || isAdaptiveOption(key, options));
  const advanced = catalog.advanced.filter((directive) => includes(directive.key));
  const taken = [...NAMED_VALUES, ...form.nginxExtras.map((r) => r.key)];
  const used = NAMED_VALUES.size + form.nginxExtras.filter((row) => form.adaptiveCc || !isAdaptiveOption(row.key, options)).length;
  const full = used >= MAX_VALUES;
  const customError = custom.trim() ? rejectKey(custom, taken) || (!form.adaptiveCc && isAdaptiveOption(custom.trim(), options) ? f("adaptiveOff") : "") : "";
  const add = (key: string) => {
    onChange({ nginxExtras: [...form.nginxExtras, { key, value: "" }] });
    setCustom("");
  };
  const set = (key: string, value: string) => {
    const exists = form.nginxExtras.some((r) => r.key === key);
    if (!exists && full) return;
    onChange({ nginxExtras: exists ? form.nginxExtras.map((r) => r.key === key ? { ...r, value } : r) : [...form.nginxExtras, { key, value }] });
  };
  const remove = (key: string) => onChange({ nginxExtras: form.nginxExtras.filter((r) => r.key !== key) });
  const row = (key: string, d?: RouteDirective) => {
    const value = form.nginxExtras.find((r) => r.key === key)?.value ?? "";
    const label = directiveText(t, d, "label") || key;
    const fraction = key.endsWith("_frac") && fracOutOfRange(value);
    const badBodySize = key === "max_body_size" && bodySizeInvalid(value);
    return (
      <div key={key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2">
        <div className="min-w-0" title={directiveText(t, d, "detail")}>
          <div className="flex items-center gap-1.5 text-sm"><label htmlFor={`${controlsId}-${key}`} className="break-words">{label}</label>{d && <FieldHint>{directiveText(t, d, "detail")}</FieldHint>}</div>
          {showRuntime && d?.set !== undefined && <div className="break-words text-xs text-muted-foreground">{runtimeText(t, d)}</div>}
        </div>
        <div className="min-w-0">
          {d?.kind === "boolean" ? (
            <DataSelect id={`${controlsId}-${key}`} value={value || "__inherit"} onValueChange={(v) => set(key, v === "__inherit" ? "" : v)} disabled={full && !taken.includes(key)}
              options={[{ value: "__inherit", label: d.fallback ? f("without", { fallback: d.fallback }) : t("deploy.routeOptions.inherit") }, { value: "true", label: t("deploy.routeOptions.on") }, { value: "false", label: t("deploy.routeOptions.off") }]} />
          ) : (
            <Input id={`${controlsId}-${key}`} value={value} onChange={(e) => set(key, e.target.value)} inputMode={d?.kind === "number" ? "decimal" : undefined} placeholder={d?.fallback || undefined} aria-label={label} aria-invalid={!!(fraction || badBodySize)} disabled={full && !taken.includes(key)} />
          )}
          {fraction && <p className="text-xs text-destructive">{f("fracRange")}</p>}
          {badBodySize && <p className="text-xs text-destructive">{f("bodySizeFormat")}</p>}
        </div>
        <Button variant="ghost" size="icon" className="size-8" aria-label={t("deploy.routeOptions.reset", { label })} title={t("deploy.routeOptions.reset", { label })} disabled={!taken.includes(key)} onClick={() => remove(key)}><X className="size-4" /></Button>
      </div>
    );
  };
  const primary = catalog.directives.filter((d) => !NAMED_VALUES.has(d.key) && includes(d.key));
  const primaryKeys = new Set(primary.map((d) => d.key));
  return (
    <div className="flex flex-col gap-4">
      {[...new Set(primary.map((d) => d.group))].map((group) => (
        <div key={group} className="flex flex-col gap-2">
          {mode === "other" && <div className="text-sm font-medium">{t(`deploy.routeOptions.groups.${group}`, { defaultValue: group })}</div>}
          {primary.filter((d) => d.group === group).map((d) => row(d.key, d))}
        </div>
      ))}
      {showRuntime && <div className="grid gap-1 text-xs text-muted-foreground">
        {catalog.directives.filter((d) => NAMED_VALUES.has(d.key) && includes(d.key)).map((d) => <div key={d.key} className="break-words">{directiveText(t, d, "label")}: {runtimeText(t, d)}</div>)}
      </div>}
      {form.nginxExtras.filter((r) => !primaryKeys.has(r.key) && includes(r.key)).map((r) => row(r.key, byKey.get(r.key)))}
      <div className="flex flex-wrap items-center gap-2">
        {advanced.length > 0 && <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" disabled={full} />}><Plus className="size-3.5" /> {t(mode === "adaptive" ? "deploy.routeOptions.advancedAdaptive" : "deploy.routeOptions.advanced")}</DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-[min(24rem,var(--available-height))] w-96 max-w-[calc(100vw-2rem)] overflow-auto">
            {[...new Set(advanced.map((d) => d.group))].map((group) => {
              const rows = advanced.filter((d) => d.group === group && !taken.includes(d.key));
              if (!rows.length) return null;
              return <DropdownMenuGroup key={group}>
                <DropdownMenuLabel>{t(`deploy.routeOptions.groups.${group}`, { defaultValue: group })}</DropdownMenuLabel>
                {rows.map((d) => <DropdownMenuItem key={d.key} onClick={() => add(d.key)} className="flex-col items-start gap-0.5">
                  <span className="text-sm">{directiveText(t, d, "label")} <span className="font-mono text-xs text-muted-foreground">{d.key}</span></span>
                  {d.fallback && <span className="text-xs text-muted-foreground">{f("without", { fallback: d.fallback })}</span>}
                </DropdownMenuItem>)}
                <DropdownMenuSeparator />
              </DropdownMenuGroup>;
            })}
          </DropdownMenuContent>
        </DropdownMenu>}
        {mode === "other" && <>
          <Input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={f("extrasCustom")} aria-label={f("extrasCustom")} className="h-8 w-48" disabled={full} />
          <Button variant="outline" size="sm" disabled={full || !custom.trim() || !!customError} onClick={() => add(custom.trim())}><Plus className="size-3.5" />{t("common:actions.add")}</Button>
          <Badge variant="outline" className="ms-auto font-normal">{full ? f("extrasFull", { max: MAX_VALUES }) : f("extrasUsed", { used, max: MAX_VALUES })}</Badge>
        </>}
      </div>
      {customError && <p className="text-xs text-warning">{customError}</p>}
    </div>
  );
}

// Tab fills an empty field with the default it shows, as swiss's own form does.
// choices list under the field when the empty field is clicked; typing closes the list.
function Suggest({ value, onChange, suggestion, bare, placeholder, className, choices, ...props }: Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> & { value: string; onChange: (v: string) => void; suggestion?: string; bare?: boolean; choices?: { value: string; label: string }[] }) {
  const [focused, setFocused] = useState(false);
  const [listed, setListed] = useState(false);
  const offer = !value && !props.disabled ? suggestion : undefined;
  const hint = !!offer && focused;
  const Control = bare ? Input : FieldInput;
  return (
    <div className="relative h-full w-full min-w-0">
      <Control
        autoComplete="off"
        {...props}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setListed(false);
        }}
        onClick={() => setListed(!!choices?.length && !value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setListed(false);
          if (e.key !== "Tab" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !offer) return;
          e.preventDefault();
          onChange(offer);
        }}
        placeholder={placeholder ?? suggestion}
        className={cn(hint && "pr-12", className)}
      />
      {hint && (
        <kbd className={cn("pointer-events-none absolute right-3 rounded border px-1 py-px text-[10px] leading-none text-muted-foreground", bare ? "top-1/2 -translate-y-1/2" : "top-[27px]")}>tab</kbd>
      )}
      {listed && !value && choices && (
        <div role="listbox" className="absolute top-full right-0 left-0 z-50 mt-1 rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
          {choices.map((c) => (
            // mousedown, not click: the field keeps focus, and its blur does not close the list first.
            <button
              key={c.label}
              type="button"
              role="option"
              aria-selected={false}
              className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(c.value);
                setListed(false);
              }}
            >
              <span className="min-w-0 flex-1 font-mono text-xs break-all">{c.value}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{c.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Group({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-background p-3">
      <div className="flex items-center gap-1.5 text-sm">
        {label}
        <FieldHint>{hint}</FieldHint>
      </div>
      {children}
    </div>
  );
}
