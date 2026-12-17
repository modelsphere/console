// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSOLE_AUTH_ERROR_HEADER, apiFetch } from "@/shell/api";
import { AuthProvider, useAuth } from "@/shell/auth";
import { CapabilitiesProvider, CapabilityGuard, CapabilityStaleBanner, useCapabilities } from "@/shell/capabilities";
import { Login } from "@/shell/pages/Login";
import { setLocale } from "@/shell/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function testQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retryDelay: 0,
      },
    },
  });
}

async function waitFor(assertion: () => void, timeoutMs = 2000) {
  const start = Date.now();
  for (;;) {
    try {
      await act(async () => {
        await Promise.resolve();
      });
      assertion();
      return;
    } catch (err) {
      if (Date.now() - start >= timeoutMs) throw err;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

describe("CapabilitiesProvider and AuthProvider resilience", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    setLocale("zh-CN");
    document.cookie = "token=active-token; path=/";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it("keeps guarded page mounted and preserves local state when a background refresh fails", async () => {
    let capCalls = 0;
    let shouldFail = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.endsWith("/me")) {
        return Response.json({ name: "alice", uid: "u-1", groups: [], isAdmin: true, permissions: ["*"], requirePasswordReset: false });
      }
      if (input.endsWith("/capabilities")) {
        capCalls += 1;
        if (shouldFail) return new Response("bad gateway", { status: 502 });
        return Response.json({ swiss: { configured: true, canRead: true, canWrite: true } });
      }
      return new Response("not found", { status: 404 });
    }));

    let triggerRetry: () => void = () => undefined;
    function DraftForm() {
      const [draft, setDraft] = useState("initial");
      const { retry } = useCapabilities();
      triggerRetry = retry;
      return (
        <div>
          <input aria-label="draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button type="button" onClick={() => setDraft("edited-yaml")}>edit</button>
        </div>
      );
    }

    const qc = testQueryClient();
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <CapabilitiesProvider>
              <CapabilityStaleBanner />
              <CapabilityGuard capability="swiss">
                <DraftForm />
              </CapabilityGuard>
            </CapabilitiesProvider>
          </AuthProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => expect(container.querySelector("input")?.value).toBe("initial"));
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.querySelector("input")?.value).toBe("edited-yaml");

    // Simulate a transient outage during background refresh.
    shouldFail = true;
    await act(async () => {
      triggerRetry();
    });
    await waitFor(() => expect(container.textContent).toContain("权限状态刷新失败"));
    expect(container.textContent).toContain("HTTP 502");
    expect(container.textContent).not.toContain("模块权限检查失败");
    expect(container.querySelector("input")?.value).toBe("edited-yaml");

    // Recovery clears the stale banner without unmounting the draft.
    shouldFail = false;
    await act(async () => {
      const retryBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "重试");
      retryBtn?.click();
    });
    await waitFor(() => expect(container.textContent).not.toContain("权限状态刷新失败"));
    expect(container.querySelector("input")?.value).toBe("edited-yaml");
    expect(capCalls).toBeGreaterThanOrEqual(3);
  });

  it("blocks cold load on failure and shows detail, then recovers on retry", async () => {
    let capCalls = 0;
    let healthy = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.endsWith("/me")) {
        return Response.json({ name: "alice", uid: "u-1", groups: [], isAdmin: true, permissions: ["*"], requirePasswordReset: false });
      }
      if (input.endsWith("/capabilities")) {
        capCalls += 1;
        if (!healthy) return new Response("unavailable", { status: 503 });
        return Response.json({ swiss: { configured: true, canRead: true, canWrite: true } });
      }
      return new Response("not found", { status: 404 });
    }));

    const qc = testQueryClient();
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <CapabilitiesProvider>
              <CapabilityGuard capability="swiss">
                <div>protected-content</div>
              </CapabilityGuard>
            </CapabilitiesProvider>
          </AuthProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => expect(container.textContent).toContain("模块权限检查失败"));
    expect(container.textContent).toContain("HTTP 503");
    expect(container.textContent).not.toContain("protected-content");
    expect(capCalls).toBe(3); // initial attempt + 2 retries

    healthy = true;
    await act(async () => {
      const retryBtn = [...container.querySelectorAll("button")].find((b) => b.textContent === "重试");
      retryBtn?.click();
    });
    await waitFor(() => expect(container.textContent).toContain("protected-content"));
  });

  it("enforces revoked access immediately when a refresh succeeds with canRead false", async () => {
    let canRead = true;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.endsWith("/me")) {
        return Response.json({ name: "alice", uid: "u-1", groups: [], isAdmin: false, permissions: [], requirePasswordReset: false });
      }
      if (input.endsWith("/capabilities")) {
        return Response.json({ swiss: { configured: true, canRead, canWrite: false } });
      }
      return new Response("not found", { status: 404 });
    }));

    let triggerRetry: () => void = () => undefined;
    function Content() {
      triggerRetry = useCapabilities().retry;
      return <div>secret-module</div>;
    }

    const qc = testQueryClient();
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <CapabilitiesProvider>
              <CapabilityGuard capability="swiss">
                <Content />
              </CapabilityGuard>
            </CapabilitiesProvider>
          </AuthProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => expect(container.textContent).toContain("secret-module"));
    canRead = false;
    await act(async () => {
      triggerRetry();
    });
    await waitFor(() => expect(container.textContent).toContain("你没有访问该模块的权限"));
    expect(container.textContent).not.toContain("secret-module");
  });

  it("marks sessionExpired, clears token and query cache on Console 401", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input.endsWith("/me")) {
        return Response.json({ name: "alice", uid: "u-1", groups: [], isAdmin: true, permissions: ["*"], requirePasswordReset: false });
      }
      if (input.endsWith("/capabilities")) {
        return Response.json({ swiss: { configured: true, canRead: true, canWrite: true } });
      }
      return new Response("{}", { status: 401, headers: { [CONSOLE_AUTH_ERROR_HEADER]: "unauthenticated" } });
    }));

    function Status() {
      const { me, sessionExpired } = useAuth();
      return <div data-user={me?.name ?? ""} data-expired={String(sessionExpired)} />;
    }

    const qc = testQueryClient();
    qc.setQueryData(["users"], { items: [{ name: "alice" }] });
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <CapabilitiesProvider>
              <Status />
            </CapabilitiesProvider>
          </AuthProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => expect(container.querySelector("[data-user]")?.getAttribute("data-user")).toBe("alice"));
    await act(async () => {
      await apiFetch("/oapis/iam.theriseunion.io/v1alpha1/users");
    });
    await waitFor(() => expect(container.querySelector("[data-expired]")?.getAttribute("data-expired")).toBe("true"));
    expect(container.querySelector("[data-user]")?.getAttribute("data-user")).toBe("");
    expect(document.cookie).not.toContain("active-token");
    expect(qc.getQueryData(["users"])).toBeUndefined();
  });

  it("does not set sessionExpired on initial unauthenticated mount", async () => {
    document.cookie = "token=; path=/; Max-Age=0";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401, headers: { [CONSOLE_AUTH_ERROR_HEADER]: "unauthenticated" } })));

    function Status() {
      const { me, loading, sessionExpired } = useAuth();
      return <div data-loading={String(loading)} data-user={me?.name ?? ""} data-expired={String(sessionExpired)} />;
    }

    const qc = testQueryClient();
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <Status />
          </AuthProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => expect(container.querySelector("[data-loading]")?.getAttribute("data-loading")).toBe("false"));
    expect(container.querySelector("[data-expired]")?.getAttribute("data-expired")).toBe("false");
  });

  it("shows the session-expired notice on Login when redirected with reason=expired", async () => {
    document.cookie = "token=; path=/; Max-Age=0";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401, headers: { [CONSOLE_AUTH_ERROR_HEADER]: "unauthenticated" } })));

    await act(async () => {
      root.render(
        <QueryClientProvider client={testQueryClient()}>
          <AuthProvider>
            <MemoryRouter initialEntries={["/login?redirect=%2Finference-fleets%2Fnew&reason=expired"]}>
              <Login />
            </MemoryRouter>
          </AuthProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => expect(container.textContent).toContain("登录会话已过期，请重新登录。"));
  });
});
