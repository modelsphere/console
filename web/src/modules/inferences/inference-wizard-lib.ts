import type { ModelVariant, SiteProfile, Variant } from "@swiss/lib/api";
import type { Form } from "@swiss/components/DeploySettings";
import { presetValues } from "@swiss/lib/formLayer";
import type { PdInfo } from "@swiss/lib/pdRoles";
import { mergeValues, parseValues, valuesYaml, type Values } from "./override-yaml";
import { bodySizeInvalid, extraValue, serviceIdError } from "./deploy-lib";
import { recoveryInputError, type RecoverySettings } from "./recovery";
import { inputsAnswered, type InputRow } from "@swiss/lib/inputs";
import { affinityInvalid } from "@swiss/lib/affinity";

export const WIZARD_STEPS = ["basics", "runtime", "cache", "scale", "operations", "review"] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export type KvCacheTier = "gpu" | "host" | "shared";
export type TopologyKind = "single" | "multi_node" | "pd_distributed" | "pd_colocated";

// Valid storageKVOffload.storage_backend enum values from charts/sglang values.schema.json.
export const SGLANG_STORAGE_BACKENDS = [
  "mooncake",
  "file",
  "hf3fs",
  "nixl",
  "aibrix",
  "seaweedfs",
  "shm",
  "npu_memcache",
  "eic",
  "mori",
  "sim",
  "simm",
  "dynamic",
  "tensorcast",
] as const;

export type SglangStorageBackend = (typeof SGLANG_STORAGE_BACKENDS)[number];

export function isSglangStorageBackend(value: unknown): value is SglangStorageBackend {
  return typeof value === "string" && (SGLANG_STORAGE_BACKENDS as readonly string[]).includes(value);
}

export interface SharedKvConfig {
  backends: SglangStorageBackend[];
  mooncakeMaster: string;
}

// Derive shared KV storage backends actually configured by the site profile, recipe, preset, or explicit YAML edits.
export function configuredSharedKvInfo(ctx: {
  profile?: SiteProfile;
  variant?: Variant;
  preset?: string;
  edits?: Values;
}): SharedKvConfig {
  const found = new Set<SglangStorageBackend>();
  const addIfValid = (val: unknown) => {
    if (isSglangStorageBackend(val)) found.add(val);
  };
  const nonEmptyStr = (val: unknown): string =>
    typeof val === "string" && val.trim() ? val.trim() : "";

  const siteInput = (key: string): string => {
    const row = ctx.profile?.inputs?.find((item) => item.key === key);
    return row === undefined ? "" : String(row.value).trim();
  };
  const preset = ctx.preset ? presetValues(ctx.profile, ctx.preset) : undefined;

  addIfValid(getValuePath(ctx.variant?.values, "storageKVOffload.storage_backend"));
  addIfValid(getValuePath(ctx.profile?.extra, "storageKVOffload.storage_backend"));
  addIfValid(siteInput("storageKVOffload.storage_backend"));
  addIfValid(getValuePath(preset, "storageKVOffload.storage_backend"));
  addIfValid(getValuePath(ctx.edits, "storageKVOffload.storage_backend"));

  const mooncakeMaster =
    nonEmptyStr(getValuePath(ctx.edits, "storageKVOffload.mooncake.master")) ||
    nonEmptyStr(getValuePath(preset, "storageKVOffload.mooncake.master")) ||
    nonEmptyStr(getValuePath(ctx.variant?.values, "storageKVOffload.mooncake.master")) ||
    siteInput("storageKVOffload.mooncake.master") ||
    nonEmptyStr(getValuePath(ctx.profile?.extra, "storageKVOffload.mooncake.master"));

  const variantDeclaresMooncake = Boolean(
    ctx.variant?.inputs?.some((input) => input.key === "storageKVOffload.mooncake.master"),
  );
  if (mooncakeMaster || variantDeclaresMooncake) {
    found.add("mooncake");
  }

  return { backends: [...found], mooncakeMaster };
}

