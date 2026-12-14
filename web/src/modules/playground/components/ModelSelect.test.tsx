// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { api, type InferenceCredential } from "../api";
import { useModels } from "./ModelSelect";

it("clears model choices as credentials change and aborts superseded requests", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
    vi.unstubAllGlobals();
  }
});

it("filters legacy services by the selected key without falling back on errors", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const targets = [
    { id: "service-a", model: "model-a", release: "a", namespace: "ns", ready: true },
    { id: "service-a-second", model: "model-a", release: "a2", namespace: "ns", ready: true },
    { id: "service-b", model: "model-b", release: "b", namespace: "ns", ready: true },
    { id: "unknown", model: "", release: "c", namespace: "ns", ready: false },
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
    vi.unstubAllGlobals();
  }
});
