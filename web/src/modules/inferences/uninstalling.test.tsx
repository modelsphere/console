import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Deployment, Plan, ReleaseStatus } from "@swiss/lib/api";
import { ModuleProvider } from "@/shell/module";
import { InferenceDetail } from "@/modules/inferences/InferenceDetail";
import { InferenceList } from "@/modules/inferences/InferenceList";
import { extensions } from "@/extensions/registry";
import { resourceDataQueryKey } from "@/extensions/queries";

vi.mock("@/modules/inferences/components/SLOSheet", () => ({
  SLOSheet: ({ target, canEdit, sloPolicy }: { target: { release: string } | null; canEdit: boolean; sloPolicy?: { inherited?: boolean } }) =>
    target ? <div data-slo-editor={target.release} data-can-edit={canEdit} data-slo-inherited={!!sloPolicy?.inherited} /> : null,
}));

const module = { id: "inferences", title: "模型服务", basePath: "/inferences", pages: [] };
const cluster = { name: "c", profile: "p", catalog: "u", version: "0", allowDeploy: true };
const plan = {
  apiVersion: "v1",
  release: { name: "qwen", namespace: "models" },
  source: { model: "qwen", version: "1", variant: "a" },
  chart: { name: "vllm", version: "1" },
  engine: "vllm",
  profile: "p",
  layers: { form: { sloRequirement: { enabled: true } } },
  hash: "h",
} as Plan;

const deployment = (over: Partial<Deployment>): Deployment => ({ release: "qwen", namespace: "models", revision: 3, model: "qwen", ...over });
const release = (over: Partial<ReleaseStatus> = {}): ReleaseStatus => ({
  release: "qwen",
  namespace: "models",
  exists: true,
  revision: 3,
  helmStatus: "deployed",
  pods: [],
  ready: 1,
  total: 1,
  planStatus: { phase: "applied" },
  ...over,
});

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
}

function button(html: string, label: string) {
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const text = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (text !== label) continue;
    const at = m.index ?? 0;
    return {
      disabled: /(?:^|\s)disabled(?:\s*=|\s|$)/.test(m[1]),
      reason: /cursor-not-allowed/.test(html.slice(Math.max(0, at - 400), at)),
    };
  }
}

