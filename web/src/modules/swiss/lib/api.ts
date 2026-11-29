import { apiPath, hostFetch } from "@swiss/lib/host";

// Types are hand-written and mirrored by a golden-file test in Go, so drift
// fails in CI rather than turning up as an undefined in a browser.

export interface ClusterInfo {
  name: string;
  profile: string;
  profileName?: string;
  // Scheduling defaults from the site profile, shown as form placeholders.
  priorityClassName?: string;
  schedulerName?: string;
  namespace?: string;
  chartRepo?: string;
  // The first catalog's location and ref, for pages that predate the list.
  catalog: string;
  // Which document named the catalogs: "profile" when the site profile lists
  // any, "config" when it falls back to swissd's config file.
  catalogFrom?: string;
  catalogRef?: string;
  // Every catalog a page may select, in the profile's order.
  catalogs?: CatalogInfo[];
  version: string;
  allowDeploy: boolean;
  // The other swissd instances this site knows about, from its profile.
  sites?: Site[];
  warnings?: string[];
  // Absent from a swissd that predates the LLMService backend.
  llmservice?: LLMServiceInfo;
}

// How a release is stored: helm keeps the plan in a ConfigMap beside a release
// swissd installs; llmsvc is an LLMService that llm-operator installs.
export type ApplyWith = "helm" | "llmsvc";

export interface LLMServiceInfo {
  // The CRD is served (discovery, not operator readiness).
  served: boolean;
  // An install may name llmsvc: served, and swissd is not known to lack the grant.
  available?: boolean;
  // The site profile's applyWith, and what an install naming none gets.
  applyWith: ApplyWith;
  newInstalls: ApplyWith;
}

// One selectable catalog. source is its location as a plan records it, which
// is how a release's catalog is found again; ref is empty when it could not be
// read.
export interface CatalogInfo {
  name: string;
  url: string;
  source: string;
  ref?: string;
  // The catalog a page opens in when none is named.
  default?: boolean;
  // The index's schema, else the profile's schemaVersion. Absent when neither
  // says, and from a swissd that predates it.
  schema?: CatalogSchema;
}

// One other swissd, by name and address. The url is where a browser goes; no
// server here ever calls it.
export interface Site {
  name: string;
  url: string;
}

export interface Deployment {
  release: string;
  namespace: string;
  chart?: string;
  status?: string;
  // Missing while a helm release is uninstalling: the release record is already gone.
  revision?: number;
  updated?: string;
  model?: string;
  variant?: string;
  catalogRef?: string;
  // The configured catalog this was deployed from; absent when the site no
  // longer lists it.
  catalog?: string;
  version?: string;
  // "uninstalling" after helm has dropped the release but pods remain, or while
  // an LLMService has a deletionTimestamp. The row leaves the list once they are gone.
  phase?: string;
  drift?: string;
  // The path the entrypoint publishes this release on. Absent when the plan
  // names no route.
  route?: string;
  backend?: ApplyWith;
  uid?: string;
  // An LLMService swiss did not write.
  external?: boolean;
  // An LLMService swiss wrote was edited outside swiss.
  editedInPlace?: boolean;
}

export interface DeploymentsResponse {
  cluster: string;
  catalogRef: string;
  deployments: Deployment[];
  page: number;
  perPage: number;
  // total is every release swiss deployed, counted from a metadata-only list.
  // catalogBehind is only the rows on this page -- knowing it for the rest means
  // reading their plans, which is the cost paging exists to avoid.
  summary: { total: number; catalogBehind: number };
}

export interface Chart {
  name: string;
  version: string;
}

export interface Requires {
  gpus: number;
  // Accelerator brand. Absent means nvidia; it decides the extended resource
  // the pod requests, not just which card matches.
  vendor?: "nvidia" | "ascend" | "cambricon" | "hygon" | "amd";
  nodes?: number;
  topology?: string;
  gpuProduct?: string[];
  rdma?: boolean;
}

export interface Input {
  // kyaml-style path. A field-only key is dotted (storageKVOffload.mooncake.master);
  // a bracket or a bare number selects a list item.
  key: string;
  title: string;
  description?: string;
  // Unset is string.
  type?: "string" | "integer" | "boolean";
  // Matches a whole string answer.
  pattern?: string;
  // The field's placeholder; never a real value.
  example: string | number | boolean;
  // swissd's answer when the site profile has none.
  default?: string | number | boolean;
  // String inputs only. One {value}; the chart stores the filled template.
  patcher?: string;
}

// v1 is the legacy schema: read-only, and still what a catalog with no
// schemaVersion reads. v2 is the one new catalogs publish.
export type CatalogSchema = "v1" | "v2";

// One variant as its catalog lists it now, at its pin: on v2 each variant file
// has its own version and digest, on v1 every variant shares its entry's.
export interface ModelVariant {
  id: string;
  version: string;
  digest: string;
  engine: string;
  default?: boolean;
  description?: string;
  link?: string;
  chart: Chart;
  requires: Requires;
  // v2 only.
  servedName?: string;
  deprecated?: boolean | string;
  replaces?: string;
}

