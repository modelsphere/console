import type { GPUPod, Node, NodeCondition } from "@swiss/lib/api";

// Multi-card-type node and accelerator inventory helpers.
// `known` is whether GPU usage was measured: the cluster-wide pod list can be
// refused, and then free and used are unknown rather than zero.

export const FOCUSES = ["all", "gpu", "room", "full", "unavailable", "cpu"] as const;
export type Focus = (typeof FOCUSES)[number];

export interface NodeAcceleratorInput {
  product?: string;
  resource?: string;
  vendor?: string;
  total: number;
  used?: number;
  free?: number;
  memoryMiB?: number;
  driver?: string;
  runtime?: string;
  family?: string;
  pods?: GPUPod[];
}

export type ExtendedNode = Node & {
  Labels?: Record<string, string>;
  // Forward-compatible multi-card-type arrays for backends reporting heterogeneous GPUs on one node.
  accelerators?: NodeAcceleratorInput[];
  gpuGroups?: NodeAcceleratorInput[];
};

export interface NodeAcceleratorGroup {
  id: string;
  vendor: string;
  product: string;
  resource: string;
  unlabelled: boolean;
  total: number;
  used?: number;
  free?: number;
  memoryMiB?: number;
  driver?: string;
  runtime?: string;
  family?: string;
  pods?: GPUPod[];
}

export interface NodeMeta {
  os?: string;
  arch?: string;
  driver?: string;
  runtime?: string;
  rdma: boolean;
}

export interface AcceleratorRow {
  id: string;
  nodeName: string;
  internalIP?: string;
  kubelet?: string;
  ready: boolean;
  schedulable: boolean;
  taints?: string[];
  pods: GPUPod[];
  vendor: string;
  product: string;
  resource: string;
  unlabelled: boolean;
  total: number;
  used?: number;
  free?: number;
  memoryMiB?: number;
  driver?: string;
  runtime?: string;
  family?: string;
}

const OS_NAMES: Record<string, string> = {
  ubuntu: "Ubuntu",
  debian: "Debian",
  centos: "CentOS",
  rhel: "RHEL",
  rocky: "Rocky",
  almalinux: "AlmaLinux",
  openeuler: "openEuler",
  kylin: "Kylin",
  sles: "SLES",
  alpine: "Alpine",
};

export function inferVendor(resource?: string, product?: string): string {
  const r = (resource ?? "").toLowerCase();
  const p = (product ?? "").toLowerCase();
  if (r.includes("nvidia") || p.includes("nvidia") || /\b(h100|h200|h800|a100|a800|l40|l20|a10|rtx|b200|b100)\b/.test(p)) return "NVIDIA";
  if (r.includes("huawei") || r.includes("ascend") || p.includes("ascend") || p.includes("910")) return "Ascend";
  if (r.includes("amd") || p.includes("amd") || /\bmi[0-9]{3}/.test(p)) return "AMD";
  if (r.includes("cambricon") || p.includes("mlu")) return "Cambricon";
  if (r.includes("hygon") || r.includes("dcu") || p.includes("dcu")) return "Hygon";
  if (r.includes("mthreads") || r.includes("musa") || p.includes("mtt")) return "Moore Threads";
  if (r.includes("metax") || p.includes("metax")) return "MetaX";
  if (r.includes("iluvatar") || p.includes("iluvatar")) return "Iluvatar";
  if (r.includes("/")) return r.split("/")[0]!;
  return "Other";
}

function parseIntLabel(labels: Record<string, string> | undefined, key: string): number | undefined {
  const raw = labels?.[key];
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function formatMemoryMiB(mib?: number): string | undefined {
  if (!mib || mib <= 0) return undefined;
  const gib = Math.round(mib / 1024);
  if (gib >= 1) return `${gib} GiB`;
  return `${mib} MiB`;
}

export function formatTotalMemoryMiB(mib?: number): string | undefined {
  if (!mib || mib <= 0) return undefined;
  const gib = mib / 1024;
  if (gib >= 1024) return `${(gib / 1024).toFixed(1)} TiB`;
  if (gib >= 1) return `${Math.round(gib)} GiB`;
  return `${mib} MiB`;
}

export function nodeTypeBreakdown(nodes: ExtendedNode[]): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  let cpuOnly = 0;
  for (const n of nodes) {
    const groups = acceleratorsOf(n, false);
    if (groups.length === 0) {
      cpuOnly += 1;
      continue;
    }
    const vendors = new Set(groups.map((g) => g.vendor));
    for (const v of vendors) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const out = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, count]) => ({ label, count }));
  if (cpuOnly > 0) out.push({ label: "CPU", count: cpuOnly });
  return out;
}