const isRecord = (value: unknown): value is Values =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function getValuePath(values: Values | undefined, path: string): unknown {
  let cursor: unknown = values;
  for (const segment of path.split(".")) {
    if (!isRecord(cursor) || !Object.hasOwn(cursor, segment)) return undefined;
    cursor = cursor[segment];
  }
  return cursor;
}

function setNested(target: Values, path: string, value: unknown): Values {
  const parts = path.split(".");
  const [head, ...rest] = parts;
  if (!rest.length) {
    if (value === undefined) {
      const next = { ...target };
      delete next[head];
      return next;
    }
    return { ...target, [head]: value };
  }
  const child = isRecord(target[head]) ? target[head] : {};
  const updated = setNested(child, rest.join("."), value);
  if (Object.keys(updated).length === 0) {
    const next = { ...target };
    delete next[head];
    return next;
  }
  return { ...target, [head]: updated };
}

// Parse edits safely; invalid YAML falls back to empty map so typed edits are not lost until fixed.
export function safeParseEdits(editsText: string): Values {
  try {
    return parseValues(editsText);
  } catch {
    return {};
  }
}

export function effectiveWizardValues(
  baseValues: Values | undefined,
  editsText: string,
  options?: { profile?: SiteProfile; preset?: string },
): Values {
  let merged: Values = isRecord(baseValues) ? baseValues : {};
  if (isRecord(options?.profile?.extra)) {
    merged = mergeValues(merged, options.profile.extra);
  }
  const preset = options?.preset ? presetValues(options.profile, options.preset) : undefined;
  if (isRecord(preset)) {
    merged = mergeValues(merged, preset);
  }
  return mergeValues(merged, safeParseEdits(editsText));
}

// Applies dotted path updates into the edits YAML string while preserving unrelated keys.
export function patchEditsYaml(editsText: string, patches: Record<string, unknown>): string {
  let current = safeParseEdits(editsText);
  for (const [path, value] of Object.entries(patches)) {
    current = setNested(current, path, value);
  }
  return valuesYaml(current);
}

export function kvCacheTierOf(values: Values): KvCacheTier {
  if (getValuePath(values, "storageKVOffload.enabled") === true) return "shared";
  if (getValuePath(values, "localKVOffload.enabled") === true) return "host";
  return "gpu";
}

export function kvCachePatch(
  tier: KvCacheTier,
  engine: string,
  currentValues?: Values,
  fallbackBackend?: SglangStorageBackend,
): Record<string, unknown> {
  if (tier === "gpu") {
    return {
      "localKVOffload.enabled": false,
      "storageKVOffload.enabled": false,
      "storageKVOffload.storage_backend": undefined,
    };
  }
  if (tier === "host") {
    return {
      "localKVOffload.enabled": true,
      "storageKVOffload.enabled": false,
      "storageKVOffload.storage_backend": undefined,
    };
  }
  if (engine.toLowerCase() === "vllm") {
    return {
      "localKVOffload.enabled": false,
      "storageKVOffload.enabled": false,
      "storageKVOffload.storage_backend": undefined,
    };
  }
  const existingBackend = getValuePath(currentValues, "storageKVOffload.storage_backend");
  return {
    "localKVOffload.enabled": false,
    "storageKVOffload.enabled": true,
    "storageKVOffload.storage_backend": isSglangStorageBackend(existingBackend)
      ? existingBackend
      : (fallbackBackend ?? "mooncake"),
  };
}

export function topologyKindOf(variant?: Pick<ModelVariant, "requires">, pd?: PdInfo): TopologyKind {
  if (pd?.enabled) return pd.colocate ? "pd_colocated" : "pd_distributed";
  const topology = variant?.requires.topology?.toLowerCase() ?? "";
  if (topology.includes("colocat")) return "pd_colocated";
  if (topology.includes("pd") || topology.includes("disagg")) return "pd_distributed";
  if ((variant?.requires.nodes ?? 1) > 1) return "multi_node";
  return "single";
}