// A variant at a version. Version is absent when the catalog recorded none.
export interface VariantRef {
  id: string;
  version?: string;
}

// A measured result from metadata.yaml: a tuned variant against a baseline,
// each at the version it was measured at. Display only, and not checked by
// swissd -- ids may dangle.
export interface Tuning {
  baseline: VariantRef;
  optimized: VariantRef;
  // The headline: percent gained on the tuning benchmark, 44 meaning +44%.
  uplift?: number;
  // Every workload the benchmark ran, when it ran more than one.
  workloads?: { name: string; uplift: number }[];
  // A file beside metadata.yaml in the catalog, such as an AutoTune report.
  report?: string;
}

// A model as its index lists it now, the same for either schema.
export interface CatalogModel {
  name: string;
  displayName?: string;
  description?: string;
  family?: string;
  tags?: string[];
  // true, or the reason as a string. Existing deploys still resolve it.
  deprecated?: boolean | string;
  source: { hf: string; revision?: string; sizeGiB?: number };
  defaultVariant: string;
  variants: ModelVariant[];
  tuning?: Tuning[];
}

export interface CatalogResponse {
  name: string;
  ref: string;
  source: string;
  schema: CatalogSchema;
  // Where the catalog's own site is published, perf reports included.
  site?: string;
  models: CatalogModel[];
}

// A variant as a deploy composes it, values and image included, at the pin it
// is composed at.
export interface Variant extends Omit<ModelVariant, "servedName" | "deprecated" | "replaces"> {
  servedName: string;
  image?: { repository: string; tag: string; digest?: string };
  // The chart values every deploy must answer.
  inputs?: Input[];
  values?: Record<string, unknown>;
}

export interface ModelResponse {
  ref: string;
  schema: CatalogSchema;
  model: CatalogModel;
  variant: Variant;
  // What the site's template resolves to for this model, so a form can show
  // the real default rather than describe the template.
  localPath?: string;
  pathTemplate?: string;
  // Each variant's image after the site's mirror rewrite, by variant id, so the
  // form can offer that rewrite as a choice.
  imageRepository?: Record<string, string>;
}

// One published version of a variant. Commit, releaseDate and subject are v2's.
export interface CatalogRevision {
  version: string;
  digest: string;
  releaseDate?: string;
  commit?: string;
  subject?: string;
  // The one the index lists now.
  current?: boolean;
}

export interface HistoryResponse {
  ref: string;
  schema: CatalogSchema;
  model: string;
  variant: string;
  revisions: CatalogRevision[];
}

export interface Run {
  id: number;
  namespace: string;
  release: string;
  action: string;
  planHash: string;
  actor?: string;
  changed: boolean;
  error?: string;
  // Only on a single-run fetch: the list omits it, because helmfile output runs
  // to tens of kilobytes a row.
  output?: string;
  // Why it was done, typed by whoever did it. Nothing derives it -- a diff says
  // what changed and only a person can say why.
  note?: string;
  // The revision this left the release at. Absent for an operation that
  // produced none: a failed apply, an uninstall, or a row written before
  // swissd recorded it. A row that has one is a rollback target.
  revision?: number;
  startedAt: string;
  endedAt: string;
}

export interface RunsResponse {
  runs: Run[];
  // False when this swissd has no database. The log is then empty rather than
  // broken -- losing the volume costs the history and nothing else.
  hasStore: boolean;
}

export interface RunFilter {
  namespace?: string;
  release?: string;
  action?: string;
  limit?: number;
}

// Field names are Go's here: cluster.Node predates the json tags the rest of
// the API carries, and renaming them is a server change, not a client one.
export interface RouteAuth {
  header?: string;
  prefix?: string;
  // Names, never the credential: the key lives in the Secret these point at.
  secretRef?: string;
  secretKey?: string;
  headers?: Record<string, string>;
}

// One GPU resource the site's nodes advertise. A vendor's first entry is its
// default resource.
export interface GPUSpec {
  vendor: string;
  resource: string;
  // The node label telling products apart under resource.
  labelKey: string;
  // Label values that also name a product; the product's own name always does.
  products?: { product: string; values?: string[] }[];
}

// Only resource is needed: without labelKey every node with it reads as
// unlabelled, and vendor plays no part in reading nodes.
export type GPUScanRequest = Pick<GPUSpec, "resource"> & Partial<Pick<GPUSpec, "labelKey" | "products">>;

// What one nodes.gpus entry, saved or not, reads on the cluster's nodes.
export interface GPUScan {
  resource: string;
  nodes: number;
  gpus: number;
  // The entry's own products first, even with no node; names: every label
  // value naming the product -- itself, then its values -- with its nodes.
  products: { product: string; nodes: number; gpus: number; names: { name: string; nodes: number; gpus: number }[] }[];
  unlabelled: { nodes: number; gpus: number };
}

