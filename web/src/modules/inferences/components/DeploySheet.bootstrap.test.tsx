// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModuleProvider, type ConsoleModule } from "@/shell/module";
import { api, deployApi, type ApplyResult, type DiffResult, type Plan } from "@swiss/lib/api";
import * as routeApi from "@/modules/inferences/api";
import en from "@/modules/inferences/locales/en-US.json";
import zh from "@/modules/inferences/locales/zh-CN.json";
import { DeploySheet } from "./DeploySheet";

const testModule = {
  id: "inferences",
  basePath: "/inferences",
  pages: [],
} as unknown as ConsoleModule;

const samplePlan = {
  hash: "plan-hash-112",
  release: { name: "qwen3-8b", namespace: "model-deploy-test" },
  source: { model: "Qwen3-8B", version: "1.0.1", variant: "vllm-tp1-910b4", catalogName: "default", digest: "sha256:0123456789abcdef" },
  chart: { name: "vllm", version: "0.9.0" },
  engine: "vllm",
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

function findSwitch(labels: string[]): HTMLElement {
  const sw = [...document.querySelectorAll<HTMLElement>('[role="switch"]')].find((el) =>
    labels.includes(el.getAttribute("aria-label") ?? ""),
  );
  if (!sw) throw new Error(`Switch not found: ${labels.join(" / ")}`);
  return sw;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  vi.spyOn(api, "cluster").mockResolvedValue({
    allowDeploy: true,
    namespace: "models",
    catalogs: [{ name: "default", schema: "v2" }],
  } as never);
  vi.spyOn(api, "nodes").mockResolvedValue({ nodes: [] } as never);
  vi.spyOn(api, "profile").mockResolvedValue({
    source: "console/swissd-profile",
    profile: {
      name: "site",
      model: { pathTemplate: "/models/{{name}}" },
      route: { enabled: false, nginxConfigMap: "llm-route/openresty-conf" },
    },
  } as never);
  vi.spyOn(api, "catalog").mockResolvedValue({
    name: "default",
    models: [{ name: "Qwen3-8B", defaultVariant: "vllm-tp1-910b4", source: { hf: "Qwen/Qwen3-8B" }, variants: [{ id: "vllm-tp1-910b4", engine: "vllm", version: "1.0.1", requires: { gpus: 1 } }] }],
  } as never);
  vi.spyOn(api, "history").mockResolvedValue({ revisions: [{ version: "1.0.1" }] } as never);
  vi.spyOn(api, "model").mockResolvedValue({
    schema: "v2",
    model: { name: "Qwen3-8B", displayName: "Qwen3-8B", source: { hf: "Qwen/Qwen3-8B" } },
    variant: { id: "vllm-tp1-910b4", engine: "vllm", chart: { name: "vllm", version: "0.9.0" }, requires: { gpus: 1 }, values: {} },
  } as never);
  vi.spyOn(api, "status").mockResolvedValue({ exists: false } as never);
  vi.spyOn(deployApi, "helmValues").mockResolvedValue({ defaults: "image: vllm:latest\n", overrides: "{}\n" });
  vi.spyOn(routeApi, "readRouteOptions").mockResolvedValue(null);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function mountSheet(onClose = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ModuleProvider module={testModule}>
            <DeploySheet target={{ kind: "deploy", model: "Qwen3-8B", catalog: "default" }} onClose={onClose} />
          </ModuleProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(
    async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(findButton([en.deploy.review.compose, zh.deploy.review.compose]).disabled).toBe(false);
    },
    { timeout: 8000 },
  );
}

describe("DeploySheet bootstrap and compose flags", () => {
  it("falls back cleanly without a 502 route-options alert and shows a localized notice when Publish a route is enabled without route.nginxService", async () => {
    await mountSheet();

    expect(document.body.textContent).not.toContain("route.nginxService, so there is no entrypoint");
    expect([en.deploy.fields.modelRouteNoService, zh.deploy.fields.modelRouteNoService].some((m) => document.body.textContent?.includes(m))).toBe(false);

    const routeSwitch = findSwitch([en.deploy.fields.modelRoute, zh.deploy.fields.modelRoute]);
    await act(async () => routeSwitch.click());
    expect([en.deploy.fields.modelRouteNoService, zh.deploy.fields.modelRouteNoService].some((m) => document.body.textContent?.includes(m))).toBe(true);

    const routingSection = findButton([en.deploy.sections.routing, zh.deploy.sections.routing]);
    await act(async () => routingSection.click());
    expect([en.deploy.routeOptions.options.max_more_tries.label, zh.deploy.routeOptions.options.max_more_tries.label].some((m) => document.body.textContent?.includes(m))).toBe(true);
  }, 15_000);

  it("freezes DeployForm during compose, pins createNamespace applyFlags through diff and install, and resets flags on Back", async () => {
    let resolvePlan!: (plan: Plan) => void;
    const planSpy = vi.spyOn(deployApi, "plan").mockImplementation(
      () => new Promise<Plan>((resolve) => { resolvePlan = resolve; }),
    );
    const diffSpy = vi.spyOn(deployApi, "diff").mockResolvedValue({
      planHash: samplePlan.hash,
      changed: true,
      output: "+ Namespace/model-deploy-test",
      revision: 0,
      exists: false,
    });
    const installSpy = vi.spyOn(deployApi, "install").mockResolvedValue({
      ok: true,
      output: "installed",
      revision: 1,
    } as unknown as ApplyResult);
    const onClose = vi.fn();

    await mountSheet(onClose);

    const createNsSwitch = findSwitch([en.deploy.fields.createNamespace, zh.deploy.fields.createNamespace]);
    await act(async () => createNsSwitch.click());
    expect(createNsSwitch.getAttribute("aria-checked")).toBe("true");

    const composeBtn = findButton([en.deploy.review.compose, zh.deploy.review.compose]);
    await act(async () => composeBtn.click());

    await vi.waitFor(() => {
      const formFieldset = document.querySelector<HTMLFieldSetElement>("fieldset[aria-busy='true']");
      expect(formFieldset).not.toBeNull();
      expect(formFieldset?.disabled).toBe(true);
      expect(findButton([en.deploy.fields.edits, zh.deploy.fields.edits]).disabled).toBe(true);
    });

    await act(async () => {
      resolvePlan(samplePlan);
      await Promise.resolve();
    });

    await vi.waitFor(() => expect(diffSpy).toHaveBeenCalledTimes(1));
    expect(planSpy.mock.calls[0][0].createNamespace).toBe(true);
    expect(diffSpy).toHaveBeenCalledWith({ planHash: samplePlan.hash, applyFlags: { createNamespace: true } });

    // Going back clears pinned composedFlags so turning createNamespace off sends no createNamespace flag.
    const backBtn = findButton([en.deploy.review.back, zh.deploy.review.back]);
    await act(async () => backBtn.click());
    await vi.waitFor(() => expect(findSwitch([en.deploy.fields.createNamespace, zh.deploy.fields.createNamespace]).getAttribute("aria-checked")).toBe("true"));

    await act(async () => findSwitch([en.deploy.fields.createNamespace, zh.deploy.fields.createNamespace]).click());
    expect(findSwitch([en.deploy.fields.createNamespace, zh.deploy.fields.createNamespace]).getAttribute("aria-checked")).toBe("false");

    planSpy.mockResolvedValueOnce(samplePlan);
    await act(async () => findButton([en.deploy.review.compose, zh.deploy.review.compose]).click());
    await vi.waitFor(() => expect(diffSpy).toHaveBeenCalledTimes(2));
    expect(planSpy.mock.calls[1][0].createNamespace).toBeUndefined();
    expect(diffSpy).toHaveBeenLastCalledWith({ planHash: samplePlan.hash, applyFlags: undefined });

    // Turn createNamespace back on, recompose, and verify install receives applyFlags.createNamespace = true.
    await act(async () => findButton([en.deploy.review.back, zh.deploy.review.back]).click());
    await act(async () => findSwitch([en.deploy.fields.createNamespace, zh.deploy.fields.createNamespace]).click());
    planSpy.mockResolvedValueOnce(samplePlan);
    await act(async () => findButton([en.deploy.review.compose, zh.deploy.review.compose]).click());
    await vi.waitFor(() => expect(diffSpy).toHaveBeenCalledTimes(3));

    const installBtn = await vi.waitFor(() => {
      const btn = findButton([en.deploy.review.install, zh.deploy.review.install]);
      expect(btn.disabled).toBe(false);
      return btn;
    });
    await act(async () => installBtn.click());
    await vi.waitFor(() => expect(installSpy).toHaveBeenCalledTimes(1));
    expect(installSpy).toHaveBeenCalledWith(samplePlan.hash, "", "helm", { createNamespace: true });
    expect(onClose).toHaveBeenCalledTimes(1);
  }, 15_000);

  it("ignores a stale dryRun result from before Back so Install stays disabled until the new dryRun finishes", async () => {
    const plan2 = { ...samplePlan, hash: "plan-hash-2" } as Plan;
    vi.spyOn(deployApi, "plan").mockResolvedValueOnce(samplePlan).mockResolvedValueOnce(plan2);
    let resolveFirstDiff!: (d: DiffResult) => void;
    let resolveSecondDiff!: (d: DiffResult) => void;
    vi.spyOn(deployApi, "diff")
      .mockImplementationOnce(() => new Promise<DiffResult>((resolve) => { resolveFirstDiff = resolve; }))
      .mockImplementationOnce(() => new Promise<DiffResult>((resolve) => { resolveSecondDiff = resolve; }));

    await mountSheet();

    // Round 1: compose enters review and starts dryRun #1 (still pending).
    await act(async () => findButton([en.deploy.review.compose, zh.deploy.review.compose]).click());
    await vi.waitFor(() => expect(findButton([en.deploy.review.back, zh.deploy.review.back])).toBeDefined());

    // Go Back while dryRun #1 is still in flight, then compose round 2 (dryRun #2 pending).
    await act(async () => findButton([en.deploy.review.back, zh.deploy.review.back]).click());
    await act(async () => findButton([en.deploy.review.compose, zh.deploy.review.compose]).click());
    await vi.waitFor(() => expect(findButton([en.deploy.review.install, zh.deploy.review.install]).disabled).toBe(true));

    // Stale dryRun #1 resolves while dryRun #2 is still in flight: Install must stay disabled.
    await act(async () => {
      resolveFirstDiff({ planHash: samplePlan.hash, changed: true, output: "+ stale", revision: 0, exists: false });
      await Promise.resolve();
    });
    expect(findButton([en.deploy.review.install, zh.deploy.review.install]).disabled).toBe(true);

    // Once dryRun #2 resolves, Install unlocks.
    await act(async () => {
      resolveSecondDiff({ planHash: plan2.hash, changed: true, output: "+ current", revision: 0, exists: false });
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(findButton([en.deploy.review.install, zh.deploy.review.install]).disabled).toBe(false));
  }, 15_000);
});