export function totalMemorySummary(nodes: ExtendedNode[], known: boolean): { totalMiB: number; usedMiB: number } {
  let totalMiB = 0;
  let usedMiB = 0;
  for (const n of nodes) {
    for (const g of acceleratorsOf(n, known)) {
      if (!g.memoryMiB) continue;
      totalMiB += g.memoryMiB * g.total;
      if (known && g.used !== undefined) usedMiB += g.memoryMiB * g.used;
    }
  }
  return { totalMiB, usedMiB };
}

export function nodeMeta(node: ExtendedNode): NodeMeta {
  const labels = node.Labels;
  const osId = labels?.["feature.node.kubernetes.io/system-os_release.ID"];
  const osVer = labels?.["feature.node.kubernetes.io/system-os_release.VERSION_ID"];
  const osLabel = osId ? [OS_NAMES[osId.toLowerCase()] ?? osId, osVer].filter(Boolean).join(" ") : labels?.["kubernetes.io/os"];
  const arch = labels?.["kubernetes.io/arch"] ?? labels?.["beta.kubernetes.io/arch"];
  const driver = labels?.["nvidia.com/cuda.driver-version.full"];
  const cuda = labels?.["nvidia.com/cuda.runtime-version.full"];
  const rdma = labels?.["feature.node.kubernetes.io/rdma.available"] === "true" || labels?.["feature.node.kubernetes.io/rdma.capable"] === "true";
  return {
    os: osLabel || undefined,
    arch: arch || undefined,
    driver: driver || undefined,
    runtime: cuda ? `CUDA ${cuda}` : undefined,
    rdma,
  };
}

// A node with GPUs but no product label is grouped by its extended resource.
export function productOf(n: Node): { key: string; resource?: string; unlabelled: boolean } {
  if (n.GPUProduct) return { key: n.GPUProduct, unlabelled: false };
  return { key: n.GPUResource ? `${n.GPUResource} (unlabelled)` : "unlabelled", resource: n.GPUResource, unlabelled: true };
}

/**
 * Returns every accelerator card type advertised on a node.
 * Supports heterogeneous multi-card-type arrays (`accelerators` / `gpuGroups`)
 * while gracefully falling back to single-resource `Node` fields from swissd.
 */
export function acceleratorsOf(node: ExtendedNode, known = true): NodeAcceleratorGroup[] {
  const meta = nodeMeta(node);
  const rawList = node.accelerators?.length ? node.accelerators : node.gpuGroups?.length ? node.gpuGroups : null;

  if (rawList) {
    return rawList
      .filter((entry) => entry.total > 0)
      .map((entry, idx) => {
        const resource = entry.resource ?? "";
        const unlabelled = !entry.product;
        const product = entry.product || (resource ? `${resource} (unlabelled)` : "unlabelled");
        const used = known ? entry.used : undefined;
        const free = known ? (entry.free ?? (used !== undefined ? Math.max(entry.total - used, 0) : undefined)) : undefined;
        return {
          id: `${node.Name}::${resource || idx}::${product}`,
          vendor: entry.vendor || inferVendor(resource, entry.product),
          product,
          resource,
          unlabelled,
          total: entry.total,
          used,
          free,
          memoryMiB: entry.memoryMiB,
          driver: entry.driver ?? meta.driver,
          runtime: entry.runtime ?? meta.runtime,
          family: entry.family,
          pods: entry.pods,
        };
      });
  }

  if (node.GPUs <= 0) return [];

  const p = productOf(node);
  const resource = node.GPUResource ?? "";
  const memoryMiB = parseIntLabel(node.Labels, "nvidia.com/gpu.memory");
  const family = node.Labels?.["nvidia.com/gpu.family"];
  const used = known ? node.gpusUsed : undefined;
  const free = known ? (node.gpusFree ?? (used !== undefined ? Math.max(node.GPUs - used, 0) : undefined)) : undefined;

  return [
    {
      id: `${node.Name}::${resource || "default"}::${p.key}`,
      vendor: inferVendor(resource, node.GPUProduct),
      product: p.key,
      resource,
      unlabelled: p.unlabelled,
      total: node.GPUs,
      used,
      free,
      memoryMiB,
      driver: meta.driver,
      runtime: meta.runtime,
      family,
      pods: node.gpuPods,
    },
  ];
}