export interface Preset {
  description?: string;
  values?: Record<string, unknown>;
}

// One site answer. A list entry, so a key like volumes.[name=x].path is a plain string.
export interface SiteInput {
  key: string;
  value: string | number | boolean;
}

export interface SiteProfile {
  name: string;
  namespace?: string;
  // The catalogs this site deploys from. Set here they win over swissd's config
  // file; empty falls back to it.
  // schemaVersion unset reads v1.
  catalogs?: { name: string; url: string; schemaVersion?: CatalogSchema; default?: boolean }[];
  // The single-catalog spelling from before the list, read as one catalog
  // named "default". The form rewrites it as catalogs.
  catalog?: string;
  chartRepo?: string;
  chartPath?: string;
  registry?: { mirror?: string };
  model: { pathTemplate: string; overrides?: Record<string, string> };
  cache?: { enabled?: boolean; hostPath?: string };
  scaler?: {
    serverAddress?: string;
    sloAddress?: string;
    sloTokenSecret?: string;
    sloTokenKey?: string;
    serverHeaders?: Record<string, string>;
  };
  // swissd's PD slice autoscaler. Unset sync is 60s; unset defer is 600s, and
  // 0 defers indefinitely, so it is not the same as unset.
  pdScale?: { syncPeriodSeconds?: number; deferTimeoutSeconds?: number };
  route?: {
    // modelRoute.enabled for every deploy here, above the catalog. Unset is off.
    enabled?: boolean;
    // The public base URL openresty is served on; a model's URL is
    // <gateway>/<route>. Display only -- no check calls it.
    gateway?: string;
    nginxConfigMap?: string;
    nginxService?: string;
    nginxSelector?: string;
    monitorConfigMap?: string;
    nginxPort?: number;
    auth?: RouteAuth;
  };
  schedule?: { priorityClassName?: string; schedulerName?: string };
  // The site's preferences, beneath the catalog: a variant overrides them.
  // features unset is on (featureOn).
  defaults?: { features?: { cart?: boolean; serviceMonitor?: boolean; sloRequirement?: boolean; scaler?: boolean } };
  // Answers a variant's inputs by key, each key once; strings take pathTemplate's placeholders.
  inputs?: SiteInput[];
  // Named values a deploy may pick one of; the console merges it into the form layer.
  presets?: Record<string, Preset>;
  nodes?: {
    gpusPerNode?: number;
    // Required by swissd; [] is a site without GPUs.
    gpus?: GPUSpec[];
    // Ignored by swissd since nodes.gpus, though still served and saved.
    gpuProductAliases?: Record<string, string[]>;
  };
  sites?: Site[];
  extra?: Record<string, unknown>;
}

export interface ProfileResponse {
  source: string;
  // The profile's name, once one exists. Absent until setup.
  cluster?: string;
  // Absent when the stored document does not parse: there is then nothing
  // swissd can compose against, which is the same state as having no profile.
  profile?: SiteProfile;
  // Why it did not parse, when it did not. The document still comes back, so
  // the line it names can be fixed rather than the profile retyped.
  error?: string;
  // The stored text, which is what the editor edits. The parsed view above is
  // what swissd composes against; editing that would drop every comment.
  yaml?: string;
}

export interface Node {
  Name: string;
  GPUProduct: string;
  GPUResource?: string;
  // Allocatable, not capacity — what a fit check may actually use.
  GPUs: number;
  Schedulable: boolean;
  Ready: boolean;
  Kubelet?: string;
  InternalIP?: string;
  ExternalIP?: string;
  Taints?: string[];
  Conditions?: NodeCondition[];
  // Absent when the cluster-wide pod list was refused: unknown, not zero.
  gpusUsed?: number;
  gpusFree?: number;
  gpuPods?: GPUPod[];
}

// Status is True, False, or Unknown, as the kubelet reported it.
export interface NodeCondition {
  Type: string;
  Status: string;
  Reason?: string;
  Message?: string;
}

export interface GPUPod {
  namespace: string;
  name: string;
  gpus: number;
}

