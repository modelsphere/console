// @vitest-environment happy-dom
import { act, cloneElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type InferenceCredential } from "../api";
import { ModelSelect, NoModels, useModels } from "./ModelSelect";
import { registerPlaygroundTargetProvider } from "@/shell/playground-targets";

const permissions = vi.hoisted(() => ({ allowed: true }));
vi.mock("@/shell/permissions", () => ({ usePermissions: () => ({ username: "tester", has: () => permissions.allowed }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { root: Root; host: HTMLDivElement; client: QueryClient } | undefined;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
});

afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.client.clear();
    mounted.host.remove();
    mounted = undefined;
  }
  cleanups.splice(0).forEach((cleanup) => cleanup());
  permissions.allowed = true;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("clears model choices as credentials change and aborts superseded requests", async () => {
  const pending: AbortSignal[] = [];
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    expect(path).toBe("/v1/models");
    const auth = new Headers(init.headers).get("Authorization");
    if (auth === "Bearer pending-key") {
      pending.push(init.signal!);
      return new Promise<Response>(() => {});
    }
    const id = auth === "Bearer selected-key" ? "bearer-model" : new Headers(init.headers).get("X-ModelSphere-Key-ID");
    return Response.json({ data: [{ id }] });
  });
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);

  function Picker({ apiKey, revision }: { apiKey?: InferenceCredential; revision: number }) {
    const models = useModels(true, apiKey, revision);
    return <output>{models.isSuccess ? models.data.map((model) => model.id).join(",") : ""}</output>;
  }

  async function select(revision: number, apiKey?: InferenceCredential) {
    await act(async () => root.render(
      <QueryClientProvider client={client}><Picker apiKey={apiKey} revision={revision} /></QueryClientProvider>,
    ));
  }

  async function check(value: string) {
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(host.textContent).toBe(value);
    });
  }

  try {
    await select(0);
    await check("");
    expect(fetch).not.toHaveBeenCalled();
    await select(1, "pending-key");
    expect(host.textContent).toBe("");
    expect(pending).toHaveLength(1);
    await select(2, "");
    expect(pending[0].aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    await select(3, "selected-key");
    await check("bearer-model");
    expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.queryKey))).not.toContain("selected-key");
    await select(4, { keyID: "session-selected" });
    await check("session-selected");
  } finally {
    act(() => root.unmount());
    client.clear();
    host.remove();
  }
});

it("filters legacy services by the selected key without falling back on errors", async () => {
  const targets = [
    { id: "service-a", kind: "external" as const, model: "model-a", label: "a", ready: true },
    { id: "service-a-second", kind: "external" as const, model: "model-a", label: "a2", ready: true },
    { id: "service-b", kind: "external" as const, model: "model-b", label: "b", ready: true },
    { id: "unknown", kind: "external" as const, model: "", label: "c", ready: false },
  ];
  const targetQuery = vi.spyOn(api, "targets").mockResolvedValue(targets);
  const pending: AbortSignal[] = [];
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    expect(path).toBe("/v1/models");
    const auth = new Headers(init.headers).get("Authorization");
    if (auth === "Bearer slow") {
      pending.push(init.signal!);
      return new Promise<Response>(() => {});
    }
    if (auth === "Bearer invalid") return Response.json({ error: { message: "invalid key" } }, { status: 401 });
    const id = auth === "Bearer key-a" ? "model-a" : auth === "Bearer key-b" ? "model-b" : undefined;
    return Response.json({ data: id ? [{ id }] : [] });
  });
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);

  function Picker({ apiKey, revision }: { apiKey?: InferenceCredential; revision: number }) {
    const models = useModels(false, apiKey, revision);
    return <output>{models.isError ? "error" : models.isSuccess ? models.data.map((model) => model.id).join(",") || "(empty)" : ""}</output>;
  }

  async function select(revision: number, apiKey?: InferenceCredential) {
    await act(async () => root.render(
      <QueryClientProvider client={client}><Picker apiKey={apiKey} revision={revision} /></QueryClientProvider>,
    ));
  }

  async function check(value: string) {
    await vi.waitFor(async () => {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(host.textContent).toBe(value);
    });
  }

  try {
    await select(0);
    await check("service-a,service-a-second,service-b,unknown");
    expect(fetch).not.toHaveBeenCalled();
    await select(1, "key-a");
    await check("service-a,service-a-second");
    await select(2, "slow");
    expect(host.textContent).toBe("");
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    await select(3, "key-b");
    expect(pending[0].aborted).toBe(true);
    await check("service-b");
    await select(4, "empty-scope");
    await check("(empty)");
    await select(5, "invalid");
    await check("error");
    await select(6, "");
    await check("");
    await select(7);
    await check("service-a,service-a-second,service-b,unknown");
    expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.queryKey))).not.toContain("key-a");
  } finally {
    act(() => root.unmount());
    client.clear();
    host.remove();
    targetQuery.mockRestore();
  }
});

