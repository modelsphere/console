// Session and transport. Same-origin: console serves this SPA, its own API and
// every module backend it proxies. The token lives in a cookie (so a reload stays
// logged in and the server can read it on navigations) and is also sent as a
// Bearer header.

import { getT } from "@/shell/i18n";

const TOKEN_COOKIE = "token";
export const CONSOLE_AUTH_ERROR_HEADER = "X-Console-Auth-Error";
const CONSOLE_API = "/oapis/console.modelsphere.dev/v1alpha1";

type SessionExpiredListener = () => void;
const sessionExpiredListeners = new Set<SessionExpiredListener>();

export function subscribeSessionExpired(listener: SessionExpiredListener): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

function sameOriginPathname(input: string): string | null {
  if (input.startsWith("/") && !input.startsWith("//") && !input.startsWith("/\\")) return input.split(/[?#]/, 1)[0];
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "http://localhost";
    const parsed = new URL(input, base);
    return parsed.origin === base ? parsed.pathname : null;
  } catch {
    return null;
  }
}

function isConsoleSessionUnauthorized(input: string, res: Response): boolean {
  if (res.status !== 401) return false;
  const pathname = sameOriginPathname(input);
  if (pathname === null) return false;
  if (res.headers.get(CONSOLE_AUTH_ERROR_HEADER) === "unauthenticated") return true;
  // Backwards-compatible fallback for older Console servers without X-Console-Auth-Error.
  return pathname === `${CONSOLE_API}/me` || pathname === `${CONSOLE_API}/capabilities`;
}

export function getToken(): string {
  const m = document.cookie.match(/(?:^|;\s*)token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : "";
}

export function setToken(token: string) {
  document.cookie = `${TOKEN_COOKIE}=${encodeURIComponent(token)}; path=/; SameSite=Lax`;
}

export function clearToken() {
  document.cookie = `${TOKEN_COOKIE}=; path=/; Max-Age=0; SameSite=Lax`;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function isRetryableError(error: unknown): boolean {
  if ((error instanceof Error || error instanceof DOMException) && error.name === "AbortError") return false;
  if (error instanceof ApiError) {
    return error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return true;
}

// apiFetch is `fetch` with the session attached. Modules whose client was written
// against plain fetch swap it in and change nothing else.
export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const hasCustomAuth = headers.has("Authorization");
  const token = getToken();
  if (token && !hasCustomAuth) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(input, { ...init, headers, credentials: "include" });
  if (!hasCustomAuth && token === getToken() && isConsoleSessionUnauthorized(input, res)) {
    for (const listener of sessionExpiredListeners) listener();
  }
  return res;
}

export async function request<T>(method: string, path: string, body?: unknown, requestHeaders?: HeadersInit, signal?: AbortSignal): Promise<T> {
  const headers = new Headers(requestHeaders);
  headers.set("Accept", "application/json");
  if (body !== undefined) headers.set("Content-Type", "application/json");

  const res = await apiFetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
    } catch {
      /* non-JSON error */
    }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export interface Me {
  name: string;
  groups: string[];
  email?: string;
  isAdmin: boolean;
  permissions: string[];
  requirePasswordReset: boolean;
  // Set when console runs with server.auth.disabled: there is no session to
  // end and no password to change, so the shell hides both.
  authDisabled?: boolean;
  selfAPIKeys?: boolean;
  legacyAPIKeyCleanup?: boolean;
  managedInference?: boolean;
  uid?: string;
}

export interface BackendCapability {
  configured: boolean;
  canRead: boolean;
  canWrite: boolean;
}

export interface Capabilities {
  [backend: string]: BackendCapability;
}

export interface ChangePasswordInput {
  oldPassword: string;
  newPassword: string;
}

// login exchanges credentials for a token at the OAuth2 password-grant endpoint
// (form-encoded, exactly as Rise Global expects) and stores it.
export async function login(username: string, password: string): Promise<void> {
  const form = new URLSearchParams({ grant_type: "password", username, password });
  const unavailable = getT("shell")("login.serviceUnavailable");
  const res = await fetch("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  }).catch(() => {
    throw new ApiError(0, unavailable);
  });
  const body = await res.json().catch(() => {
    throw new ApiError(res.status, unavailable);
  });
  if (!res.ok) {
    const message = res.status === 401 && body?.error === "invalid_grant" ? getT("shell")("login.badCredentials") : unavailable;
    throw new ApiError(res.status, message);
  }
  setToken(body.access_token);
}

export const api = {
  capabilities: (signal?: AbortSignal) => request<Capabilities>("GET", `${CONSOLE_API}/capabilities`, undefined, undefined, signal),
  me: (signal?: AbortSignal) => request<Me>("GET", `${CONSOLE_API}/me`, undefined, undefined, signal),
  changePassword: (passwords: ChangePasswordInput) =>
    request<{ status: string }>("POST", `${CONSOLE_API}/me/password`, passwords),
};
