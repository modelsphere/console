import { describe, expect, it } from "vitest";
import { EMPTY } from "./deployment-settings";
import {
  configuredSharedKvInfo,
  effectiveWizardValues,
  kvCachePatch,
  kvCacheTierOf,
  minimumGraceSeconds,
  patchEditsYaml,
  preflightChecks,
  stepSummaryRows,
  topologyKindOf,
} from "./inference-wizard-lib";
import { parseValues } from "./override-yaml";

describe("inference-wizard-lib", () => {
  it("patches nested YAML keys without dropping unrelated overrides", () => {
    const start = "customKey: keep\nlocalKVOffload:\n  enabled: false\n";
    const updated = patchEditsYaml(start, {
      "localKVOffload.enabled": true,
      "localKVOffload.hicache.size": 128,
    });
    const parsed = parseValues(updated);
    expect(parsed.customKey).toBe("keep");
    expect((parsed.localKVOffload as Record<string, unknown>).enabled).toBe(true);
    expect(((parsed.localKVOffload as Record<string, unknown>).hicache as Record<string, unknown>).size).toBe(128);

    const cleared = patchEditsYaml(updated, { "localKVOffload.hicache.size": undefined });
    const parsedCleared = parseValues(cleared);
    expect(parsedCleared.customKey).toBe("keep");
    expect((parsedCleared.localKVOffload as Record<string, unknown>).hicache).toBeUndefined();
  });

  it("derives KV cache tiers and enforces vLLM shared-storage exclusion", () => {
    const base = { localKVOffload: { enabled: false }, storageKVOffload: { enabled: false } };
    expect(kvCacheTierOf(base)).toBe("gpu");

    const hostEdits = patchEditsYaml("", kvCachePatch("host", "sglang"));
    expect(kvCacheTierOf(effectiveWizardValues(base, hostEdits))).toBe("host");

    const sharedSglang = patchEditsYaml(hostEdits, kvCachePatch("shared", "sglang"));
    const sharedMerged = effectiveWizardValues(base, sharedSglang);
    expect(kvCacheTierOf(sharedMerged)).toBe("shared");
    expect((sharedMerged.storageKVOffload as Record<string, unknown>).storage_backend).toBe("mooncake");

    const backToGpu = patchEditsYaml(sharedSglang, kvCachePatch("gpu", "sglang"));
    expect((parseValues(backToGpu).storageKVOffload as Record<string, unknown>).storage_backend).toBeUndefined();

    const sharedVllm = patchEditsYaml("", kvCachePatch("shared", "vllm"));
    expect(kvCacheTierOf(effectiveWizardValues(base, sharedVllm))).toBe("gpu");
  });

  it("merges site extra and selected preset layers before explicit edits", () => {
    const profile = {
      name: "site",
      model: { pathTemplate: "/models/{{name}}" },
      extra: { localKVOffload: { enabled: false, hicache: { size: 32 } } },
      presets: {
        "host-kv": {
          values: {
            localKVOffload: { enabled: true, hicache: { size: 128 } },
            storageKVOffload: { storage_backend: "mooncake" },
          },
        },
      },
    };
    const fromPreset = effectiveWizardValues({ localKVOffload: { enabled: false } }, "", { profile, preset: "host-kv" });
    expect(kvCacheTierOf(fromPreset)).toBe("host");
    expect((fromPreset.localKVOffload as { hicache?: { size?: number } }).hicache?.size).toBe(128);
    expect(configuredSharedKvInfo({ profile, preset: "host-kv" }).backends).toEqual(["mooncake"]);

    const overridden = effectiveWizardValues({ localKVOffload: { enabled: false } }, "localKVOffload:\n  enabled: false\n", {
      profile,
      preset: "host-kv",
    });
    expect(kvCacheTierOf(overridden)).toBe("gpu");
  });

  it("exposes shared KV backends only when configured in site profile, recipe, or edits", () => {
    expect(configuredSharedKvInfo({}).backends).toEqual([]);
    expect(
      configuredSharedKvInfo({
        profile: {
          name: "site",
          model: { pathTemplate: "/models/{{name}}" },
          inputs: [{ key: "storageKVOffload.mooncake.master", value: "mooncake-master.svc:50051" }],
        },
      }),
    ).toEqual({ backends: ["mooncake"], mooncakeMaster: "mooncake-master.svc:50051" });
    expect(
      configuredSharedKvInfo({
        edits: { storageKVOffload: { storage_backend: "hf3fs" } },
      }).backends,
    ).toEqual(["hf3fs"]);
  });

  it("detects topology kind from PD state and variant requirements", () => {
    expect(topologyKindOf({ requires: { gpus: 1 } })).toBe("single");
    expect(topologyKindOf({ requires: { gpus: 8, nodes: 2 } })).toBe("multi_node");
    expect(topologyKindOf({ requires: { gpus: 8 } }, { enabled: true, colocate: false })).toBe("pd_distributed");
    expect(topologyKindOf({ requires: { gpus: 8 } }, { enabled: true, colocate: true })).toBe("pd_colocated");
  });

  it("calculates minimum graceful shutdown budget including vLLM shutdownTimeout", () => {
    const values = {
      lifecycle: {
        preStop: { enabled: true, endpointSyncSeconds: 15, drainSeconds: 60 },
        shutdownReserveSeconds: 10,
        shutdownTimeout: 30,
      },
    };
    expect(minimumGraceSeconds(values, "sglang")).toBe(85);
    expect(minimumGraceSeconds(values, "vllm")).toBe(115);
    expect(
      minimumGraceSeconds(
        { lifecycle: { preStop: { enabled: false, endpointSyncSeconds: 15, drainSeconds: 60 }, shutdownReserveSeconds: 10 } },
        "sglang",
      ),
    ).toBe(10);
  });

  it("omits target cluster from deployment summary rows", () => {
    const rows = stepSummaryRows("review", {
      namespace: "models",
      modelName: "Qwen3-8B",
      variantId: "vllm-tp1",
      engine: "vllm",
      chartLabel: "vllm 0.9.0",
      methodLabel: "Plan ConfigMap",
      topologyLabel: "单机实例",
      gpuSummary: "1x GPU",
      replicasLabel: "1",
      imageLabel: "vllm:latest",
      cacheEnabled: false,
      kvTier: "gpu",
      kvHostBudget: "",
      kvStorageBackend: "",
      scalerEnabled: false,
      sloEnabled: false,
      ttftMs: "",
      tpotMs: "",
      routeEnabled: true,
      routePath: "/qwen3-8b/",
      cartEnabled: true,
      recoveryEnabled: false,
      hangWatcherEnabled: false,
      graceSeconds: "120",
      overrideCount: 0,
      onLabel: "开启",
      offLabel: "关闭",
      unsetLabel: "未设置",
      kvTierLabels: { gpu: "仅显存", host: "本机内存", shared: "共享存储" },
    });
    expect(rows.some((r) => r.key.toLowerCase().includes("cluster"))).toBe(false);
    expect(rows.map((r) => r.key)).toContain("namespace");
    expect(rows.map((r) => r.key)).toContain("model");
  });

  it("flags invalid service names and missing models in preflight checks", () => {
    const checks = preflightChecks({
      modelName: "",
      variant: undefined,
      serviceId: "INVALID_NAME",
      namespace: "models",
      form: EMPTY,
      inputs: [],
      recovery: { enabled: false, configured: false, model: "", idleTimeout: "", resumeEnabled: true, bufferToolCalls: false },
      messages: {
        modelMissing: "missing model",
        serviceInvalid: "invalid name",
        inputsMissing: "missing inputs",
        recoveryInvalid: "invalid recovery",
        routingInvalid: "invalid routing",
        ready: "ready",
      },
    });
    expect(checks.find((c) => c.key === "identity")?.ok).toBe(false);
    expect(checks.find((c) => c.key === "identity")?.detail).toBe("missing model");
  });
});
