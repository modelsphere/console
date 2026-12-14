// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getLocale, setLocale } from "@/shell/i18n";
import { ApiKeys } from "./ApiKeys";
import type { ApiKey } from "./api";

const auth = vi.hoisted(() => ({ cleanup: false }));
vi.mock("@/shell/auth", () => ({
  useAuth: () => ({ me: { name: "bob", uid: "bob-uid", selfAPIKeys: true, legacyAPIKeyCleanup: auth.cleanup } }),
}));

const locale = getLocale();
let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  auth.cleanup = false;
  setLocale(locale);
  vi.unstubAllGlobals();
});

function button(text: string, within: ParentNode = document): HTMLButtonElement {
  const el = [...within.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  if (!el) throw new Error(`Button not found: ${text}`);
  return el;
}

async function rowAction(text: string, within: ParentNode) {
  const inline = [...within.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  if (inline) {
    await act(async () => inline.click());
    return;
  }
  const more = within.querySelector<HTMLButtonElement>('[data-slot="row-actions"] button[aria-label]');
  if (!more) throw new Error(`Row action not found: ${text}`);
  await act(async () => more.click());
  await waitForView(() => expect([...document.querySelectorAll('[role="menuitem"]')].some((node) => node.textContent?.trim() === text)).toBe(true));
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) => node.textContent?.trim() === text)!;
  await act(async () => item.click());
}

function inputValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function waitForView(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    check();
  });
}

it("creates a key by Fleet UID, replaces its scope, clears it, and deletes only the selected key", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en-US");
  const plaintext = "ms_example_single_use";
  const active = { fleetUID: "fleet-new", fleetName: "qwen-prod", defaultName: "qwen-chat", namespace: "models" };
  const removed = { fleetUID: "fleet-old", fleetName: "old", defaultName: "old-model", namespace: "models" };
  const existing: ApiKey = {
    id: "existing",
    name: "To edit",
    createdAt: "2026-11-30T10:00:00Z",
    createdBy: "bob",
    maskedValue: "ms_exis***",
    fleetUIDs: [removed.fleetUID],
    revision: 4,
    fleets: [{ ...removed, state: "pending" }],
    expired: false,
  };
  const fresh: ApiKey = { ...existing, id: "created", name: "New key", fleetUIDs: [active.fleetUID], fleets: [{ ...active, state: "effective" }], revision: 1 };
  let list = [existing];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/me/apikeys/scope-options")) {
      return Response.json({ items: [active] });
    }
    if (init.method === "POST") {
      list = [...list, fresh];
      return Response.json({ ...fresh, value: plaintext }, { status: 201 });
    }
    if (init.method === "PATCH") {
      const fleetUIDs = JSON.parse(String(init.body)).fleetUIDs as string[];
      const updated = { ...existing, fleetUIDs, fleets: fleetUIDs.map(() => ({ ...active, state: "effective" })), revision: list[0].revision! + 1 };
      list = [updated, fresh];
      return Response.json(updated);
    }
    if (init.method === "DELETE") {
      list = list.filter(({ id }) => id !== "existing");
      return new Response(null, { status: 204 });
    }
    return Response.json({ items: list });
  });
  vi.stubGlobal("fetch", fetchMock);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  cleanup = () => {
    act(() => root.unmount());
    client.clear();
    host.remove();
  };
  await act(async () => root.render(<QueryClientProvider client={client}><ApiKeys /></QueryClientProvider>));
  await waitForView(() => expect(host.textContent).toContain("To edit"));
  await act(async () => button("New API key").click());
  const name = document.querySelector<HTMLInputElement>("#apikey-name")!;
  await act(async () => inputValue(name, "New key"));
  const select = (name: string) => [...document.querySelectorAll("label")].find((el) => el.textContent?.includes(name))!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await waitForView(() => expect(document.body.textContent).toContain("models/qwen-prod"));
  await act(async () => select("qwen-chat").click());
  await act(async () => button("Create").click());
  await waitForView(() => expect(document.body.textContent).toContain(plaintext));
  expect(JSON.parse(String(fetchMock.mock.calls.find(([, init]) => init.method === "POST")?.[1].body))).toMatchObject({
    name: "New key",
    fleetUIDs: [active.fleetUID],
  });
  const post = fetchMock.mock.calls.find(([, init]) => init.method === "POST")?.[1];
  expect(new Headers(post?.headers).get("Idempotency-Key")).toBeTruthy();
  expect(JSON.parse(String(post?.body))).not.toHaveProperty("models");
  await act(async () => button("I have saved it").click());
  expect(document.body.textContent).not.toContain(plaintext);
  expect(client.getMutationCache().getAll().some(({ state }) => state.data !== undefined)).toBe(false);

  const row = [...host.querySelectorAll("tr")].find((el) => el.textContent?.includes("To edit"))!;
  await rowAction("Modify authorized scope", row);
  await waitForView(() => expect(document.body.textContent).toContain("Unavailable"));
  await act(async () => select("old-model").click());
  await act(async () => select("qwen-chat").click());
  await act(async () => button("Save").click());
  await waitForView(() => expect(document.querySelector("#apikey-scope")).toBeNull());
  const patch = fetchMock.mock.calls.find(([, init]) => init.method === "PATCH")?.[1];
  expect(new Headers(patch?.headers).get("If-Match")).toBe('"4"');
  expect(JSON.parse(String(patch?.body))).toEqual({ fleetUIDs: [active.fleetUID] });

  await rowAction("Modify authorized scope", row);
  await waitForView(() => expect(select("qwen-chat").checked).toBe(true));
  await act(async () => select("qwen-chat").click());
  await act(async () => button("Save").click());
  await waitForView(() => expect(document.querySelector("#apikey-scope")).toBeNull());
  expect(JSON.parse(String(fetchMock.mock.calls.filter(([, init]) => init.method === "PATCH").at(-1)?.[1].body))).toEqual({ fleetUIDs: [] });
  await rowAction("Delete", row);
  const dialog = document.querySelector('[role="alertdialog"]')!;
  await act(async () => inputValue(dialog.querySelector("input")!, "To edit"));
  const confirm = [...dialog.querySelectorAll("button")].find((el) => /delete/i.test(el.textContent ?? ""))!;
  await act(async () => confirm.click());
  await waitForView(() => expect(host.textContent).not.toContain("To edit"));
  expect(host.textContent).toContain("New key");
  expect(fetchMock.mock.calls.find(([url, init]) => url.endsWith("/apikeys/existing") && init.method === "DELETE")).toBeDefined();
});

