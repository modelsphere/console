// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat } from "./Chat";
import type { Target } from "./targets";

const state = vi.hoisted(() => ({ targets: [] as Target[], params: { model: "", route: undefined as string | undefined } }));
vi.mock("./components/ModelSelect", () => ({
  useModels: () => ({ data: state.targets, isSuccess: true }),
  useTarget: (id: string) => state.targets.find((target) => target.id === id && target.ready),
  ModelSelect: ({ value }: { value: string }) => <output data-selection>{value}</output>,
  NoModels: () => <p>No models</p>,
}));
vi.mock("@/shell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shell")>();
  return {
    ...actual,
    useAuth: () => ({ me: { uid: "u-1", name: "tester", managedInference: false } }),
  };
});
vi.mock("./components/AuthKeySelect", () => ({ AuthKeySelect: () => null, ManagedKeySelect: () => null }));
vi.mock("./components/ParamsPanel", () => ({ ParamsPanel: () => null }));
vi.mock("./components/ViewCode", () => ({ ViewCode: () => null }));
vi.mock("./components/Transcript", () => ({ Transcript: () => null }));
vi.mock("./components/Composer", () => ({ Composer: ({ disabled }: { disabled: boolean }) => <button data-send disabled={disabled}>Send</button> }));
vi.mock("./useChat", () => ({
  useChat: (params: typeof state.params) => {
    state.params = params;
    return { turns: [], sessionId: "test-session", clear: vi.fn(), streaming: false };
  },
  historyOf: () => [],
  modelsHint: () => "error",
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); state.targets = []; });

async function mount(query = "") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const render = () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/playground${query}`]}><Chat /></MemoryRouter></QueryClientProvider>);
  cleanup = () => { act(() => root.unmount()); client.clear(); host.remove(); };
  await act(async () => { render(); });
  return { host, render };
}
const first: Target = { id: "external:custom/models/one", kind: "external", label: "Friendly", model: "engine", route: "gateway-one", ready: true };
const second: Target = { ...first, id: "external:custom/models/two", route: "gateway-two" };

describe("Chat target selection", () => {
  it("selects a ready target and sends model and route independently", async () => {
    state.targets = [first, second];
    const { host } = await mount("?model=engine&route=gateway-two");
    expect(host.querySelector("[data-selection]")?.textContent).toBe(second.id);
    expect(state.params).toMatchObject({ model: "engine", route: "gateway-two" });
    expect(host.querySelector<HTMLButtonElement>("[data-send]")?.disabled).toBe(false);
  });

  it("selects the next ready target when the previous provider target disappears", async () => {
    state.targets = [first, second];
    const { host, render } = await mount();
    expect(host.querySelector("[data-selection]")?.textContent).toBe(first.id);
    state.targets = [second];
    await act(async () => { render(); });
    expect(host.querySelector("[data-selection]")?.textContent).toBe(second.id);
    expect(state.params.route).toBe("gateway-two");
  });

  it("disables chat when no ready targets exist", async () => {
    state.targets = [{ ...first, ready: false }];
    const { host } = await mount();
    expect(state.params.model).toBe("");
    expect(host.querySelector<HTMLButtonElement>("[data-send]")?.disabled).toBe(true);
  });
});
