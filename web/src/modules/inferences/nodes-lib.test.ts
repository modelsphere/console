import { describe, expect, it } from "vitest";
import type { Node } from "@swiss/lib/api";
import {
  acceleratorRows,
  acceleratorsOf,
  byInventory,
  conditionTone,
  countByFocus,
  formatMemoryMiB,
  formatTotalMemoryMiB,
  largestFree,
  matchesFocus,
  matchesQuery,
  nodeMeta,
  nodeState,
  nodeTypeBreakdown,
  productsOf,
  taintTone,
  totalMemorySummary,
  totals,
  type ExtendedNode,
} from "@/modules/inferences/nodes-lib";

const node = (over: Partial<ExtendedNode>): ExtendedNode => ({ Name: "n", GPUProduct: "H100", GPUs: 8, Schedulable: true, Ready: true, gpusUsed: 0, gpusFree: 8, ...over });

const nodes: ExtendedNode[] = [
  node({ Name: "a", gpusUsed: 8, gpusFree: 0 }),
  node({ Name: "b", gpusUsed: 2, gpusFree: 6 }),
  node({ Name: "c", Schedulable: false, gpusFree: 8 }),
  node({ Name: "d", GPUs: 0, GPUProduct: "", gpusFree: 0 }),
  node({ Name: "e", GPUProduct: "", GPUResource: "huawei.com/Ascend910", GPUs: 4, gpusFree: 4 }),
];

describe("focus", () => {
  it("counts each bucket, room and full only among placeable GPU nodes", () => {
    expect(countByFocus(nodes, true)).toEqual({ gpu: 4, room: 2, full: 1, unavailable: 1, cpu: 1 });
  });
  it("cannot tell room from full when usage is unknown", () => {
    expect(countByFocus(nodes, false)).toMatchObject({ room: 0, full: 0 });
    expect(matchesFocus(nodes[1]!, "room", false)).toBe(false);
  });
  it("searches names, taints and the pods a node holds", () => {
    expect(matchesQuery(node({ Taints: ["gpu=true:NoSchedule"] }), "NOSCHED")).toBe(true);
    expect(matchesQuery(node({ gpuPods: [{ namespace: "ai", name: "qwen-0", gpus: 1 }] }), "qwen")).toBe(true);
    expect(matchesQuery(node({}), "x")).toBe(false);
  });
});

describe("inventory", () => {
  it("sorts by free GPUs when looking for room", () => {
    expect([...nodes].sort(byInventory("room")).map((n) => n.Name).slice(0, 3)).toEqual(["c", "b", "e"]);
  });
  it("groups GPUs by product, unlabelled ones by resource", () => {
    const p = productsOf(nodes, true);
    expect(p.map((x) => [x.key, x.gpus, x.largest, x.unavailable])).toEqual([
      ["H100", 24, 6, 1],
      ["huawei.com/Ascend910 (unlabelled)", 4, 4, 0],
    ]);
  });
  it("finds the largest room on one schedulable node", () => {
    expect(largestFree(nodes, true)).toEqual({ free: 6, names: ["b"] });
    expect(largestFree(nodes, false)).toEqual({ free: 0, names: [] });
  });
  it("totals free GPUs, and those on schedulable nodes apart", () => {
    expect(totals(nodes)).toEqual({ gpus: 28, used: 10, free: 18, placeableFree: 10, gpuNodes: 4 });
  });
});

describe("multi-card-type heterogeneous nodes", () => {
  const mixed = node({
    Name: "mixed-01",
    GPUs: 6,
    GPUProduct: "NVIDIA-H100-80GB-HBM3",
    GPUResource: "nvidia.com/gpu",
    Labels: {
      "feature.node.kubernetes.io/system-os_release.ID": "ubuntu",
      "feature.node.kubernetes.io/system-os_release.VERSION_ID": "22.04",
      "kubernetes.io/arch": "amd64",
      "nvidia.com/cuda.driver-version.full": "610.43.02",
      "nvidia.com/cuda.runtime-version.full": "13.3",
      "feature.node.kubernetes.io/rdma.available": "true",
    },
    accelerators: [
      { product: "NVIDIA-H100-80GB-HBM3", resource: "nvidia.com/gpu", total: 4, used: 1, free: 3, memoryMiB: 81559 },
      { product: "Ascend-910B4", resource: "huawei.com/Ascend910", total: 2, used: 2, free: 0, memoryMiB: 65536 },
    ],
  });

  it("extracts every card type on a single node and produces one accelerator row per card type", () => {
    const groups = acceleratorsOf(mixed, true);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => [g.vendor, g.product, g.total, g.used, g.free])).toEqual([
      ["NVIDIA", "NVIDIA-H100-80GB-HBM3", 4, 1, 3],
      ["Ascend", "Ascend-910B4", 2, 2, 0],
    ]);

    const rows = acceleratorRows([mixed], true);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => `${r.nodeName}:${r.product}`)).toEqual([
      "mixed-01:NVIDIA-H100-80GB-HBM3",
      "mixed-01:Ascend-910B4",
    ]);
  });

  it("aggregates totals, products, queries, and metadata across heterogeneous card types", () => {
    expect(totals([mixed])).toEqual({ gpus: 6, used: 3, free: 3, placeableFree: 3, gpuNodes: 1 });
    expect(largestFree([mixed], true)).toEqual({ free: 3, names: ["mixed-01"] });
    expect(productsOf([mixed], true).map((p) => [p.key, p.vendor, p.gpus, p.free])).toEqual([
      ["NVIDIA-H100-80GB-HBM3", "NVIDIA", 4, 3],
      ["Ascend-910B4", "Ascend", 2, 0],
    ]);
    expect(matchesQuery(mixed, "ascend-910b4")).toBe(true);
    expect(nodeMeta(mixed)).toEqual({ os: "Ubuntu 22.04", arch: "amd64", driver: "610.43.02", runtime: "CUDA 13.3", rdma: true });
    expect(formatMemoryMiB(81559)).toBe("80 GiB");
    expect(formatTotalMemoryMiB(81920 * 16)).toBe("1.3 TiB");
    expect(nodeTypeBreakdown([mixed, node({ Name: "cpu-1", GPUs: 0, GPUProduct: "" })])).toEqual([
      { label: "Ascend", count: 1 },
      { label: "NVIDIA", count: 1 },
      { label: "CPU", count: 1 },
    ]);
    expect(totalMemorySummary([mixed], true)).toEqual({
      totalMiB: 81559 * 4 + 65536 * 2,
      usedMiB: 81559 * 1 + 65536 * 2,
    });
  });
});

describe("tones", () => {
  it("reads node, condition and taint state", () => {
    expect(nodeState(node({ Ready: false }) as Node).key).toBe("notReady");
    expect(nodeState(node({ Schedulable: false }) as Node).key).toBe("cordoned");
    expect(conditionTone({ Type: "Ready", Status: "False" })).toBe("error");
    expect(conditionTone({ Type: "MemoryPressure", Status: "True" })).toBe("warning");
    expect(taintTone("a=b:NoExecute")).toBe("error");
  });
});