export interface NodesResponse {
  cluster: string;
  nodes: Node[];
  summary: { nodes: number; gpus: number; gpusUsed: number };
  // Set when GPU usage could not be computed — rbac.nodeGPUUsage is off, or
  // the cluster-wide pod list was refused.
  usageError?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// onUnauthorized is registered by the session gate. A 401 from any call means
// the login ended while the page was open -- the token expired, or the password
// was changed -- and the whole app should go back to the login rather than each
// page rendering its own "not logged in" error.
let unauthorized: (() => void) | null = null;
export function onUnauthorized(f: (() => void) | null) {
  unauthorized = f;
}

async function fail(res: Response): Promise<never> {
  let msg = res.statusText;
  try {
    msg = (await res.json()).error ?? msg;
  } catch {
    // Body was not the JSON error envelope; the status line is all we have.
  }
  if (res.status === 401) unauthorized?.();
  throw new ApiError(msg, res.status);
}

// A query string from the set values only.
function query(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return q.size ? `?${q}` : "";
}

async function get<T>(path: string): Promise<T> {
  const res = await hostFetch(apiPath(path), { headers: { Accept: "application/json" } });
  if (!res.ok) return fail(res);
  return res.json() as Promise<T>;
}

export interface Session {
  authenticated: boolean;
  user?: string;
  expiresAt?: string;
  // Absent until authenticated: whether the site profile is stored and parses,
  // so swissd can compose against it.
  initialized?: boolean;
  // Whether setup has run: a profile is stored, parsing or not. False only when
  // swissd found none, which is the one state the setup page is for. Absent
  // from a swissd older than the field.
  setUp?: boolean;
  // This swissd runs with no login at all.
  authDisabled?: boolean;
}

export const api = {
  // Asked before anything renders: whether this browser is logged in, and
  // whether the site has been set up. 200 either way -- "not logged in" is the
  // expected first answer, and an error status for the normal case makes every
  // other 401 harder to read.
  session: () => get<Session>("/api/session"),
  login: (username: string, password: string) =>
    post<Session & { token: string }>("/api/login", { username, password }),
  logout: () => post<{ ok: boolean }>("/api/logout", {}),
  cluster: () => get<ClusterInfo>("/api/cluster"),
  sites: () => get<{ self: string; sites?: Site[] }>("/api/sites"),
  deployments: (page = 1, perPage = 25) =>
    get<DeploymentsResponse>(`/api/deployments?page=${page}&perPage=${perPage}`),
  // A catalog is named whenever several are configured; with one, the name
  // may be left out.
  catalog: (catalog?: string) =>
    get<CatalogResponse>("/api/catalog" + (catalog ? `?catalog=${encodeURIComponent(catalog)}` : "")),
  // A model and one variant of it resolved: the default unless one is named,
  // at its current version unless one is named.
  model: (name: string, opts: { catalog?: string; variant?: string; version?: string } = {}) =>
    get<ModelResponse>(`/api/catalog/${encodeURIComponent(name)}` + query(opts)),
  // A variant's published versions, newest first; the default's unless one is named.
  history: (name: string, opts: { catalog?: string; variant?: string } = {}) =>
    get<HistoryResponse>(`/api/catalog/${encodeURIComponent(name)}/history` + query(opts)),
  // The chart versions a variant's chart.version allows, newest first. A pinned
  // variant has its one; a range lists the chart repository, which can fail.
  chartVersions: (name: string, opts: { catalog?: string; version?: string; variant?: string }) =>
    get<ChartVersions>(`/api/catalog/${encodeURIComponent(name)}/chart-versions` + query(opts)),
  nodes: () => get<NodesResponse>("/api/nodes"),
  // Lists every node: call it on request, never on a timer.
  scanNodeGPUs: (g: GPUScanRequest) => post<GPUScan>("/api/nodes/gpus", g),
  profile: () => get<ProfileResponse>("/api/profile"),
  runs: (f: RunFilter = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) q.set(k, String(v));
    return get<RunsResponse>("/api/runs" + (q.size ? `?${q}` : ""));
  },
  run: (id: number) => get<Run>(`/api/runs/${id}`),
  status: (ns: string, release: string) =>
    get<ReleaseStatus>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/status`,
    ),
  // The ModelRoute, LLMScaler and LLMSLORequirement the release rendered, read
  // live. Each one reports on its own: a CRD swissd may not read is an error on
  // that object, not on the page.
  objects: (ns: string, release: string) =>
    get<ReleaseObjects>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/objects`,
    ),
  autoscaling: (ns: string, release: string) =>
    get<AutoscaleState>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/autoscaling`,
    ),
  revisions: (ns: string, release: string) =>
    get<RevisionsResponse>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/revisions`,
    ),
  // What helm holds for a revision, as two documents: everything it merged, and
  // only what was supplied. The plan beside the release says what swiss
  // composed; these say what helm was given.
  revisionValues: (ns: string, release: string, revision: number) =>
    get<RevisionValues>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/revisions/${revision}/values`,
    ),
  // The plan a revision was applied from, read from its archive. What the
  // rollback page shows: the settings that would come back, which are not what
  // recomposing that version against today's catalog would produce.
  revisionPlan: (ns: string, release: string, revision: number) =>
    get<Plan>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/revisions/${revision}/plan`,
    ),
  releasePlan: (namespace: string, release: string) =>
    get<Plan>(
      `/api/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(release)}/plan`,
    ),
  // The profile a site that has none starts from. Served rather than kept in
  // the app: the default and the thing that validates it are one definition.
  profileTemplate: () => get<ProfileResponse>("/api/profile/template"),
  // One of the two shapes, never both: the form sends the parsed profile and
  // swissd renders the document; the text editor sends it as typed, comments
  // and all.
  saveProfile: (body: { profile: SiteProfile } | { yaml: string }) =>
    put<ProfileResponse>("/api/profile", body),
};

