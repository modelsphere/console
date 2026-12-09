// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModuleProvider, type ConsoleModule } from "@/shell/module";
import { api, deployApi, type Plan } from "@swiss/lib/api";
import * as routeApi from "@/modules/inferences/api";
import { curate } from "@/modules/inferences/routeOptions";
import en from "@/modules/inferences/locales/en-US.json";
import zh from "@/modules/inferences/locales/zh-CN.json";
import { InferenceCreateDialog } from "./InferenceCreateDialog";

const testModule = {
  id: "inferences",
  basePath: "/inferences",
  pages: [],
} as unknown as ConsoleModule;

const samplePlan = {
  hash: "wizard-plan-1",
  release: { name: "qwen3-8b", namespace: "models" },
  source: { model: "Qwen3-8B", version: "1.0.0", variant: "sglang-tp1", catalogName: "default", digest: "sha256:abcdef012345" },
  chart: { name: "sglang", version: "0.9.0" },
  engine: "sglang",
  profile: "site",
  layers: { catalog: {}, site: {}, form: {} },
  helmfile: "",
  values: {},
} as unknown as Plan;

let container: HTMLDivElement;
let root: Root;

function findButton(labels: string[]): HTMLButtonElement {
  const button = [...document.querySelectorAll("button")].find((el) =>
    labels.some((label) => el.textContent?.includes(label)),
  );
  if (!button) throw new Error(`Button not found: ${labels.join(" / ")}`);
  return button;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  vi.spyOn(api, "cluster").mockResolvedValue({
    allowDeploy: true,
    namespace: "models",
    catalogs: [{ name: "default", schema: "v2", default: true }],
  } as never);
  vi.spyOn(api, "nodes").mockResolvedValue({ nodes: [] } as never);
  vi.spyOn(api, "profile").mockResolvedValue({
    source: "console/swissd-profile",
    profile: { name: "site", model: { pathTemplate: "/models/{{name}}" }, route: { enabled: true, nginxService: "llm/openresty" } },
  } as never);
  vi.spyOn(api, "catalog").mockResolvedValue({
    name: "default",
    models: [
      {
        name: "Qwen3-8B",
        displayName: "Qwen3-8B",
        family: "Qwen",
        defaultVariant: "sglang-tp1",
        source: { hf: "Qwen/Qwen3-8B" },
        variants: [
          { id: "sglang-tp1", engine: "sglang", version: "1.0.0", requires: { gpus: 1 } },
          { id: "vllm-tp2", engine: "vllm", version: "1.0.0", requires: { gpus: 2 } },
        ],
      },
    ],
  } as never);
  vi.spyOn(api, "history").mockResolvedValue({ revisions: [{ version: "1.0.0" }] } as never);
  vi.spyOn(api, "model").mockResolvedValue({
    schema: "v2",
    model: { name: "Qwen3-8B", displayName: "Qwen3-8B", source: { hf: "Qwen/Qwen3-8B" } },
    variant: { id: "sglang-tp1", engine: "sglang", chart: { name: "sglang", version: "0.9.0" }, requires: { gpus: 1 }, values: {} },
  } as never);
  vi.spyOn(api, "status").mockResolvedValue({ exists: false } as never);
  vi.spyOn(deployApi, "helmValues").mockResolvedValue({ defaults: "replicaCount: 1\n", overrides: "{}\n" });
  vi.spyOn(routeApi, "readRouteOptions").mockResolvedValue(curate({ route: "default", directives: [], advanced: [] }));
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function mountDialog(props?: Partial<Parameters<typeof InferenceCreateDialog>[0]>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const onClose = props?.onClose ?? vi.fn();
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ModuleProvider module={testModule}>
            <InferenceCreateDialog open onClose={onClose} {...props} />
          </ModuleProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  return { onClose };
}

describe("InferenceCreateDialog", () => {
  it("guides through all 6 steps without a target cluster field and installs on submit", async () => {
    const planSpy = vi.spyOn(deployApi, "plan").mockResolvedValue(samplePlan);
    const diffSpy = vi.spyOn(deployApi, "diff").mockResolvedValue({
      planHash: samplePlan.hash,
      changed: true,
      output: "+ Deployment/qwen3-8b",
      revision: 0,
      exists: false,
    });
    const installSpy = vi.spyOn(deployApi, "install").mockResolvedValue({
      planHash: samplePlan.hash,
      changed: true,
      output: "ok",
    } as never);

    await mountDialog();

    // Step 1: 3-column layout (model picker, recipes, recipe detail); deployment basics live in Step 2; no target cluster field.
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Qwen3-8B");
    });
    expect(document.body.textContent).toMatch(new RegExp(`${en.wizard.basics.sectionModel}|${zh.wizard.basics.sectionModel}`));
    expect(document.body.textContent).toMatch(new RegExp(`${en.wizard.recipes.title}|${zh.wizard.recipes.title}`));
    expect(document.body.textContent).toMatch(new RegExp(`${en.wizard.detail.title}|${zh.wizard.detail.title}`));
    expect(document.body.textContent).not.toContain("目标集群");
    expect(document.body.textContent).not.toMatch(new RegExp(`${en.wizard.stripSubtitle}|${zh.wizard.stripSubtitle}`));
    expect(document.body.textContent).not.toMatch(new RegExp(`${en.wizard.basics.sectionIdentity}|${zh.wizard.basics.sectionIdentity}`));
    expect(document.body.textContent).not.toMatch(new RegExp(`${en.wizard.basics.sectionLoading}|${zh.wizard.basics.sectionLoading}`));

    const modelCard = findButton(["Qwen3-8B"]);
    await act(async () => modelCard.click());

    await vi.waitFor(() => {
      expect(findButton([en.wizard.next, zh.wizard.next]).disabled).toBe(false);
    });

    // Selecting a recipe must keep the recipe list order stable.
    const recipeTexts = () =>
      [...document.querySelectorAll(".ms-wizard-grid-3 > .ms-wizard-col")[1].querySelectorAll("button.ms-wizard-choice-card")].map(
        (btn) => btn.textContent ?? "",
      );
    expect(recipeTexts()[0]).toContain("sglang-tp1");
    expect(recipeTexts()[1]).toContain("vllm-tp2");
    await act(async () => findButton(["vllm-tp2"]).click());
    expect(recipeTexts()[0]).toContain("sglang-tp1");
    expect(recipeTexts()[1]).toContain("vllm-tp2");
    await act(async () => findButton(["sglang-tp1"]).click());

    // Step 1 -> Step 2 (Runtime & resources, including deployment basics and model loading)
    await act(async () => findButton([en.wizard.next, zh.wizard.next]).click());
    expect(document.body.textContent).toMatch(new RegExp(`${en.wizard.basics.sectionIdentity}|${zh.wizard.basics.sectionIdentity}`));
    expect(document.body.textContent).toMatch(new RegExp(`${en.wizard.basics.sectionLoading}|${zh.wizard.basics.sectionLoading}`));
    expect(document.body.textContent).toMatch(new RegExp(`${en.wizard.runtime.sectionTopology}|${zh.wizard.runtime.sectionTopology}`));

    // Step 2 -> Step 3 (KV cache) and toggle host memory tier
    await act(async () => findButton([en.wizard.next, zh.wizard.next]).click());
    const hostTierBtn = findButton([en.wizard.cache.tiers.host.label, zh.wizard.cache.tiers.host.label]);
    await act(async () => hostTierBtn.click());

    // Step 3 -> Step 4 (Scaling & SLO)
    await act(async () => findButton([en.wizard.next, zh.wizard.next]).click());
    expect(document.body.textContent).toMatch(new RegExp(`${en.wizard.scale.sectionElasticity}|${zh.wizard.scale.sectionElasticity}`));

    // Step 4 -> Step 5 (Access & reliability)
    await act(async () => findButton([en.wizard.next, zh.wizard.next]).click());
    expect(document.body.textContent).toMatch(new RegExp(`${en.wizard.operations.sectionAccess}|${zh.wizard.operations.sectionAccess}`));

    // Step 5 -> Step 6 (Review & create): auto-runs compose + diff
    await act(async () => findButton([en.wizard.next, zh.wizard.next]).click());
    await vi.waitFor(() => expect(planSpy).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(diffSpy).toHaveBeenCalledTimes(1));
    expect(planSpy.mock.calls[0][0].editsYAML).toContain("localKVOffload:");

    const submitBtn = findButton([en.wizard.submit, zh.wizard.submit]);
    await vi.waitFor(() => expect(submitBtn.disabled).toBe(false));
    await act(async () => submitBtn.click());
    await vi.waitFor(() => expect(installSpy).toHaveBeenCalledTimes(1));
  });

  it.each([undefined, "model.modelsphere.dev/qwen3-8b"])("keeps the node-file handoff in the generated plan with label %s", async (label) => {
    const planSpy = vi.spyOn(deployApi, "plan").mockResolvedValue(samplePlan);
    vi.spyOn(deployApi, "diff").mockResolvedValue({ planHash: samplePlan.hash, changed: true, output: "", revision: 0, exists: false });
    const catalog = await api.catalog("default");
    vi.mocked(api.catalog).mockResolvedValue({ ...catalog, models: [...catalog.models, { ...catalog.models[0], name: "Qwen3-14B", displayName: "Qwen3-14B" }] });
    await mountDialog({
      initialCatalog: "default", initialModel: "Qwen3-8B", initialVariant: "sglang-tp1",
      initialLocalPath: "/models/Qwen3-8B", initialPinnedNode: "gpu-01", initialModelLabel: label,
    });
    await vi.waitFor(() => expect(findButton([en.wizard.next, zh.wizard.next]).disabled).toBe(false));
    expect(document.body.textContent).toContain("已锁定节点 gpu-01 · 本地路径 /models/Qwen3-8B");
    expect(findButton(["Qwen3-8B"]).getAttribute("aria-pressed")).toBe("true");
    // Changing models and recipe defaults must preserve the handoff fields.
    await act(async () => findButton(["Qwen3-14B"]).click());
    await vi.waitFor(() => expect(findButton([en.wizard.next, zh.wizard.next]).disabled).toBe(false));
    for (let step = 0; step < 5; step++) {
      await act(async () => findButton([en.wizard.next, zh.wizard.next]).click());
    }
    await vi.waitFor(() => expect(planSpy).toHaveBeenCalledTimes(1));
    expect(planSpy.mock.calls[0][0]).toMatchObject({
      model: "Qwen3-14B", localPath: "/models/Qwen3-8B",
      overrides: { affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: {
        nodeSelectorTerms: [{ matchExpressions: [
          { key: "kubernetes.io/hostname", operator: "In", values: ["gpu-01"] },
          ...(label ? [{ key: label, operator: "In", values: ["ready"] }] : []),
        ] }],
      } } } },
    });
  });

  it("allows switching back to the classic deploy form with the selected model", async () => {
    const onSwitchClassic = vi.fn();
    await mountDialog({ initialCatalog: "default", initialModel: "Qwen3-8B", onSwitchClassic });

    await vi.waitFor(() => expect(document.body.textContent).toContain("sglang-tp1"));
    const switchBtn = findButton([en.wizard.switchClassic, zh.wizard.switchClassic]);
    await act(async () => switchBtn.click());
    expect(onSwitchClassic).toHaveBeenCalledWith({
      kind: "deploy",
      model: "Qwen3-8B",
      catalog: "default",
      variant: "sglang-tp1",
    });
  });

  it("preselects the first model and its recommended recipe on open without marking the wizard dirty", async () => {
    const { onClose } = await mountDialog();

    await vi.waitFor(() => {
      expect(findButton(["Qwen3-8B"]).getAttribute("aria-pressed")).toBe("true");
      expect(findButton(["sglang-tp1"]).getAttribute("aria-pressed")).toBe("true");
      expect(findButton([en.wizard.next, zh.wizard.next]).disabled).toBe(false);
    });

    await act(async () => findButton(["Cancel", "取消"]).click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