export function minimumGraceSeconds(values: Values, engine: string): number {
  const preStop = Boolean(getValuePath(values, "lifecycle.preStop.enabled"));
  const sync = Number(getValuePath(values, "lifecycle.preStop.endpointSyncSeconds") ?? 0);
  const drain = Number(getValuePath(values, "lifecycle.preStop.drainSeconds") ?? 0);
  const reserve = Number(getValuePath(values, "lifecycle.shutdownReserveSeconds") ?? 0);
  const shutdownTimeout = engine.toLowerCase() === "vllm" ? Number(getValuePath(values, "lifecycle.shutdownTimeout") ?? 0) : 0;
  return (preStop ? sync + drain : 0) + reserve + shutdownTimeout;
}

export interface SummaryRow {
  key: string;
  labelKey: string;
  value: string;
}

export interface SummaryContext {
  namespace: string;
  modelName: string;
  variantId: string;
  engine: string;
  chartLabel: string;
  methodLabel: string;
  topologyLabel: string;
  gpuSummary: string;
  replicasLabel: string;
  imageLabel: string;
  cacheEnabled: boolean;
  kvTier: KvCacheTier;
  kvHostBudget: string;
  kvStorageBackend: string;
  scalerEnabled: boolean;
  sloEnabled: boolean;
  ttftMs: string;
  tpotMs: string;
  routeEnabled: boolean;
  routePath: string;
  cartEnabled: boolean;
  recoveryEnabled: boolean;
  hangWatcherEnabled: boolean;
  graceSeconds: string;
  overrideCount: number;
  onLabel: string;
  offLabel: string;
  unsetLabel: string;
  kvTierLabels: Record<KvCacheTier, string>;
}

// Contextual right-rail summary for Steps 2-6; intentionally omits cluster selector.
export function stepSummaryRows(step: WizardStep, ctx: SummaryContext): SummaryRow[] {
  const flag = (on: boolean) => (on ? ctx.onLabel : ctx.offLabel);
  if (step === "runtime") {
    return [
      { key: "engine", labelKey: "wizard.summary.engine", value: ctx.engine || ctx.unsetLabel },
      { key: "chart", labelKey: "wizard.summary.chart", value: ctx.chartLabel || ctx.unsetLabel },
      { key: "topology", labelKey: "wizard.summary.topology", value: ctx.topologyLabel },
      { key: "gpu", labelKey: "wizard.summary.gpu", value: ctx.gpuSummary || ctx.unsetLabel },
      { key: "replicas", labelKey: "wizard.summary.replicas", value: ctx.replicasLabel },
      { key: "image", labelKey: "wizard.summary.image", value: ctx.imageLabel || ctx.unsetLabel },
      { key: "compileCache", labelKey: "wizard.summary.compileCache", value: flag(ctx.cacheEnabled) },
    ];
  }
  if (step === "cache") {
    const rows: SummaryRow[] = [
      { key: "kvTier", labelKey: "wizard.summary.kvTier", value: ctx.kvTierLabels[ctx.kvTier] },
    ];
    if (ctx.kvTier !== "gpu") {
      rows.push({ key: "kvHost", labelKey: "wizard.summary.kvHostBudget", value: ctx.kvHostBudget || ctx.unsetLabel });
    }
    if (ctx.kvTier === "shared") {
      rows.push({ key: "kvBackend", labelKey: "wizard.summary.kvBackend", value: ctx.kvStorageBackend || ctx.unsetLabel });
    }
    return rows;
  }
  if (step === "scale") {
    const rows: SummaryRow[] = [
      { key: "scaler", labelKey: "wizard.summary.scaler", value: flag(ctx.scalerEnabled) },
      { key: "replicas", labelKey: "wizard.summary.replicas", value: ctx.replicasLabel },
      { key: "slo", labelKey: "wizard.summary.slo", value: flag(ctx.sloEnabled) },
    ];
    if (ctx.sloEnabled) {
      rows.push({ key: "ttft", labelKey: "wizard.summary.ttft", value: ctx.ttftMs ? `${ctx.ttftMs} ms` : ctx.unsetLabel });
      rows.push({ key: "tpot", labelKey: "wizard.summary.tpot", value: ctx.tpotMs ? `${ctx.tpotMs} ms` : ctx.unsetLabel });
    }
    return rows;
  }
  if (step === "operations") {
    return [
      { key: "route", labelKey: "wizard.summary.route", value: ctx.routeEnabled ? (ctx.routePath || ctx.onLabel) : ctx.offLabel },
      { key: "cart", labelKey: "wizard.summary.cart", value: flag(ctx.cartEnabled) },
      { key: "recovery", labelKey: "wizard.summary.recovery", value: flag(ctx.recoveryEnabled) },
      { key: "hangWatcher", labelKey: "wizard.summary.hangWatcher", value: flag(ctx.hangWatcherEnabled) },
      { key: "grace", labelKey: "wizard.summary.grace", value: ctx.graceSeconds ? `${ctx.graceSeconds} s` : ctx.unsetLabel },
    ];
  }
  return [
    { key: "namespace", labelKey: "wizard.summary.namespace", value: ctx.namespace || ctx.unsetLabel },
    { key: "model", labelKey: "wizard.summary.model", value: ctx.modelName || ctx.unsetLabel },
    { key: "variant", labelKey: "wizard.summary.variant", value: ctx.variantId || ctx.unsetLabel },
    { key: "chart", labelKey: "wizard.summary.chart", value: ctx.chartLabel || ctx.unsetLabel },
    { key: "method", labelKey: "wizard.summary.method", value: ctx.methodLabel },
    { key: "gpu", labelKey: "wizard.summary.gpu", value: ctx.gpuSummary || ctx.unsetLabel },
    { key: "overrides", labelKey: "wizard.summary.overrides", value: String(ctx.overrideCount) },
  ];
}