export interface ChartVersions {
  chart: string;
  range: string;
  variant: string;
  versions: string[];
}

export interface Plan {
  apiVersion: string;
  release: { name: string; namespace: string };
  source: {
    catalog?: string;
    // The site's name for that catalog. Absent from plans written before sites
    // listed several catalogs, and from the CLI's.
    catalogName?: string;
    ref?: string;
    model: string;
    // Model identity across catalogs. Absent from plans written before it was recorded.
    hf?: string;
    version?: string;
    digest?: string;
    variant: string;
    // "v2" when composed from a v2 catalog, whose version and digest pin one
    // variant file. Absent on v1.
    schema?: CatalogSchema;
  };
  chart: { name: string; version: string; repo?: string; path?: string };
  engine: string;
  profile: string;
  // The override documents a release is applied through, one per layer, each
  // exactly as that layer wrote it. Merged in order, last writer wins. There is
  // no separate copy of the form's or the editor's input -- those are two of
  // these documents, and reading them from anywhere else is how an upgrade
  // silently seeds an empty form.
  layers: Record<string, Record<string, unknown>>;
  helmfile?: string;
  hash: string;
  // What compose accepted but a person should see, such as a forced GPU product.
  warnings?: string[];
  // Client-owned annotations swiss stores beside the plan. Omitted when empty.
  // On an upgrade, leaving the field out keeps the previous ones; {} clears them.
  additionalAnnotations?: Record<string, string>;
}

export interface DiffResult {
  planHash: string;
  changed: boolean;
  output: string;
  revision: number;
  // metadata.generation of an LLMService. Send as expectRevision. revision on
  // an LLMService stays the last successful helm revision and is not this
  // number. Absent on helm. Annotation-only changes do not bump it, so they
  // stay outside the lock.
  generation?: number;
  exists: boolean;
}

export interface ApplyResult {
  planHash: string;
  release: string;
  revision: number;
  output: string;
  status: string;
  statusError?: string;
}

export interface PlanRequest {
  // The configured catalog to compose from. An upgrade naming none stays on its
  // own; naming another moves it there, if the model there is the same one.
  catalog?: string;
  model?: string;
  fromRelease?: string;
  version?: string;
  variant?: string;
  release?: string;
  namespace?: string;
  serviceId?: string;
  localPath?: string;
  gpuProducts?: string[];
  // Accepts gpuProducts the variant does not list, provided each is on this
  // cluster under the variant's vendor. The plan then carries a warning.
  forceGpuProducts?: boolean;
  // The resource picked among the vendor's; empty lets swissd pick.
  gpuResource?: string;
  overrides?: Record<string, unknown>;
  overridesYAML?: string;
  editsYAML?: string;

  /**
   * @deprecated
   * Composed into the plan as helmfile's createNamespace. Deprecated for
   * applyFlags.createNamespace on the install, and sent beside it: a swissd
   * older than applyFlags reads only this.
   */
  createNamespace?: boolean;
  // Must fall in the variant's chart.version. Empty keeps a running release's
  // chart while in range, else takes the newest.
  chartVersion?: string;
  // See Plan.additionalAnnotations. On an upgrade, omit to keep, {} to clear.
  additionalAnnotations?: Record<string, string>;
}

// Choices for one diff, install or apply. swissd never stores them, so an
// upgrade that needs one asks again. An endpoint takes the ones that mean
// something to it: createNamespace only on an install, forceConflicts not on a
// diff.
export interface ApplyFlags {
  // helm skips the chart's values.schema.json.
  skipSchemaValidation?: boolean;
  // Take the fields a hand kubectl edit left another manager owning. Sent, it
  // overrides the apply's deprecated forceConflicts.
  forceConflicts?: boolean;
  // The install creates the release's namespace.
  createNamespace?: boolean;
}

export interface Pod {
  name: string;
  phase: string;
  ready: boolean;
  restarts: number;
  node?: string;
  message?: string;
  ageSeconds: number;
}

export interface PlanStatus {
  phase: string;
  action?: string;
  revision?: number;
  startedAt?: string;
  updatedAt?: string;
  error?: string;
  // Kept beside the release as well as in the audit log, so the reason for the
  // last change outlives the database it was also written to.
  note?: string;
}

