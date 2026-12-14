import { apiFetch, ApiError, getT, request } from "@/shell";
import "@/modules/playground/i18n";
import { SSEParser } from "@/modules/playground/sse";
import { joinTargets, type FleetTargetSource, type RouteModels, type Target } from "@/modules/playground/targets";
import { api as swiss } from "@swiss/lib/api";

// Playground calls the unified OpenAI-compatible /v1 router directly (using
// either the logged-in Console session or an optional custom API key), while
// route readiness metadata comes from /oapis/router.modelsphere.dev/v1alpha1/routes.
const BASE = "/v1";
const ROUTES_URL = "/oapis/router.modelsphere.dev/v1alpha1/routes";
const FLEETS_URL = "/oapis/inference-fleets.modelsphere.dev/v1alpha1/model-fleets";

export interface Model {
  id: string;
  owned_by?: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type ReasoningEffort = "" | "none" | "minimal" | "low" | "medium" | "high";

export interface ChatParams {
  model: string;
  // The gateway route the deployment is published on. Two deployments may serve
  // the same model name; the route is what picks one.
  route?: string;
  system: string;
  temperature: number;
  topP: number;
  maxTokens: number;
  // Optional: NaN, empty or absent means the request does not carry it, so the
  // engine's own default applies.
  seed?: number;
  stop?: string[];
  frequencyPenalty?: number;
  presencePenalty?: number;
  reasoningEffort?: ReasoningEffort;
}

export interface Delta {
  text?: string;
  reasoning?: string;
}

export interface StreamResult {
  text: string;
  reasoning: string;
  // Time to the first token, and the whole request. Both from performance.now()
  // in this tab, so they include the proxy hop -- which is part of what a
  // playground is for.
  ttftMs?: number;
  ms: number;
  promptTokens?: number;
  completionTokens?: number;
  // Prompt tokens served from the engine's prefix cache, when the engine reports
  // usage.prompt_tokens_details.
  cachedTokens?: number;
  aborted: boolean;
}

interface Chunk {
  choices?: { delta?: { content?: string; reasoning_content?: string } }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
  } | null;
  error?: { message?: string } | string;
}

export type InferenceCredential = string | { keyID: string };

