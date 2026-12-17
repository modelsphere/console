import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, CONSOLE_AUTH_ERROR_HEADER, apiFetch, isRetryableError, login, subscribeSessionExpired } from "@/shell/api";
import { DEFAULT_LOCALE, getT, setLocale, type Locale } from "@/shell/i18n";

afterEach(() => {
  vi.unstubAllGlobals();
  setLocale(DEFAULT_LOCALE);
});

describe.each<Locale>(["en-US", "zh-CN"])("login in %s", (locale) => {
  beforeEach(() => {
    setLocale(locale);
    vi.stubGlobal("document", { cookie: "token=existing" });
  });

  it("keeps invalid credentials generic", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "invalid_grant" }, { status: 401 })));
    await expect(login("missing", "wrong")).rejects.toMatchObject({
      status: 401,
      message: getT("shell")("login.badCredentials"),
    });
    expect(document.cookie).toBe("token=existing");
  });

  it("reports service failures without exposing the response body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "server_error" }, { status: 500 })));
    const message = getT("shell")("login.serviceUnavailable");
    expect(message).not.toBe("login.serviceUnavailable");
    await expect(login("admin", "test-password")).rejects.toMatchObject({
      status: 500,
      message,
    });
    expect(document.cookie).toBe("token=existing");
  });

  it("gives recovery guidance when the browser cannot reach the service", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(login("admin", "test-password")).rejects.toMatchObject({
      status: 0,
      message: getT("shell")("login.serviceUnavailable"),
    });
    expect(document.cookie).toBe("token=existing");
  });

  it("keeps the password grant and stores a successful token", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ access_token: "test/token" }));
    vi.stubGlobal("fetch", fetch);
    await login("name+space", "pass&word");
    expect(fetch).toHaveBeenCalledWith("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=password&username=name%2Bspace&password=pass%26word",
    });
    expect(document.cookie).toBe("token=test%2Ftoken; path=/; SameSite=Lax");
  });
});

describe("session expiry and retry classification", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { cookie: "token=active" });
  });

  it("classifies transient network and 5xx/408/429 errors as retryable, not 4xx or AbortError", () => {
    expect(isRetryableError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryableError(new ApiError(0, "offline"))).toBe(true);
    expect(isRetryableError(new ApiError(408, "timeout"))).toBe(true);
    expect(isRetryableError(new ApiError(429, "rate limited"))).toBe(true);
    expect(isRetryableError(new ApiError(502, "bad gateway"))).toBe(true);
    expect(isRetryableError(new ApiError(503, "unavailable"))).toBe(true);
    expect(isRetryableError(new ApiError(400, "bad request"))).toBe(false);
    expect(isRetryableError(new ApiError(401, "unauthenticated"))).toBe(false);
    expect(isRetryableError(new ApiError(403, "forbidden"))).toBe(false);
    expect(isRetryableError(new ApiError(404, "not found"))).toBe(false);
    expect(isRetryableError(new DOMException("aborted", "AbortError"))).toBe(false);
  });

  it("notifies listeners only for Console session 401s, ignoring business 401s", async () => {
    const onExpired = vi.fn();
    const unsubscribe = subscribeSessionExpired(onExpired);
    try {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response("{}", { status: 401, headers: { [CONSOLE_AUTH_ERROR_HEADER]: "unauthenticated" } }))
        .mockResolvedValueOnce(new Response("{}", { status: 401 }))
        .mockResolvedValueOnce(new Response("{}", { status: 401 }))
        .mockResolvedValueOnce(new Response("{}", { status: 401 }))
        .mockResolvedValueOnce(new Response("{}", { status: 401 }))
        .mockResolvedValueOnce(new Response("{}", { status: 401 }));
      vi.stubGlobal("fetch", fetchMock);

      await apiFetch("/oapis/swiss.modelsphere.dev/v1alpha1/catalog");
      expect(onExpired).toHaveBeenCalledTimes(1);

      await apiFetch("/oapis/console.modelsphere.dev/v1alpha1/capabilities");
      expect(onExpired).toHaveBeenCalledTimes(2);

      // Untagged 401s on password check, Playground, OAuth, or proxied plugin do not fire session expiry.
      await apiFetch("/oapis/console.modelsphere.dev/v1alpha1/me/password");
      await apiFetch("/v1/chat/completions");
      await apiFetch("/oauth/token");
      await apiFetch("/oapis/swiss.modelsphere.dev/v1alpha1/catalog");
      expect(onExpired).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  });

  it("ignores 401s from custom Authorization headers, cross-origin URLs, and rotated tokens", async () => {
    const onExpired = vi.fn();
    const unsubscribe = subscribeSessionExpired(onExpired);
    try {
      const tagged401 = () => new Response("{}", { status: 401, headers: { [CONSOLE_AUTH_ERROR_HEADER]: "unauthenticated" } });
      vi.stubGlobal("fetch", vi.fn(async (input: string) => {
        if (input === "/oapis/console.modelsphere.dev/v1alpha1/me?stale=1") {
          vi.stubGlobal("document", { cookie: "token=newer-session" });
        }
        return tagged401();
      }));

      await apiFetch("/oapis/console.modelsphere.dev/v1alpha1/me", { headers: { Authorization: "Bearer sk-custom" } });
      await apiFetch("https://evil.example/oapis/console.modelsphere.dev/v1alpha1/me");
      await apiFetch("//evil.example/oapis/console.modelsphere.dev/v1alpha1/me");
      await apiFetch("/oapis/console.modelsphere.dev/v1alpha1/me?stale=1");
      expect(onExpired).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });
});