export interface ReleaseStatus {
  release: string;
  namespace: string;
  exists: boolean;
  revision: number;
  // metadata.generation of an LLMService. Send as expectRevision when the diff
  // omitted generation. Absent on helm. revision on an LLMService is the last
  // successful helm revision and is not this lock.
  generation?: number;
  helmStatus?: string;
  pods: Pod[];
  ready: number;
  total: number;
  route?: string;
  // That route on the site's gateway, when the profile names one.
  url?: string;
  // What the engine advertises — servedName, not the catalog id.
  model?: string;
  // How the entrypoint expects a key. Never the key itself. authPrefix is "" on
  // a custom header that carries the key bare, so it is always present.
  authHeader?: string;
  authPrefix?: string;
  warning?: string;
  // The catalog republished this release's version and variant under a new
  // entry digest. A warning: upgrade is still allowed. Absent from the list.
  drift?: string;
  // Written beside the release on every apply. The only thing that can say an
  // apply was started and never finished -- helm reports the last one that did.
  planStatus?: PlanStatus;
  // Set when swiss manages the release; it never changes after install.
  backend?: ApplyWith;
  // An LLMService swiss did not write.
  external?: boolean;
  // An LLMService swiss wrote was edited outside swiss.
  editedInPlace?: boolean;
  // Present on the llmsvc backend. phase is "uninstalling" while the LLMService
  // has a deletionTimestamp. Absent on helm and on an older swissd.
  llmservice?: { phase?: string };
}

export interface ObjectRef {
  apiVersion: string;
  kind: string;
  namespace: string;
  name: string;
}

export interface Condition {
  type: string;
  status: "True" | "False" | "Unknown";
  reason?: string;
  message?: string;
  lastTransitionTime?: string;
  observedGeneration?: number;
}

export interface LiveObject<Spec = Record<string, unknown>, Status = Record<string, unknown>> {
  generation?: number;
  created?: string;
  spec?: Spec;
  status?: Status;
}

// Exactly one of live, missing and error says what reading the object found.
export interface ObjectResult {
  ref: ObjectRef;
  live?: LiveObject;
  missing?: boolean;
  error?: string;
}

export interface ReleaseObjects {
  objects: ObjectResult[];
}

// swissd's PD slice autoscaler, its last pass for one release. Temporary: PD
// mode only, and the endpoint is due to be removed.
export interface AutoscaleState {
  namespace: string;
  release: string;
  // The plan is disaggregated and its form SLO is on.
  enabled: boolean;
  // DisaggregatedSet slices the loop saw.
  current: number;
  // The decision's slices, as given. Absent on a hold.
  want?: number;
  // decision-gen's slice count.
  decision?: number;
  noDecision?: boolean;
  // Absent until this swissd has evaluated the release.
  outcome?: "scaled-up" | "scaled-down" | "unchanged" | "no-decision" | "held" | "error";
  hold?: string;
  error?: string;
  lastEvaluated?: string;
  lastScaled?: string;
  // Engines per slice, when decision-gen's row carries shape.pd. want is absent on a hold.
  pd?: { current?: AutoscaleEngines; want?: AutoscaleEngines; decision?: AutoscaleEngines };
}

export interface AutoscaleEngines {
  prefill: number;
  decode: number;
}

// routing.modelsphere.dev ModelRoute: autoconfig keeps openresty's peers and
// CART's workers in step with the backends it discovers.
export interface ModelRoutePeer {
  use: "cart" | "backend" | "backend-svc";
  priority?: number;
  maxConcurrency?: number;
  maxConcurrencyFromBackend?: boolean;
  probePath?: string;
}

export interface ModelRouteSpec {
  modelType?: "llm" | "video";
  discovery?: { service?: string; selector?: string; port?: number; includeNotReady?: boolean };
  nginx?: {
    route?: string;
    outputConfigMap?: string;
    service?: string;
    selector?: string;
    peers?: ModelRoutePeer[];
    values?: Record<string, string>;
  };
  cart?: {
    service?: string;
    selector?: string;
    port?: number;
    outputConfigMap?: string;
    outputKey?: string;
    maxLoad?: number;
  };
  monitor?: { outputConfigMap?: string; model?: string; gpuType?: string };
  slo?: { name?: string };
}

export interface ModelRouteStatus {
  ready?: boolean;
  backends?: number;
  cartPeers?: number;
  lastSyncTime?: string;
  observedGeneration?: number;
  conditions?: Condition[];
  orphanRouteKeys?: string[];
}

// autoscaling.modelsphere.dev LLMScaler: the replica count, from PromQL
// (Prometheus) or a decision server (Custom).
export interface LLMScalerSpec {
  targetRef?: { apiVersion?: string; kind?: string; name?: string };
  metricProvider?: "Prometheus" | "Custom";
  serverAddress?: string;
  minReplicas?: number;
  maxReplicas?: number;
  metrics?: { name?: string; query: string; target: string }[];
  customProvider?: { serviceId?: string; path?: string; namespace?: string };
  scaleDown?: {
    behavior?: string;
    stabilizationWindowSeconds?: number;
    maxStepReplicas?: number;
    deletionCostQuery?: string;
  };
  syncPeriodSeconds?: number;
  preemption?: { enable?: boolean; priorityClass?: string };
}

export interface LLMScalerStatus {
  currentReplicas?: number;
  desiredReplicas?: number;
  conditions?: Condition[];
}