export function nodeGpuTotals(node: ExtendedNode, known = true): { total: number; used: number; free: number } {
  const groups = acceleratorsOf(node, known);
  if (groups.length === 0) return { total: 0, used: 0, free: 0 };
  let total = 0;
  let used = 0;
  let free = 0;
  for (const g of groups) {
    total += g.total;
    used += g.used ?? 0;
    free += g.free ?? 0;
  }
  return { total, used, free };
}

export function placeable(n: ExtendedNode): boolean {
  return nodeGpuTotals(n).total > 0 && n.Ready && n.Schedulable;
}

export function matchesFocus(n: ExtendedNode, focus: Focus, known: boolean): boolean {
  const sum = nodeGpuTotals(n, known);
  switch (focus) {
    case "all":
      return true;
    case "gpu":
      return sum.total > 0;
    case "room":
      return known && placeable(n) && sum.free > 0;
    case "full":
      return known && placeable(n) && sum.free === 0;
    case "unavailable":
      return !n.Ready || !n.Schedulable;
    case "cpu":
      return sum.total === 0;
  }
}

export function matchesQuery(n: ExtendedNode, q: string): boolean {
  if (!q) return true;
  const meta = nodeMeta(n);
  const acc = acceleratorsOf(n, false);
  const hay = [
    n.Name,
    n.Kubelet ?? "",
    n.InternalIP ?? "",
    n.ExternalIP ?? "",
    meta.os ?? "",
    meta.arch ?? "",
    meta.driver ?? "",
    meta.runtime ?? "",
    ...acc.flatMap((g) => [g.product, g.vendor, g.resource, g.family ?? ""]),
    ...(n.Taints ?? []),
    ...(n.gpuPods ?? []).flatMap((p) => [p.name, p.namespace]),
  ];
  return hay.join("\n").toLowerCase().includes(q.toLowerCase());
}

export function byInventory(focus: Focus) {
  return (a: ExtendedNode, b: ExtendedNode) => {
    const sa = nodeGpuTotals(a, true);
    const sb = nodeGpuTotals(b, true);
    if (focus === "room") return sb.free - sa.free || a.Name.localeCompare(b.Name);
    return sb.total - sa.total || sb.used - sa.used || a.Name.localeCompare(b.Name);
  };
}

export function countByFocus(nodes: ExtendedNode[], known: boolean): Record<Exclude<Focus, "all">, number> {
  const counts = { gpu: 0, room: 0, full: 0, unavailable: 0, cpu: 0 };
  for (const n of nodes) {
    const sum = nodeGpuTotals(n, known);
    if (sum.total > 0) counts.gpu += 1;
    else counts.cpu += 1;
    if (!n.Ready || !n.Schedulable) counts.unavailable += 1;
    if (known && placeable(n)) {
      if (sum.free > 0) counts.room += 1;
      else counts.full += 1;
    }
  }
  return counts;
}

export interface Product {
  key: string;
  vendor: string;
  resource: string;
  family?: string;
  unlabelled: boolean;
  gpus: number;
  used: number;
  free: number;
  readyGpus: number;
  abnormalGpus: number;
  nodes: number;
  largest: number;
  unavailable: number;
  rdmaNodes: number;
  memoryMiB?: number;
  drivers: string[];
  runtimes: string[];
}

export function productsOf(nodes: ExtendedNode[], known: boolean): Product[] {
  const map = new Map<string, Product>();
  const nodeSets = new Map<string, Set<string>>();
  for (const n of nodes) {
    const meta = nodeMeta(n);
    const acc = acceleratorsOf(n, known);
    for (const g of acc) {
      const agg = map.get(g.product) ?? {
        key: g.product,
        vendor: g.vendor,
        resource: g.resource,
        family: g.family,
        unlabelled: g.unlabelled,
        gpus: 0,
        used: 0,
        free: 0,
        readyGpus: 0,
        abnormalGpus: 0,
        nodes: 0,
        largest: 0,
        unavailable: 0,
        rdmaNodes: 0,
        memoryMiB: g.memoryMiB,
        drivers: [],
        runtimes: [],
      };
      agg.gpus += g.total;
      agg.used += g.used ?? 0;
      agg.free += g.free ?? 0;
      if (n.Ready && n.Schedulable) agg.readyGpus += g.total;
      else agg.abnormalGpus += g.total;
      if (!agg.memoryMiB && g.memoryMiB) agg.memoryMiB = g.memoryMiB;
      if (!agg.family && g.family) agg.family = g.family;
      if (g.driver && !agg.drivers.includes(g.driver)) agg.drivers.push(g.driver);
      if (g.runtime && !agg.runtimes.includes(g.runtime)) agg.runtimes.push(g.runtime);
      const seen = nodeSets.get(g.product) ?? new Set<string>();
      if (!seen.has(n.Name)) {
        seen.add(n.Name);
        nodeSets.set(g.product, seen);
        agg.nodes += 1;
        if (meta.rdma) agg.rdmaNodes += 1;
        if (!n.Ready || !n.Schedulable) agg.unavailable += 1;
      }
      if (known && n.Ready && n.Schedulable && (g.free ?? 0) > agg.largest) {
        agg.largest = g.free ?? 0;
      }
      map.set(g.product, agg);
    }
  }
  return [...map.values()].sort((a, b) => b.gpus - a.gpus || a.key.localeCompare(b.key));
}