it("keeps the legacy inventory and cleanup separate from owner-scoped keys", async () => {
  auth.cleanup = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en-US");
  const base = "/oapis/router.modelsphere.dev/v1alpha1";
  const record = { id: "legacy", name: "Before migration", maskedValue: "ms_lega***", createdAt: "2026-11-30T00:00:00Z" };
  let deleted = false;
  const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
    if (path === `${base}/me/apikeys` && init.method === "GET") {
      return Response.json({ items: [{ ...record, id: "owned", name: "My replacement" }] });
    }
    if (path === `${base}/apikeys` && init.method === "GET") {
      return Response.json({ items: deleted ? [] : [record] });
    }
    expect([path, init.method]).toEqual([`${base}/apikeys/legacy`, "DELETE"]);
    deleted = true;
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetchMock);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient();
  cleanup = () => {
    act(() => root.unmount());
    client.clear();
    host.remove();
  };
  await act(async () => root.render(<QueryClientProvider client={client}><ApiKeys /></QueryClientProvider>));
  await waitForView(() => expect(host.textContent).toContain("My replacement"));
  await act(async () => button("Legacy API Keys").click());
  await waitForView(() => expect(host.textContent).toContain("Before migration"));
  expect(host.textContent).not.toContain("My replacement");
  expect(host.textContent).not.toContain("New API key");
  await act(async () => button("View authorized scope", host).click());
  await waitForView(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain("All models"));
  expect(document.querySelector('[role="dialog"] input[type="checkbox"]')).toBeNull();
  await act(async () => button("Close", document.querySelector('[role="dialog"]')!).click());
  await act(async () => button("Delete", host).click());
  const confirmation = document.querySelector('[role="alertdialog"]')!;
  await act(async () => inputValue(confirmation.querySelector("input")!, record.name));
  await act(async () => button("Delete", confirmation).click());
  await waitForView(() => expect(host.textContent).not.toContain("Before migration"));
  expect(deleted).toBe(true);
  await act(async () => button("My API Keys").click());
  await waitForView(() => expect(host.textContent).toContain("My replacement"));
});