// inference.modelsphere.dev LLMSLORequirement, as applied. The SLO card edits
// it through slo-api; this is the object itself.
export interface SLORange {
  contextLengthRangeLow: number;
  contextLengthRangeHigh?: number;
  metrics: SLOMetric[];
}

export interface SLOObjective {
  default?: { metrics?: SLOMetric[] };
  ranges?: SLORange[];
}

export interface LLMSLORequirementSpec {
  serviceId: string;
  priority?: number;
  minimumDeployment?: { type?: string; value?: number };
  maximumDeployment?: { type?: string; value?: number };
  ttft?: SLOObjective;
  otps?: SLOObjective;
}

// The wire format a check speaks. The values are the server's; the labels the
// page shows them under name the protocol, not the verb.
export type InferenceApi = "chat" | "completions" | "messages";

// The entrypoint may need a credential. The site profile can name one (a Secret
// it points at), and these override it per call — which is what lets an operator
// test a key before it is written into the cluster. Never stored by the browser.
export interface EntrypointAuth {
  apiKey?: string;
  headers?: Record<string, string>;
}

export interface ChatRequest extends EntrypointAuth {
  api?: InferenceApi;
  prompt?: string;
  model?: string;
  maxTokens?: number;
}

export interface ChatResult {
  url: string;
  api: InferenceApi;
  model?: string;
  ok: boolean;
  status?: number;
  latencyMs: number;
  reply?: string;
  // Where a reasoning model puts its output, and all there is of it when the
  // token budget ran out before the answer.
  reasoning?: string;
  finishReason?: string;
  error?: string;
  body?: string;
  // Header names only, never values: enough to tell "no key was sent" from
  // "the key was wrong".
  sentHeaders?: string[];
  // The request the server made, as a runnable line. The key is a shell
  // variable in it, never the value.
  curl?: string;
}

export interface Revision {
  revision: number;
  model?: string;
  version?: string;
  variant?: string;
  // "name-version", the way helm names a chart. Two revisions of one model
  // version can differ only by this.
  chart?: string;
  planHash?: string;
  // The live one, which is the workspace rather than an archive.
  current?: boolean;
}

// `helm get values --all` for one revision, as the yaml helm prints.
export interface RevisionValues {
  namespace: string;
  release: string;
  revision: number;
  // What the release was rendered from: supplied values with the chart's own
  // defaults merged in, as helm printed it.
  all: string;
  // Only what somebody supplied. A key here is one a person chose; a key only in
  // `all` came from the chart and moves when the chart does.
  supplied: string;
  // Set when the supplied read failed on its own. The merged one is the read
  // that has to work, so this costs a tab rather than the response.
  suppliedError?: string;
}

export interface RevisionsResponse {
  release: string;
  namespace: string;
  revisions: Revision[];
}

export interface RevisionDiff extends DiffResult {
  toRevision: number;
}

export interface UninstallResult {
  release: string;
  namespace: string;
  output: string;
  planError?: string;
}

