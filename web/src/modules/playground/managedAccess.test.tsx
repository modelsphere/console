// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { MANUAL, managedTargets, useManagedAccess } from "./managedAccess";
import { api } from "./api";

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("lists only selectable scopes and greys out unsynced fleets", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => Response.json({
    items: path.endsWith("scope-options") ? ["a", "b"].map(fleetUID => ({ fleetUID, defaultName: fleetUID })) :
      ["a", "b", "other"].map(uid => ({ metadata: { uid, generation: 1 }, status: {
        observedGeneration: 1, conditions: ["Ready", "GatewaySynced"].map(type => ({
          type, observedGeneration: 1, status: uid === "b" && type === "GatewaySynced" ? "False" : "True",
        })),
      } })),
  })));
  expect((await managedTargets()).map(m => [m.id, m.ready])).toEqual([["a", true], ["b", false]]);
});

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  cleanup = () => { act(() => root.unmount()); client.clear(); };
  let state!: ReturnType<typeof useManagedAccess>;
  function Probe({ id }: { id: string }) {
    state = useManagedAccess("user", { id, model: id, label: id, kind: "router", ready: true });
    return null;
  }
  const select = async (id: string) => act(async () => {
    root.render(<QueryClientProvider client={client}><Probe id={id} /></QueryClientProvider>);
  });
  const wait = async (check: () => void) => vi.waitFor(async () => {
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    check();
  }, { timeout: 2500 });
  return { select, wait, current: () => state, client };
}

it("keeps a matching key across models and blocks missing, multiple and pending choices", async () => {
  const keys: Record<string, string[]> = { a: ["one"], b: ["one", "two"], c: ["two", "three"], d: [] };
  vi.stubGlobal("fetch", async (path: string) => {
    const fleetUID = new URL(path, "http://localhost").searchParams.get("fleetUID")!;
    if (fleetUID === "pending") return new Promise(() => {});
    return Response.json({ fleetUID, defaultName: fleetUID, keys: keys[fleetUID].map(id => ({ id })) });
  });
  const { select, wait, current } = mount();
  for (const id of ["a", "b", "c", "d"]) {
    await select(id);
    await wait(() => expect(current().access.isSuccess).toBe(true));
    expect(current().credential).toEqual(["a", "b"].includes(id) ? { keyID: "one" } : undefined);
    if (id === "c") {
      await act(async () => current().choose("two"));
      expect(current().credential).toEqual({ keyID: "two" });
    }
  }
  await select("a");
  await wait(() => expect(current().credential).toEqual({ keyID: "one" }));
  await select("pending");
  expect(current().credential).toBeUndefined();
});

it("checks pasted keys against the selected model and invalidates immediately on edit", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ fleetUID: "a", defaultName: "a", keys: [] }));
  const models = vi.spyOn(api, "models").mockResolvedValueOnce([{ id: "other" }]).mockResolvedValueOnce([{ id: "a" }]);
  const { select, wait, current, client } = mount();
  await select("a");
  await act(async () => { current().choose(MANUAL); current().setInput("denied-token"); });
  await wait(() => expect(current().status).toBe("denied"));
  expect(current().credential).toBeUndefined();
  await act(async () => current().setInput("valid-token"));
  await wait(() => expect(current().credential).toBe("valid-token"));
  await act(async () => current().setInput("changed"));
  expect(current().credential).toBeUndefined();
  expect(models).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(client.getQueryCache().getAll().map(q => q.queryKey))).not.toContain("valid-token");
});