export interface PreflightItem {
  key: string;
  step: WizardStep;
  ok: boolean;
  labelKey: string;
  detail: string;
}

export function preflightChecks(ctx: {
  modelName: string;
  variant?: Variant;
  serviceId: string;
  namespace: string;
  form: Form;
  inputs: InputRow[];
  recovery: RecoverySettings;
  messages: {
    modelMissing: string;
    serviceInvalid: string;
    inputsMissing: string;
    recoveryInvalid: string;
    routingInvalid: string;
    ready: string;
  };
}): PreflightItem[] {
  const serviceErr = serviceIdError(ctx.serviceId);
  const inputsOk = inputsAnswered(ctx.inputs, ctx.form.inputs);
  const recoveryErr = recoveryInputError(ctx.recovery);
  const routingOk = !bodySizeInvalid(extraValue(ctx.form, "max_body_size")) && !affinityInvalid(ctx.form.affinity);

  return [
    {
      key: "identity",
      step: !ctx.modelName || !ctx.variant ? "basics" : "runtime",
      ok: Boolean(ctx.modelName && ctx.variant && !serviceErr),
      labelKey: "wizard.preflight.identity",
      detail: !ctx.modelName || !ctx.variant
        ? ctx.messages.modelMissing
        : serviceErr
          ? ctx.messages.serviceInvalid
          : `${ctx.namespace || "default"} / ${ctx.serviceId}`,
    },
    {
      key: "inputs",
      step: "runtime",
      ok: inputsOk,
      labelKey: "wizard.preflight.inputs",
      detail: inputsOk ? ctx.messages.ready : ctx.messages.inputsMissing,
    },
    {
      key: "operations",
      step: "operations",
      ok: !recoveryErr && routingOk,
      labelKey: "wizard.preflight.operations",
      detail: recoveryErr ? ctx.messages.recoveryInvalid : !routingOk ? ctx.messages.routingInvalid : ctx.messages.ready,
    },
  ];
}