it("reuses the issuance request ID after a lost response without exposing the key twice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en-US");
  const ids: string[] = [];
  const record = { id: "replayed", name: "Recovered", maskedValue: "ms_repl***", fleetUIDs: [], fleets: [], revision: 1,
    createdAt: "2026-11-30T10:00:00Z", expired: false };
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === "POST") {
      ids.push(new Headers(init.headers).get("Idempotency-Key")!);
      expect(JSON.parse(String(init.body)).fleetUIDs).toEqual([]);
      if (ids.length === 1) throw new TypeError("Response lost");
      return Response.json(record);
    }
    return Response.json({ items: path.endsWith("scope-options") || !ids.length ? [] : [record] });
  }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  cleanup = () => { act(() => root.unmount()); client.clear(); host.remove(); };
  await act(async () => root.render(<QueryClientProvider client={client}><ApiKeys /></QueryClientProvider>));
  await act(async () => button("New API key").click());
  await act(async () => inputValue(document.querySelector("#apikey-name")!, record.name));
  await act(async () => button("Create").click());
  await waitForView(() => expect(document.body.textContent).toContain("Response lost"));
  await act(async () => button("Create").click());
  await waitForView(() => expect(document.body.textContent).toContain("This key was already issued"));
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);
  expect(document.querySelector('[role="dialog"] code')).toBeNull();
});

it("uses the returned revision when reopening an edit before list refresh completes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en-US");
  const f = { fleetUID: "uid-new", fleetName: "new", namespace: "models", defaultName: "chat" };
  const record: ApiKey = { id: "one", name: "Quick edit", maskedValue: "ms_1234***", revision: 1,
    createdAt: "2026-11-30T00:00:00Z", createdBy: "bob", expired: false, fleetUIDs: [], fleets: [] };
  let server = record;
  let listReads = 0;
  const pendingLists: ((response: Response) => void)[] = [];
  const etags: (string | null)[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith("scope-options")) return Response.json({ items: [f] });
    if (init.method === "PATCH") {
      const etag = new Headers(init.headers).get("If-Match");
      etags.push(etag);
      if (etag !== `"${server.revision}"`) return Response.json({ error: "Scope changed" }, { status: 412 });
      const { fleetUIDs } = JSON.parse(String(init.body)) as { fleetUIDs: string[] };
      server = { ...server, revision: server.revision! + 1, fleetUIDs, fleets: fleetUIDs.map(() => ({ ...f, state: "effective" })) };
      return Response.json(server);
    }
    if (listReads++ === 0) return Response.json({ items: [record] });
    return new Promise<Response>(resolve => pendingLists.push(resolve));
  }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const keysQuery = ["router", "apikeys", true, "bob-uid"];
  const otherOwnerQuery = ["router", "apikeys", true, "other-uid"];
  const legacyQuery = ["router", "apikeys", false, "bob-uid"];
  const untouched = { items: [{ ...record, revision: 99 }] };
  client.setQueryData(otherOwnerQuery, untouched);
  client.setQueryData(legacyQuery, untouched);
  cleanup = () => { act(() => root.unmount()); client.clear(); host.remove(); };
  const cachedRevision = () => client.getQueryData<{ items: ApiKey[] }>(keysQuery)?.items[0].revision;
  await act(async () => root.render(<QueryClientProvider client={client}><ApiKeys /></QueryClientProvider>));
  await waitForView(() => expect(host.textContent).toContain("Quick edit"));
  await rowAction("Modify authorized scope", host);
  await waitForView(() => expect(document.querySelector('#apikey-scope input[type="checkbox"]')).not.toBeNull());
  await act(async () => { void client.invalidateQueries({ queryKey: keysQuery, exact: true }); });
  await waitForView(() => expect(pendingLists).toHaveLength(1));
  await act(async () => document.querySelector<HTMLInputElement>('#apikey-scope input[type="checkbox"]')!.click());
  await act(async () => button("Save").click());
  await waitForView(() => expect(document.querySelector("#apikey-scope")).toBeNull());
  expect(cachedRevision()).toBe(2);
  await waitForView(() => expect(pendingLists).toHaveLength(2));
  await act(async () => pendingLists[0](Response.json({ items: [record] })));
  expect(cachedRevision()).toBe(2);

  await rowAction("Modify authorized scope", host);
  await waitForView(() => expect(document.querySelector<HTMLInputElement>('#apikey-scope input[type="checkbox"]')?.checked).toBe(true));
  await act(async () => document.querySelector<HTMLInputElement>('#apikey-scope input[type="checkbox"]')!.click());
  await act(async () => button("Save").click());
  await waitForView(() => expect(document.querySelector("#apikey-scope")).toBeNull());
  expect(etags).toEqual(['"1"', '"2"']);
  expect(cachedRevision()).toBe(3);
  await waitForView(() => expect(pendingLists).toHaveLength(3));
  await act(async () => pendingLists[1](Response.json({ items: [{ ...record, revision: 2 }] })));
  expect(cachedRevision()).toBe(3);
  await act(async () => pendingLists[2](Response.json({ items: [server] })));
  expect(client.getQueryData(otherOwnerQuery)).toEqual(untouched);
  expect(client.getQueryData(legacyQuery)).toEqual(untouched);
});

