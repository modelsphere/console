import type { CatalogModel, ModelVariant, Tuning } from "@swiss/lib/api";
import { gpuModels } from "@swiss/lib/gpu";

export interface Kind {
  optimized: boolean;
  baseline: boolean;
}

// Which variant is tuned, and by how much, comes from the model's `tuning`
// (metadata.yaml, by way of the index). A model without it falls back to
// reading variant ids and descriptions, by the rules swiss-catalog's
// hack/build-site.js used before the field existed.
// TODO: delete the fallback (guessKind, upliftOf) once every tuned model in the
// catalog records `tuning`.
function guessKind(v: Pick<ModelVariant, "id" | "description">): Kind {
  const id = v.id.toLowerCase();
  const desc = (v.description ?? "").toLowerCase();
  const optimized = /optimi[sz]ed/.test(id) || /\b(optimi[sz]ed|tuned by)\b/.test(desc);
  // A tuned description says "vs the baseline variant", so only the id or a
  // leading "Baseline" marks a baseline, and optimized wins.
  const baseline = !optimized && (id.includes("baseline") || /^\s*baseline\b/.test(desc));
  return { optimized, baseline };
}

// "+44% on the tuning benchmark vs the baseline variant" -> 44.
function upliftOf(description?: string): number | null {
  const m = description?.match(/([+-]\d+(?:\.\d+)?)\s*%/);
  return m ? Number(m[1]) : null;
}

// A model that records any tuning is read from it alone: mixing in the guess
// would label variants the catalog deliberately left unlabelled.
export function variantKind(v: Pick<ModelVariant, "id" | "description">, tuning?: Tuning[]): Kind {
  if (!tuning?.length) return guessKind(v);
  const optimized = tuning.some((t) => t.optimized.id === v.id);
  return { optimized, baseline: !optimized && tuning.some((t) => t.baseline.id === v.id) };
}

export function formatUplift(pct: number): string {
  return `${pct < 0 ? "" : "+"}${Math.round(pct * 10) / 10}%`;
}

export interface Comparison {
  baseline: string;
  optimized: string;
  uplift: number | null;
  // The tuned variant's version the number was measured on, and whether that
  // is another than the one shown: a variant can move on without re-measuring.
  version: string;
  older: boolean;
  report?: string;
  workloads: { name: string; uplift: number }[];
}

// The pair shown for a model's variants, each at the version shown. A recorded
// pair must name variants listed; among those, one measured on the tuned
// variant's shown version wins, then one whose tuned variant is the default.
export function comparison(
  variants: Pick<ModelVariant, "id" | "version" | "default" | "description">[],
  tuning?: Tuning[],
): Comparison | null {
  const shown = new Map(variants.map((v) => [v.id, v.version]));
  if (tuning?.length) {
    const fits = tuning.filter((t) => shown.has(t.baseline.id) && shown.has(t.optimized.id));
    const def = variants.find((v) => v.default)?.id;
    const t =
      fits.find((t) => t.optimized.version === shown.get(t.optimized.id)) ??
      fits.find((t) => t.optimized.id === def) ??
      fits[0];
    if (!t) return null;
    const current = shown.get(t.optimized.id) ?? "";
    const version = t.optimized.version || current;
    return {
      baseline: t.baseline.id,
      optimized: t.optimized.id,
      uplift: t.uplift ?? null,
      version,
      older: version !== current,
      report: t.report,
      workloads: t.workloads ?? [],
    };
  }
  const base = variants.find((v) => guessKind(v).baseline);
  const tuned = variants.filter((v) => guessKind(v).optimized);
  const opt = tuned.find((v) => v.default) ?? tuned[0];
  if (!base || !opt) return null;
  return {
    baseline: base.id,
    optimized: opt.id,
    uplift: upliftOf(opt.description),
    version: opt.version,
    older: false,
    workloads: [],
  };
}

// What an uplift number means, for tooltips. Workload names are the report's:
// input + output tokens per request.
export const UPLIFT_HELP =
  "Throughput of the tuned variant over its baseline, from the tuning benchmark. " +
  "Workloads are input + output tokens per request, e.g. 50k + 1.5k.";

// The workload the headline number was measured on: the first whose number is
// the headline. Absent when the benchmark recorded no workloads.
export function headlineWorkload(c: Comparison) {
  return c.workloads.find((w) => w.uplift === c.uplift);
}

export function otherWorkloads(c: Comparison) {
  const head = headlineWorkload(c);
  return c.workloads.filter((w) => w !== head);
}

// One result with its workload: "+23.4% at 8k + 1k tokens".
export function workloadLabel(w: { name: string; uplift: number }): string {
  return `${formatUplift(w.uplift)} at ${w.name} tokens`;
}

// Every result in one line: "+58% at 50k + 1.5k tokens, +23.4% at 8k + 1k tokens".
export function workloadSummary(c: Comparison): string {
  return c.workloads.map(workloadLabel).join(", ");
}

// Tag colors. The tags in use get a fixed hue; any other tag gets one picked
// from its name, so a new tag is colored and stays the same color. The same
// table as swiss-catalog's hack/build-site.js.
export const HUES = ["blue", "violet", "teal", "orange", "pink", "amber", "indigo", "green", "cyan", "slate"] as const;
export type Hue = (typeof HUES)[number];