export interface ProbeResult {
  url: string;
  ok: boolean;
  status?: number;
  latencyMs: number;
  models?: string[];
  error?: string;
  body?: string;
  sentHeaders?: string[];
  curl?: string;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await hostFetch(apiPath(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) return fail(res);
  return res.json() as Promise<T>;
}

async function put<T>(path: string, body: unknown): Promise<T> {
  const res = await hostFetch(apiPath(path), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) return fail(res);
  return res.json() as Promise<T>;
}

async function del<T>(path: string): Promise<T> {
  const res = await hostFetch(apiPath(path), { method: "DELETE", headers: { Accept: "application/json" } });
  if (!res.ok) return fail(res);
  return res.json() as Promise<T>;
}

// What an install hands helm, as YAML: the chart's values.yaml verbatim, and
// swiss's layers merged over it, a null deleting that default.
export interface HelmValues {
  defaults: string;
  overrides: string;
}

// The concurrency token a diff hands back. Both backends send expectRevision.
// Helm's number is the diff revision. An LLMService's number is generation
// (metadata.generation), never the last-success revision. Annotation-only
// changes do not bump metadata.generation, so they stay outside this lock.
export interface ConcurrencyLock {
  expectRevision?: number;
}

// llmsvc when the backend says so, or when the diff carried a generation.
// Annotation-only changes do not bump metadata.generation, so they stay
// outside this lock on purpose: there is no second token for them.
export function concurrencyLock(opts: {
  backend?: string;
  diff?: { revision?: number; generation?: number | null } | null;
  live?: { revision?: number; generation?: number | null } | null;
  rollback?: boolean;
}): ConcurrencyLock {
  const llmsvc = opts.backend === "llmsvc" || opts.diff?.generation != null;
  if (llmsvc) {
    const generation = opts.diff?.generation ?? opts.live?.generation;
    return generation == null ? {} : { expectRevision: generation };
  }
  if (opts.rollback) return { expectRevision: opts.diff?.revision ?? opts.live?.revision ?? 0 };
  if (opts.diff?.revision == null) return {};
  return { expectRevision: opts.diff.revision };
}

export const deployApi = {
  plan: (req: PlanRequest) => post<Plan>("/api/plans", req),
  // v2 compose's dry run: nothing is stored.
  helmValues: (req: PlanRequest) =>
    post<{ helmValues: HelmValues }>("/api/v2/compose?dryRun=true&dumpHelmValues=true", req).then((r) => r.helmValues),
  diff: (req: (PlanRequest | { planHash: string }) & { applyFlags?: ApplyFlags }) => post<DiffResult>("/api/diff", req),
  // lock is the token the dry run carried back. Both backends send
  // expectRevision. Helm's is the diff revision. An LLMService's is
  // generation. Left out when there is no token; the server reads a missing
  // token as asserting nothing.
  // forceConflicts defaults to applyFlags.forceConflicts, for a swissd older than applyFlags.
  apply: (planHash: string, lock?: ConcurrencyLock, note?: string, applyFlags?: ApplyFlags, /** @deprecated applyFlags.forceConflicts */ forceConflicts = applyFlags?.forceConflicts) =>
    post<ApplyResult>("/api/apply", { planHash, expectRevision: lock?.expectRevision, note, forceConflicts, applyFlags }),
  install: (planHash: string, note?: string, applyWith?: ApplyWith, applyFlags?: ApplyFlags) =>
    post<ApplyResult>("/api/install", { planHash, note, applyWith, applyFlags }),
  probe: (ns: string, release: string, auth: EntrypointAuth = {}) =>
    post<ProbeResult>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/probe`,
      auth,
    ),
  // A real inference request. /v1/models proves the route resolves; this proves
  // the model can generate a token, which is not the same question.
  chat: (ns: string, release: string, req: ChatRequest = {}) =>
    post<ChatResult>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/chat`,
      req,
    ),
  // Optional, like every diff here. It carries back revision and, on an
  // LLMService, generation. The lock sent later is expectRevision from one
  // of those, depending on the backend.
  diffRevision: (ns: string, release: string, toRevision: number, applyFlags?: ApplyFlags) =>
    post<RevisionDiff>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/revisions/${toRevision}/diff`,
      { applyFlags },
    ),
  // The token the preview carried back. Both backends send expectRevision.
  // Helm's is the helm revision. An LLMService's is generation, not the
  // last-success revision. toRevision stays the history revision. A rollback
  // runs when something is already wrong, which is when a second operator is
  // most likely to be acting on the same release, so it refuses rather than
  // overwriting theirs.
  rollback: (
    ns: string,
    release: string,
    toRevision: number,
    lock: ConcurrencyLock,
    note?: string,
    applyFlags?: ApplyFlags,
  ) =>
    post<ApplyResult>(
      `/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/rollback`,
      { toRevision, expectRevision: lock.expectRevision, note, applyFlags },
    ),
  uninstall: (ns: string, release: string) =>
    del<UninstallResult>(`/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}`),
  slo: (ns: string, release: string) =>
    get<SLOConfig>(`/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/slo`),
  saveSLO: (ns: string, release: string, body: SLOEdit) =>
    put<SLOConfig>(`/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/slo`, body),
  resetSLO: (ns: string, release: string) =>
    del<SLOConfig>(`/api/releases/${encodeURIComponent(ns)}/${encodeURIComponent(release)}/slo`),
};

// One coverage row. TTFT thresholds are seconds; OTPS thresholds are tok/s.
export interface SLOMetric {
  type: string;
  threshold: number;
}

export interface SLOSection {
  default?: { metrics?: SLOMetric[] };
  ranges?: unknown[];
}

export interface SLOBound {
  type: string;
  value: number;
}

// What swissd returns for /slo: slo-api's own shape, plus `found`, plus the
// CRD integer swissd derives from highPriority. The installed CR is often only
// a service id and a minimum replica count, which arrives here as highPriority
// false and minimumDeployment, with no ttft or otps.
export interface SLOConfig {
  found: boolean;
  route?: string;
  // CRD field, 0..10, but slo-api only ever stores 10 or 0, so this is
  // derived from highPriority and never lands in between.
  priority?: number;
  highPriority?: boolean;
  minimumDeployment?: SLOBound;
  maximumDeployment?: SLOBound;
  ttft?: SLOSection;
  otps?: SLOSection;
}

// A save merges: fields left out keep their stored value, and only a reset
// clears them. swissd accepts either priority or highPriority and sends the
// SLO server the boolean; a priority of 1..9 is refused rather than flattened.
export interface SLOEdit {
  route?: string;
  highPriority?: boolean;
  priority?: number;
  minimumDeployment?: SLOBound;
  maximumDeployment?: SLOBound;
  ttft?: SLOSection;
  otps?: SLOSection;
}