function CurrentModels() {
  const models = useModels();
  return <output>{models.data?.map((target) => target.model).join(",")}</output>;
}

async function mount(content: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = () => root.render(<MemoryRouter><QueryClientProvider client={client}>{cloneElement(content)}</QueryClientProvider></MemoryRouter>);
  mounted = { root, host, client };
  await act(async () => { render(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return { host, render };
}

describe("Playground provider UI", () => {
  it("shows generic provider badges and group labels in the picker", async () => {
    cleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", load: async () => [
      { id: "a", label: "Friendly service", modelName: "engine", status: "ready", badge: "Accelerated", groupLabel: "Custom targets" },
    ] }));
    const { host } = await mount(<ModelSelect value="" onChange={() => {}} />);
    await act(async () => { host.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click(); });
    expect(document.body.textContent).toContain("Custom targets");
    expect(document.body.textContent).toContain("Accelerated");
    expect(document.body.textContent).toContain("Friendly service");
  });

  it("renders provider detail links and leaves targets without a detail path unlinked", async () => {
    cleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", load: async () => [
      { id: "linked", label: "Linked service", modelName: "engine", status: "unavailable", detailPath: "/custom/linked" },
      { id: "plain", label: "Plain service", modelName: "engine", status: "unavailable" },
    ] }));
    const { host } = await mount(<NoModels />);
    expect(host.querySelector('a[href="/custom/linked"]')?.textContent).toBe("Linked service");
    expect(host.textContent).toContain("Plain service");
    expect(host.querySelectorAll("a")).toHaveLength(1);
  });

  it("renders a clean empty state without providers or management links", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
    const { host } = await mount(<NoModels />);
    expect(host.textContent).toContain("No callable models are available.");
    expect(host.querySelectorAll("a")).toHaveLength(0);
  });

  it("uses provider management paths and falls back to their catalog path", async () => {
    cleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", managePath: "/custom/manage", catalogPath: "/custom/catalog", load: async () => [] }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
    const { host } = await mount(<NoModels />);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/custom/manage");
    await act(async () => { cleanups.splice(0).forEach((cleanup) => cleanup()); });
    await act(async () => { cleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", catalogPath: "/custom/catalog", load: async () => [] })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/custom/catalog");
  });

  it("hides management links from providers without permission", async () => {
    permissions.allowed = false;
    cleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", permission: "models:read", managePath: "/custom/manage", load: async () => [] }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
    const { host } = await mount(<NoModels />);
    expect(host.querySelectorAll("a")).toHaveLength(0);
  });

  it("removes restricted targets after permission changes and re-queries after registration cleanup", async () => {
    const load = vi.fn(async () => [{ id: "a", label: "External", modelName: "private-model", status: "ready" as const }]);
    const remove = registerPlaygroundTargetProvider("custom", { id: "models", permission: "models:read", load });
    cleanups.push(remove);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url === "/v1/models"
      ? new Response(JSON.stringify({ data: [{ id: "public-model" }] }), { status: 200 })
      : new Response("unavailable", { status: 404 })));
    const { host, render } = await mount(<CurrentModels />);
    expect(host.textContent).toBe("private-model,public-model");
    permissions.allowed = false;
    await act(async () => { render(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(host.textContent).toBe("public-model");
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { remove(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(host.textContent).toBe("public-model");
    expect(load).toHaveBeenCalledTimes(1);
  });
});