it("views an expired key's latest authorized scope without offering edits or submitting changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en-US");
  const record: ApiKey = {
    id: "expired-key", name: "Expired service", maskedValue: "ms_expi***", revision: 2,
    createdAt: "2026-11-30T00:00:00Z", createdBy: "bob", expired: true,
    fleetUIDs: [], fleets: [],
  };
  const current: ApiKey = {
    ...record, revision: 3, fleetUIDs: ["fresh-uid"],
    fleets: [{ fleetUID: "fresh-uid", fleetName: "fresh-fleet", namespace: "models", defaultName: "fresh-model", state: "pending" }],
  };
  const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
    expect(init.method).toBe("GET");
    if (path.endsWith("/me/apikeys/expired-key")) return Response.json(current);
    expect(path).toBe("/oapis/router.modelsphere.dev/v1alpha1/me/apikeys");
    return Response.json({ items: [record] });
  });
  vi.stubGlobal("fetch", fetchMock);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cleanup = () => { act(() => root.unmount()); client.clear(); host.remove(); };
  await act(async () => root.render(<QueryClientProvider client={client}><ApiKeys /></QueryClientProvider>));
  await waitForView(() => expect(host.textContent).toContain(record.name));
  expect(host.textContent).not.toContain("Modify authorized scope");
  await act(async () => button("View authorized scope", host).click());
  await waitForView(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain("fresh-model"));
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("models/fresh-fleet");
  expect(dialog.textContent).toContain("Syncing");
  expect(dialog.querySelector('input[type="checkbox"]')).toBeNull();
  expect([...dialog.querySelectorAll("button")].some((el) => el.textContent?.trim() === "Save")).toBe(false);
  expect(fetchMock.mock.calls.some(([path]) => path.endsWith("/me/apikeys/expired-key"))).toBe(true);
  expect(fetchMock.mock.calls.some(([path]) => path.endsWith("/scope-options"))).toBe(false);
  expect(fetchMock.mock.calls.some(([, init]) => init.method !== "GET")).toBe(false);
});

it("reloads a concurrently changed scope before retrying an edit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en-US");
  const f = { fleetUID: "uid-new", fleetName: "new", namespace: "models", defaultName: "chat" };
  const record = { id: "one", name: "Shared tab", maskedValue: "ms_1234***", revision: 1,
    createdAt: "2026-11-30T00:00:00Z", fleetUIDs: [], fleets: [] };
  const etags: (string | null)[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith("scope-options")) return Response.json({ items: [f] });
    if (init.method === "PATCH") {
      etags.push(new Headers(init.headers).get("If-Match"));
      return etags.length === 1 ? Response.json({ error: "Scope changed" }, { status: 412 }) : Response.json({ ...record, revision: 3 });
    }
    if (path.endsWith("/one")) return Response.json({ ...record, revision: 2, fleetUIDs: [f.fleetUID], fleets: [{ ...f, state: "pending" }] });
    return Response.json({ items: [{ ...record, revision: etags.length ? 2 : 1 }] });
  }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  cleanup = () => { act(() => root.unmount()); client.clear(); host.remove(); };
  await act(async () => root.render(<QueryClientProvider client={client}><ApiKeys /></QueryClientProvider>));
  await waitForView(() => expect(host.textContent).toContain("Shared tab"));
  await rowAction("Modify authorized scope", host);
  await act(async () => button("Save").click());
  await waitForView(() => expect(document.body.textContent).toContain("Load latest scope"));
  await waitForView(() => expect(client.getQueryData<{ items: ApiKey[] }>(["router", "apikeys", true, "bob-uid"])?.items[0].revision).toBe(2));
  expect(etags).toEqual(['"1"']);
  expect(button("Save").disabled).toBe(true);
  await act(async () => button("Load latest scope").click());
  await waitForView(() => expect(document.querySelector<HTMLInputElement>('#apikey-scope input[type="checkbox"]')?.checked).toBe(true));
  await act(async () => button("Save").click());
  await waitForView(() => expect(document.querySelector("#apikey-scope")).toBeNull());
  expect(etags).toEqual(['"1"', '"2"']);
});