// Undefined selects the legacy Console session. An empty pasted key never falls back
// to it. Use the same transport for discovery and inference.
function inferenceFetch(path: string, apiKey: InferenceCredential | undefined, init: RequestInit): Promise<Response> {
  if (apiKey === undefined) return apiFetch(path, init);
  if (typeof apiKey !== "string") {
    if (!apiKey.keyID) return Promise.reject(new ApiError(401, "API key selection required"));
    const headers = new Headers(init.headers);
    headers.set("X-ModelSphere-Key-ID", apiKey.keyID);
    // Cookie authenticates the session. An Authorization header would select Bearer mode.
    return fetch(path, { ...init, headers, credentials: "same-origin" });
  }
  const key = apiKey.trim();
  if (!key) return Promise.reject(new ApiError(401, "API key required"));
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${key}`);
  return fetch(path, { ...init, headers, credentials: "omit" });
}

export const api = {
  models: async (apiKey?: InferenceCredential, signal?: AbortSignal): Promise<Model[]> => {
    const res = await inferenceFetch(`${BASE}/models`, apiKey, {
      headers: { Accept: "application/json" },
      signal,
    });
    if (!res.ok) throw new ApiError(res.status, await errorText(res));
    const body = (await res.json()) as { data?: Model[] };
    return body.data ?? [];
  },

  // targets lists published ModelFleet services when the inference-fleets
  // plugin is installed and readable (using Swiss deployments only for catalog
  // metadata enrichment), and falls back to Swiss deployments otherwise.
  targets: async (): Promise<Target[]> => {
    const [deploymentsRes, routesRes, fleetsRes] = await Promise.allSettled([
      swiss.deployments(1, 100),
      request<{ routes?: RouteModels[] }>("GET", ROUTES_URL),
      request<{ items?: FleetTargetSource[] }>("GET", FLEETS_URL),
    ]);
    if (routesRes.status === "rejected") throw routesRes.reason;
    if (deploymentsRes.status === "rejected" && fleetsRes.status === "rejected") {
      throw deploymentsRes.reason;
    }
    const deployments = deploymentsRes.status === "fulfilled" ? (deploymentsRes.value.deployments ?? []) : [];
    const routes = routesRes.value.routes ?? [];
    const fleets = fleetsRes.status === "fulfilled" ? (fleetsRes.value.items ?? []) : undefined;
    return joinTargets(deployments, routes, fleets);
  },

  // streamChat posts one turn to /v1/chat/completions and reports deltas as
  // they arrive. X-Session-Id pins the conversation to one engine for prefix
  // cache hits; an optional apiKey lets users test a specific Router API key.
  streamChat: async (args: {
    messages: ChatMessage[];
    params: ChatParams;
    sessionId: string;
    apiKey?: InferenceCredential;
    signal: AbortSignal;
    onDelta: (delta: Delta) => void;
  }): Promise<StreamResult> => {
    const { messages, params, sessionId, apiKey, signal, onDelta } = args;
    const started = performance.now();
    const payload = buildPayload(messages, params);

    let res: Response;
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Session-Id": sessionId,
        ...(params.route ? { "X-ModelSphere-Route": params.route } : {}),
      };
      const init: RequestInit = {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal,
      };
      res = await inferenceFetch(`${BASE}/chat/completions`, apiKey, init);
    } catch (err) {
      if (isAbort(err)) return aborted(started);
      throw err;
    }
    if (!res.ok) throw new ApiError(res.status, await errorText(res));
    if (!res.body) throw new ApiError(res.status, getT("playground")("errors.noStream"));

    const out: StreamResult = { text: "", reasoning: "", ms: 0, aborted: false };
    const parser = new SSEParser();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    const consume = (event: string) => {
      if (!event || event === "[DONE]") return;
      let chunk: Chunk;
      try {
        chunk = JSON.parse(event) as Chunk;
      } catch {
        return; // a keep-alive or a frame we do not understand
      }
      if (chunk.error) throw new ApiError(200, errorMessageOf(chunk.error));
      if (chunk.usage) {
        out.promptTokens = chunk.usage.prompt_tokens;
        out.completionTokens = chunk.usage.completion_tokens;
        const cached = chunk.usage.prompt_tokens_details?.cached_tokens;
        if (typeof cached === "number") out.cachedTokens = cached;
      }
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) return;
      const text = delta.content ?? "";
      const reasoning = delta.reasoning_content ?? "";
      if (!text && !reasoning) return;
      if (out.ttftMs === undefined) out.ttftMs = performance.now() - started;
      out.text += text;
      out.reasoning += reasoning;
      onDelta({ text, reasoning });
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const event of parser.feed(decoder.decode(value, { stream: true }))) consume(event);
      }
      const tail = parser.flush();
      if (tail) consume(tail);
    } catch (err) {
      // A model error mid-stream keeps whatever arrived before it.
      if (!isAbort(err)) throw err;
      out.aborted = true;
    }
    out.ms = performance.now() - started;
    return out;
  },
};

// buildPayload is the request body exactly as sent, so View Code can show the
// same thing. include_usage is asked for explicitly: openresty adds it only on
// aggregate routes, and autoconfig's per-model routes are not.
export function buildPayload(messages: ChatMessage[], params: ChatParams): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: params.model,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      ...(params.system ? [{ role: "system", content: params.system }] : []),
      ...messages.map(({ role, content }) => ({ role, content })),
    ],
  };
  if (Number.isFinite(params.temperature)) payload.temperature = params.temperature;
  if (Number.isFinite(params.topP)) payload.top_p = params.topP;
  if (params.maxTokens > 0) payload.max_tokens = params.maxTokens;
  if (params.seed !== undefined && Number.isInteger(params.seed) && params.seed >= 0) payload.seed = params.seed;
  const stop = (params.stop ?? []).filter((s) => s !== "");
  if (stop.length) payload.stop = stop;
  if (params.frequencyPenalty !== undefined && Number.isFinite(params.frequencyPenalty)) payload.frequency_penalty = params.frequencyPenalty;
  if (params.presencePenalty !== undefined && Number.isFinite(params.presencePenalty)) payload.presence_penalty = params.presencePenalty;
  if (params.reasoningEffort) payload.reasoning_effort = params.reasoningEffort;
  return payload;
}

function aborted(started: number): StreamResult {
  return { text: "", reasoning: "", ms: performance.now() - started, aborted: true };
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function errorMessageOf(error: { message?: string } | string): string {
  return typeof error === "string" ? error : error.message || getT("playground")("errors.modelError");
}

// errorText prefers the message an OpenAI-compatible endpoint puts in
// {"error":{"message":…}}, and falls back to whatever body it did send.
async function errorText(res: Response): Promise<string> {
  const raw = await res.text().catch(() => "");
  try {
    const body = JSON.parse(raw) as { error?: { message?: string } | string; message?: string };
    if (body.error) return errorMessageOf(body.error);
    if (body.message) return body.message;
  } catch {
    /* not JSON */
  }
  return raw.slice(0, 300) || res.statusText;
}
