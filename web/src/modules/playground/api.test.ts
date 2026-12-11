import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shell";
import { api, type InferenceCredential, type ChatMessage, type ChatParams, type Delta } from "@/modules/playground/api";
import { registerPlaygroundTargetProvider } from "@/shell/playground-targets";

const providerCleanups: (() => void)[] = [];

const params: ChatParams = { model: "kimi-k2.6", system: "简洁回答", temperature: 0.3, topP: 0.9, maxTokens: 64 };
const messages: ChatMessage[] = [{ role: "user", content: "你好" }];

function sse(chunks: string[], init: ResponseInit = { status: 200 }): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    init,
  );
}

function delta(content: string, reasoning?: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content, reasoning_content: reasoning } }] })}\n\n`;
}

function call(onDelta: (d: Delta) => void, signal = new AbortController().signal) {
  return api.streamChat({ messages, params, sessionId: "conv-1", signal, onDelta });
}

beforeEach(() => {
  // apiFetch reads the session cookie; there is no document in a node test.
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
});

afterEach(() => {
  providerCleanups.splice(0).forEach((cleanup) => cleanup());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("playground api.models", () => {
  it("returns the gateway's model list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }), { status: 200 })),
    );
    await expect(api.models()).resolves.toEqual([{ id: "a" }, { id: "b" }]);
  });
});

describe("playground api.targets", () => {
  it("loads external providers alongside router models and preserves model and route independently", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    const load = vi.fn(async () => [{ id: "a", label: "Friendly model", modelName: "engine-name", status: "ready" as const, route: "gateway-a", detailPath: "/custom/a", groupLabel: "Custom group", badge: "GPU", meta: { version: 2 } }]);
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", load }));
    const targets = await api.targets({ signal: controller.signal });
    expect(load).toHaveBeenCalledWith({ signal: controller.signal });
    expect(fetchMock).toHaveBeenCalledWith("/v1/models", expect.any(Object));
    expect(targets).toEqual([expect.objectContaining({ id: "external:custom/models/a", label: "Friendly model", model: "engine-name", route: "gateway-a", ready: true, detailPath: "/custom/a", groupLabel: "Custom group", badge: "GPU", meta: { version: 2 } })]);
  });

  it("keeps successful provider results when another provider rejects", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "bad", load: async () => { throw new Error("provider offline"); } }));
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "good", load: async () => [{ id: "a", modelName: "engine", label: "Engine", status: "ready" }] }));
    await expect(api.targets()).resolves.toHaveLength(1);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("custom/bad"), expect.objectContaining({ message: "provider offline" }));
  });

  it("surfaces a provider failure when nothing can be loaded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "bad", load: async () => { throw new Error("provider denied"); } }));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("router offline"); }));
    await expect(api.targets()).rejects.toThrow("provider denied");
  });

  it("never calls a provider without its permission and refreshes eligibility from the caller", async () => {
    const load = vi.fn(async () => [{ id: "a", modelName: "engine", label: "Engine", status: "ready" as const }]);
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "private", permission: "models:read", load }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
    await expect(api.targets({ hasPermission: () => false })).resolves.toEqual([]);
    expect(load).not.toHaveBeenCalled();
    await expect(api.targets({ hasPermission: (permission) => permission === "models:read" })).resolves.toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("uses only /v1/models when no providers are registered", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "router-model" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.targets()).resolves.toEqual([{ id: "router:router-model", kind: "router", model: "router-model", label: "router-model", ready: true }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual(["/v1/models", expect.any(Object)]);
  });

  it("surfaces router authentication failures", async () => {
    const fetchMock = vi.fn(async () => new Response("forbidden", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.targets()).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses router models when permitted providers return no targets", async () => {
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "empty", load: async () => [] }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "public" }] }), { status: 200 })));
    await expect(api.targets()).resolves.toEqual([expect.objectContaining({ id: "router:public", model: "public" })]);
  });

  it("merges router and provider targets, deduplicating plain models while preserving distinct routes", async () => {
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", load: async () => [
      { id: "a", label: "First", modelName: "engine", route: "route-a", status: "ready" },
      { id: "b", label: "Second", modelName: "engine", route: "route-b", status: "ready" },
    ] }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "engine" }, { id: "public" }] }), { status: 200 })));
    const targets = await api.targets();
    expect(targets.map((target) => [target.model, target.route])).toEqual([["engine", "route-a"], ["engine", "route-b"], ["public", undefined]]);
  });

  it("keeps provider results when the router fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", load: async () => [{ id: "a", label: "Engine", modelName: "engine", status: "ready" }] }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("offline", { status: 503 })));
    await expect(api.targets()).resolves.toEqual([expect.objectContaining({ model: "engine" })]);
  });

  it("keeps router results when providers fail", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", load: async () => { throw new Error("provider offline"); } }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "public" }] }), { status: 200 })));
    await expect(api.targets()).resolves.toEqual([expect.objectContaining({ model: "public" })]);
  });

  it("keeps a ready router model when its provider target is unavailable", async () => {
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "models", load: async () => [{ id: "cold", label: "Cold engine", modelName: "engine", status: "unavailable" }] }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "engine" }] }), { status: 200 })));
    const targets = await api.targets();
    expect(targets.map((target) => [target.kind, target.model, target.ready])).toEqual([["router", "engine", true], ["external", "engine", false]]);
  });

  it("passes cancellation to router discovery and rejects aborted results", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      controller.abort();
      return new Response(JSON.stringify({ data: [{ id: "public" }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.targets({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("preserves unavailable provider targets alongside router discovery", async () => {
    providerCleanups.push(registerPlaygroundTargetProvider("custom", { id: "cold", load: async () => [{ id: "a", modelName: "engine", label: "Engine", status: "unavailable" }] }));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.targets()).resolves.toEqual([expect.objectContaining({ model: "engine", ready: false })]);
    expect(fetchMock).toHaveBeenCalledWith("/v1/models", expect.any(Object));
  });
});

describe("playground api.streamChat", () => {
  it("sends the turn, the parameters and the conversation id", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => sse([`data: [DONE]\n\n`]));
    vi.stubGlobal("fetch", fetchMock);
    await call(() => {});

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/v1/chat/completions");
    const headers = new Headers(init?.headers);
    // The gateway pins a conversation to one backend on this header.
    expect(headers.get("X-Session-Id")).toBe("conv-1");
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "kimi-k2.6",
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: "简洁回答" },
        { role: "user", content: "你好" },
      ],
      temperature: 0.3,
      top_p: 0.9,
      max_tokens: 64,
    });
  });

  it("sends a custom API key without session cookies when provided", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => sse([`data: [DONE]\n\n`]));
    vi.stubGlobal("fetch", fetchMock);
    await api.streamChat({
      messages,
      params,
      sessionId: "conv-2",
      apiKey: "ms_0123456789abcdef_0123456789abcdef0123456789abcdef",
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/v1/chat/completions");
    expect(init?.credentials).toBe("omit");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer ms_0123456789abcdef_0123456789abcdef0123456789abcdef");
    expect(headers.get("X-Session-Id")).toBe("conv-2");
  });

  it("stops sending parameters that were cleared", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => sse([]));
    vi.stubGlobal("fetch", fetchMock);
    await api.streamChat({
      messages,
      params: { model: "m", system: "", temperature: Number.NaN, topP: Number.NaN, maxTokens: 0 },
      sessionId: "c",
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({ model: "m", stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "你好" }] });
  });

  it("accumulates content and reasoning across chunk boundaries", async () => {
    const frames = [delta("你"), delta("好"), delta("", "想想"), delta("！")];
    // Split mid-frame: a read is a byte boundary, not an event boundary.
    vi.stubGlobal("fetch", vi.fn(async () => sse([frames.join("").slice(0, 40), frames.join("").slice(40)])));
    const seen: Delta[] = [];
    const result = await call((d) => seen.push(d));

    expect(result.text).toBe("你好！");
    expect(result.reasoning).toBe("想想");
    expect(seen.map((d) => d.text).join("")).toBe("你好！");
    expect(result.aborted).toBe(false);
    expect(result.ttftMs).toBeTypeOf("number");
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  it("takes token counts from the usage frame the gateway injects", async () => {
    const usage = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 34 } })}\n\n`;
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("hi"), usage, "data: [DONE]\n\n"])));
    const result = await call(() => {});

    expect(result.promptTokens).toBe(12);
    expect(result.completionTokens).toBe(34);
    expect(result.cachedTokens).toBeUndefined();
  });

  it("takes cached prompt tokens when the engine reports them", async () => {
    const usage = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 64 } } })}\n\n`;
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("hi"), usage])));
    const result = await call(() => {});
    expect(result.cachedTokens).toBe(64);
  });

  it("ignores keep-alives and unparseable frames", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse([": ping\n\n", "data: not json\n\n", delta("ok"), "\n\n"])));
    const result = await call(() => {});
    expect(result.text).toBe("ok");
  });

  it("keeps what arrived when the stream is stopped", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(encoder.encode(delta("部分")));
              init.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
            },
          }),
        );
      }),
    );

    const result = await call(() => controller.abort(), controller.signal);
    expect(result.aborted).toBe(true);
    expect(result.text).toBe("部分");
  });

  it("reports an error frame as an ApiError", async () => {
    const frame = `data: ${JSON.stringify({ error: { message: "model not found" } })}\n\n`;
    vi.stubGlobal("fetch", vi.fn(async () => sse([frame])));
    await expect(call(() => {})).rejects.toThrow(/model not found/);
  });

  it("surfaces the endpoint's error message on a rejected request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status: 401 })),
    );
    const err = await call(() => {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect((err as ApiError).message).toBe("invalid api key");
  });
});

describe("playground inference credentials", () => {
  it("uses the same credential for discovery and chat, and never falls back with an explicit key", async () => {
    vi.stubGlobal("document", { cookie: "token=console-session" });
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      if (new Headers(init.headers).get("Authorization") === "Bearer revoked-key") {
        return Response.json({ error: { message: "Invalid API key", code: "invalid_api_key" } }, { status: 401 });
      }
      return path === "/v1/models"
        ? Response.json({ data: [{ id: "qwen" }] })
        : sse([delta("hello"), "data: [DONE]\n\n"]);
    });
    vi.stubGlobal("fetch", fetch);
    const chat = (apiKey?: InferenceCredential) => api.streamChat({
      messages,
      params: { ...params, model: "qwen" },
      sessionId: "conv-1",
      apiKey,
      signal: new AbortController().signal,
      onDelta: vi.fn(),
    });

    for (const [key, expected, cookie] of [
      [undefined, "Bearer console-session", "include"],
      [{ keyID: "issued-id" }, null, "same-origin"],
      ["selected-key", "Bearer selected-key", "omit"],
    ] as const) {
      await api.models(key);
      await chat(key);
      const [[listPath, listInit], [chatPath, chatInit]] = fetch.mock.calls.slice(-2);
      expect([listPath, chatPath]).toEqual(["/v1/models", "/v1/chat/completions"]);
      for (const init of [listInit, chatInit]) {
        expect([new Headers(init.headers).get("Authorization"), init.credentials]).toEqual([expected, cookie]);
        expect(new Headers(init.headers).get("X-ModelSphere-Key-ID")).toBe(typeof key === "object" ? "issued-id" : null);
      }
      expect(new Headers(chatInit.headers).has("X-ModelSphere-Route")).toBe(false);
      expect(JSON.parse(String(chatInit.body)).model).toBe("qwen");
    }
    await expect(api.models("revoked-key")).rejects.toMatchObject({ status: 401 });
    await expect(chat("revoked-key")).rejects.toMatchObject({ status: 401 });
    const requests = fetch.mock.calls.length;
    await expect(api.models("")).rejects.toMatchObject({ status: 401 });
    await expect(chat("")).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(requests);
  });
});