export function acceleratorRows(nodes: ExtendedNode[], known: boolean): AcceleratorRow[] {
  const out: AcceleratorRow[] = [];
  for (const n of nodes) {
    const groups = acceleratorsOf(n, known);
    for (const g of groups) {
      out.push({
        id: g.id,
        nodeName: n.Name,
        internalIP: n.InternalIP,
        kubelet: n.Kubelet,
        ready: n.Ready,
        schedulable: n.Schedulable,
        taints: n.Taints,
        pods: g.pods ?? n.gpuPods ?? [],
        vendor: g.vendor,
        product: g.product,
        resource: g.resource,
        unlabelled: g.unlabelled,
        total: g.total,
        used: g.used,
        free: g.free,
        memoryMiB: g.memoryMiB,
        driver: g.driver,
        runtime: g.runtime,
        family: g.family,
      });
    }
  }
  return out.sort((a, b) => b.total - a.total || a.product.localeCompare(b.product) || a.nodeName.localeCompare(b.nodeName));
}

export function matchesAcceleratorQuery(row: AcceleratorRow, q: string): boolean {
  if (!q) return true;
  const hay = [
    row.product,
    row.vendor,
    row.resource,
    row.nodeName,
    row.internalIP ?? "",
    row.driver ?? "",
    row.runtime ?? "",
    row.family ?? "",
    ...row.pods.flatMap((p) => [p.name, p.namespace]),
  ];
  return hay.join("\n").toLowerCase().includes(q.toLowerCase());
}

// The most free GPUs of one card type on one schedulable node: the largest single deploy that fits now.
export function largestFree(nodes: ExtendedNode[], known: boolean): { free: number; names: string[] } {
  if (!known) return { free: 0, names: [] };
  let free = 0;
  let names: string[] = [];
  for (const n of nodes) {
    if (!n.Ready || !n.Schedulable) continue;
    for (const g of acceleratorsOf(n, true)) {
      const f = g.free ?? 0;
      if (f > free) {
        free = f;
        names = [n.Name];
      } else if (f === free && f > 0 && !names.includes(n.Name)) {
        names.push(n.Name);
      }
    }
  }
  return { free, names };
}

export function totals(nodes: ExtendedNode[]) {
  let gpus = 0;
  let used = 0;
  let free = 0;
  let placeableFree = 0;
  let gpuNodes = 0;
  for (const n of nodes) {
    const sum = nodeGpuTotals(n, true);
    if (sum.total === 0) continue;
    gpuNodes += 1;
    gpus += sum.total;
    used += sum.used;
    free += sum.free;
    if (n.Ready && n.Schedulable) placeableFree += sum.free;
  }
  return { gpus, used, free, placeableFree, gpuNodes };
}

export type Tone = "success" | "warning" | "error" | "neutral";

export function nodeState(n: Pick<Node, "Ready" | "Schedulable">): { key: "ready" | "cordoned" | "notReady"; tone: Tone } {
  if (!n.Ready) return { key: "notReady", tone: "error" };
  if (!n.Schedulable) return { key: "cordoned", tone: "warning" };
  return { key: "ready", tone: "success" };
}

export function conditionTone(c: NodeCondition): Tone {
  const problem = c.Type !== "Ready";
  if (c.Status === "True") return problem ? "warning" : "success";
  if (c.Status === "False") return problem ? "neutral" : "error";
  return "neutral";
}

export function taintTone(t: string): Tone {
  if (t.endsWith(":NoExecute")) return "error";
  if (t.endsWith(":NoSchedule")) return "warning";
  return "neutral";
}