function renderList(rows: Deployment[]) {
  const c = client();
  c.setQueryData(["cluster"], cluster);
  c.setQueryData(["deployments", "inferences", 1, 25], {
    cluster: "c",
    catalogRef: "r",
    deployments: rows,
    page: 1,
    perPage: 25,
    summary: { total: rows.length, catalogBehind: 0 },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={c}>
      <ModuleProvider module={module}>
        <MemoryRouter>
          <InferenceList />
        </MemoryRouter>
      </ModuleProvider>
    </QueryClientProvider>,
  );
}

function renderDetail(status: ReleaseStatus, c = client(), sloSetup = false) {
  c.setQueryData(["cluster"], cluster);
  c.setQueryData(["status", "models", "qwen"], status);
  c.setQueryData(["releasePlan", "models", "qwen"], plan);
  c.setQueryData(["objects", "models", "qwen"], { objects: [] });
  c.setQueryData(["revisions", "models", "qwen"], { revisions: [{ revision: 2 }, { revision: 3, current: true }] });
  c.setQueryData(["runs", "models", "qwen"], { hasStore: true, runs: [] });
  c.setQueryData(["k8s-events", "models", "qwen"], { items: [] });
  return renderToStaticMarkup(
    <QueryClientProvider client={c}>
      <ModuleProvider module={module}>
        <MemoryRouter initialEntries={[{ pathname: "/inferences/qwen/details", search: "?namespace=models&tab=versions", state: { sloSetup } }]}>
          <Routes>
            <Route path="/inferences/:release/details" element={<InferenceDetail />} />
          </Routes>
        </MemoryRouter>
      </ModuleProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  extensions.actions.length = 0;
  extensions.data.length = 0;
});

describe("independent action policies", () => {
  it("uses loaded SLO policy without inheriting the uninstall lock", () => {
    const status = release();
    const c = client();
    const dataExtension = { plugin: "example", id: "policy", resourceType: "inference-service", load: () => ({ canEdit: true }) };
    extensions.data.push(dataExtension);
    extensions.actions.push(
      { plugin: "example", id: "uninstall", resourceType: "inference-service", action: "uninstall", evaluate: () => "assigned" },
      { plugin: "example", id: "slo", resourceType: "inference-service", action: "slo", evaluate: ({ data }) => ((data.policy as { canEdit?: boolean })?.canEdit ? false : "unavailable") },
    );
    c.setQueryData(resourceDataQueryKey(dataExtension, "inference-service", "models/qwen", status), { canEdit: true });
    const html = renderDetail(status, c);
    expect(button(html, "编辑 SLO")?.disabled).toBe(false);
    expect(button(html, "卸载")?.disabled).toBe(true);
    c.clear();
  });

  it("keeps an open SLO editor mounted but read-only while refreshed policy is unavailable", () => {
    const status = release();
    const c = client();
    const dataExtension = { plugin: "example", id: "policy", resourceType: "inference-service", load: () => ({ canEdit: true }) };
    extensions.data.push(dataExtension);
    extensions.actions.push({ plugin: "example", id: "slo", resourceType: "inference-service", action: "slo", evaluate: ({ data }) => ((data.policy as { canEdit?: boolean })?.canEdit ? false : "unavailable") });
    c.setQueryData(resourceDataQueryKey(dataExtension, "inference-service", "models/qwen", status), { canEdit: true });
    expect(renderDetail(status, c, true)).toContain('data-slo-editor="qwen" data-can-edit="true"');
    const refreshed = release({ ready: 0 });
    const pending = renderDetail(refreshed, c, true);
    expect(pending).toContain('data-slo-editor="qwen" data-can-edit="false"');
    expect(button(pending, "编辑 SLO")?.disabled).toBe(true);
    c.setQueryData(resourceDataQueryKey(dataExtension, "inference-service", "models/qwen", refreshed), { canEdit: true });
    expect(renderDetail(refreshed, c, true)).toContain('data-slo-editor="qwen" data-can-edit="true"');
    c.clear();
  });
});

describe("inference list while a deployment is uninstalling", () => {
  const html = renderList([
    deployment({ release: "going", phase: "uninstalling", status: undefined, revision: undefined, chart: undefined }),
    deployment({ release: "steady", phase: "applied", status: "deployed" }),
  ]);

  it("shows uninstalling for a row whose helm release is already gone, and applied for a live one", () => {
    const going = html.split(/<tr\b/).find((row) => row.includes("going"));
    const steady = html.split(/<tr\b/).find((row) => row.includes("steady"));
    expect(going).toContain("卸载中");
    expect(steady).toContain("已应用");
    expect(steady).not.toContain("卸载中");
  });
});

describe("inference detail write actions", () => {
  const cases: { name: string; status: ReleaseStatus; label: string; enabled: boolean }[] = [
    {
      name: "an uninstalling helm release",
      status: release({ exists: false, ready: 0, total: 1, helmStatus: undefined, pods: [{ name: "qwen-0", phase: "Running", ready: false, restarts: 0, ageSeconds: 30 }], planStatus: { phase: "uninstalling" } }),
      label: "卸载中",
      enabled: false,
    },
    {
      name: "an LLMService with a deletion timestamp",
      status: release({ ready: 1, total: 1, backend: "llmsvc", llmservice: { phase: "uninstalling" } }),
      label: "卸载中",
      enabled: false,
    },
    {
      name: "a managed service with a readable deployment plan",
      status: release({ managedBy: { apiVersion: "example.test/v1", kind: "ServiceGroup", namespace: "models", name: "demo", uid: "parent-uid", verified: true } }),
      label: "托管服务",
      enabled: false,
    },
    {
      name: "an arm with inconsistent ownership",
      status: release({ managedBy: { apiVersion: "example.test/v1", kind: "ServiceGroup", namespace: "models", name: "demo", uid: "parent-uid", verified: false } }),
      label: "归属信息不一致",
      enabled: false,
    },
    {
      name: "a serving release",
      status: release(),
      label: "运行中",
      enabled: true,
    },
  ];

  for (const tc of cases) {
    it(`${tc.name} shows ${tc.label} and ${tc.enabled ? "keeps" : "disables"} upgrade, uninstall, SLO edit and rollback`, () => {
      const html = renderDetail(tc.status);
      expect(html).toContain(tc.label);
      // The header keeps the health check. Write actions carry their reason on a
      // tooltip trigger; that popup is not in the static markup.
      const check = button(html, "服务检查");
      expect(check?.disabled).toBe(false);
      expect(check?.reason).toBe(false);
      for (const label of ["升级", "卸载", "编辑 SLO"]) {
        const found = button(html, label);
        expect(found, label).toBeDefined();
        expect(found?.disabled, label).toBe(!tc.enabled);
        expect(found?.reason, label).toBe(!tc.enabled);
      }
      // The current revision cannot roll back to itself. The older one can, until uninstall starts.
      const backs = html
        .split(/<tr\b/)
        .filter((row) => row.includes("回滚到此版"))
        .map((row) => ({ current: row.includes("当前"), ...button(row, "回滚到此版") }));
      expect(backs.map((b) => b.current).sort()).toEqual([false, true]);
      expect(backs.find((b) => b.current)?.disabled).toBe(true);
      const older = backs.find((b) => !b.current);
      expect(older?.disabled).toBe(!tc.enabled);
      expect(older?.reason).toBe(!tc.enabled);
    });
  }
});

describe("an external LLMService", () => {
  it("disables upgrade and SLO edit on the detail page and leaves uninstall", () => {
    const html = renderDetail(release({ external: true }));
    for (const label of ["升级", "编辑 SLO"]) {
      const found = button(html, label);
      expect(found?.disabled, label).toBe(true);
    }
    expect(button(html, "卸载")?.disabled).toBe(false);
    expect(button(html, "服务检查")?.disabled).toBe(false);
  });

  it("notes an in-place edit without blocking upgrade", () => {
    const html = renderDetail(release({ editedInPlace: true }));
    expect(html).toContain("已在 swiss 外修改");
    expect(button(html, "升级")?.disabled).toBe(false);
    const list = renderList([deployment({ release: "tweaked", editedInPlace: true, model: "qwen", phase: "applied", status: "deployed" })]);
    expect(list).toContain("已在 swiss 外修改");
  });

  it("allows verified existing arms to open SLO without allowing uninstall", () => {
    const html = renderDetail(
      release({
        assignedTo: {
          apiVersion: "canary.modelsphere.dev/v1alpha1",
          kind: "LLMCanary",
          namespace: "canary",
          name: "experiment",
          uid: "parent",
          role: "arm",
          arm: "baseline",
          verified: true,
        },
      }),
    );
    expect(button(html, "编辑 SLO")?.disabled).toBe(false);
    expect(button(html, "卸载")?.disabled).toBe(true);
  });
});
