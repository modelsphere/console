// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { InferenceCredential } from "../api";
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