const TAG_HUES: Record<string, Hue> = {
  chat: "blue",
  reasoning: "violet",
  "tool-use": "teal",
  moe: "orange",
  "speculative-decoding": "pink",
  "long-context": "amber",
  "multi-node": "indigo",
  vision: "green",
  fp4: "cyan",
  fallback: "slate",
};

export function tagHue(tag: string): Hue {
  if (TAG_HUES[tag]) return TAG_HUES[tag];
  let h = 0;
  for (const ch of tag) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

// variants[].link is only schema-checked as a URI, which admits javascript:.
export function httpLink(link?: string): string | undefined {
  return link && /^https?:\/\//i.test(link) ? link : undefined;
}

// A tuned variant's perf report, where the catalog's site serves it:
// <site>models/<name>/<report>. The link is built here rather than carried by
// the variant, whose version file is immutable and could not name a page
// published after it. Undefined when the catalog publishes no site.
export function reportLink(site: string | undefined, model: string, report?: string): string | undefined {
  if (!site || !report) return undefined;
  try {
    return httpLink(new URL(`models/${encodeURIComponent(model)}/${encodeURIComponent(report)}`, site).href);
  } catch {
    return undefined;
  }
}

// The version every variant is at, as on a v1 catalog where they share their
// entry's. Undefined when they differ, as v2 variants may.
export function sharedVersion(variants: Pick<ModelVariant, "version">[]): string | undefined {
  const first = variants[0]?.version;
  return first && variants.every((v) => v.version === first) ? first : undefined;
}

// What the page filters, sorts and summarizes on, one per model.
export interface Facets {
  model: CatalogModel;
  // As listed now, default first.
  variants: ModelVariant[];
  // The one version they all share, else undefined.
  version?: string;
  // One per variant, so a summary can count variants per engine.
  engines: string[];
  hardware: string[];
  // Each variant's role, by id.
  kinds: Record<string, Kind>;
  cmp: Comparison | null;
  deprecated: boolean;
  text: string;
}

export function facetsOf(m: CatalogModel): Facets {
  const variants = m.variants
    .slice()
    .sort((a, b) => Number(!!b.default) - Number(!!a.default));
  const hardware = Array.from(new Set(variants.flatMap((v) => gpuModels(v.requires)))).sort();
  const text = [
    m.name,
    m.displayName,
    m.description,
    m.family,
    m.source.hf,
    ...(m.tags ?? []),
    ...variants.flatMap((v) => [v.id, v.engine, v.description]),
    ...hardware,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return {
    model: m,
    variants,
    version: sharedVersion(variants),
    engines: variants.map((v) => v.engine),
    hardware,
    kinds: Object.fromEntries(variants.map((v) => [v.id, variantKind(v, m.tuning)])),
    cmp: comparison(variants, m.tuning),
    deprecated: !!m.deprecated,
    text,
  };
}

export interface Summary {
  models: number;
  deprecated: number;
  variants: number;
  engines: Record<string, number>;
  hardware: Record<string, number>;
  pairs: number;
  median: number | null;
  worst: number | null;
  best: { name: string; pct: number } | null;
}

export function summarize(list: Facets[]): Summary {
  const engines: Record<string, number> = {};
  const hardware: Record<string, number> = {};
  const uplifts: { name: string; pct: number }[] = [];
  let variants = 0;
  let pairs = 0;
  let deprecated = 0;
  for (const f of list) {
    variants += f.variants.length;
    if (f.deprecated) deprecated++;
    if (f.cmp) pairs++;
    if (f.cmp?.uplift != null) uplifts.push({ name: f.model.name, pct: f.cmp.uplift });
    for (const e of f.engines) engines[e] = (engines[e] ?? 0) + 1;
    for (const h of f.hardware) hardware[h] = (hardware[h] ?? 0) + 1;
  }
  uplifts.sort((a, b) => a.pct - b.pct);
  const n = uplifts.length;
  const median =
    n === 0 ? null : n % 2 ? uplifts[(n - 1) / 2].pct : (uplifts[n / 2 - 1].pct + uplifts[n / 2].pct) / 2;
  return {
    models: list.length,
    deprecated,
    variants,
    engines,
    hardware,
    pairs,
    median,
    worst: n ? uplifts[0].pct : null,
    best: n ? uplifts[n - 1] : null,
  };
}

export type SortKey = "name" | "uplift" | "family";

const byName = (a: Facets, b: Facets) => a.model.name.localeCompare(b.model.name);

export const sorters: Record<SortKey, (a: Facets, b: Facets) => number> = {
  name: byName,
  // Highest first; models without a number go last.
  uplift: (a, b) =>
    (b.cmp?.uplift ?? -Infinity) - (a.cmp?.uplift ?? -Infinity) || byName(a, b),
  // Models without a family go last.
  family: (a, b) =>
    Number(!a.model.family) - Number(!b.model.family) ||
    (a.model.family ?? "").localeCompare(b.model.family ?? "") ||
    byName(a, b),
};
