import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shell";
import { api, type InferenceCredential, type ChatMessage, type ChatParams, type Delta } from "@/modules/playground/api";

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
});

afterEach(() => {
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
  it("combines ModelFleet services with gateway routes and still works when deployments fail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/swiss.modelsphere.dev/")) {
          return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 });
        }
        if (input.includes("/router.modelsphere.dev/v1alpha1/routes")) {
          return new Response(JSON.stringify({ routes: [{ route: "qwen-trial", models: ["qwen-trial"] }] }), { status: 200 });
        }
        if (input.includes("/inference-fleets.modelsphere.dev/v1alpha1/model-fleets")) {
          return new Response(
            JSON.stringify({
              namespace: "llm-route",
              items: [
                {
                  metadata: { name: "qwen-trial", namespace: "llm-route" },
                  spec: { modelName: "qwen-trial", members: [{ name: "m1", backend: { modelRouteRef: "qwen-trial" } }] },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );

    const targets = await api.targets();
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ kind: "fleet", serviceName: "qwen-trial", route: "qwen-trial", model: "qwen-trial", ready: true });
  });

  it("falls back cleanly to deployments when the inference-fleets plugin is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/swiss.modelsphere.dev/")) {
          return new Response(
            JSON.stringify({ deployments: [{ release: "a", namespace: "ns", revision: 1, model: "qwen", route: "route-a" }] }),
            { status: 200 },
          );
        }
        if (input.includes("/router.modelsphere.dev/v1alpha1/routes")) {
          return new Response(JSON.stringify({ routes: [{ route: "route-a", models: ["Qwen"] }] }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }),
    );

    const targets = await api.targets();
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ kind: "deployment", release: "a", route: "route-a", model: "Qwen", ready: true });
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
