// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { Boxes, FlaskConical, Layers } from "lucide-react";
import { afterEach, describe, expect, it } from "vitest";
import { Sidebar } from "./Sidebar";
import type { NavGroup } from "./module";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

describe("Sidebar async plugin default expansion", () => {
  it("switches the initially expanded group on / when an earlier plugin group loads", async () => {
    const overview: NavGroup = {
      id: "console/overview",
      paths: ["/"],
      items: [{ to: "/", label: "Overview", ns: "shell", key: "overview", icon: Boxes, end: true }],
    };
    const playground: NavGroup = {
      id: "console/playground",
      title: "Playground",
      ns: "shell",
      icon: FlaskConical,
      paths: ["/playground", "/playground/*"],
      items: [{ to: "/playground", label: "Chat", ns: "playground", key: "index", icon: FlaskConical, end: true }],
    };
    const inferences: NavGroup = {
      id: "console/inferences",
      title: "模型与推理",
      ns: "shell",
      icon: Layers,
      paths: ["/inferences", "/inferences/*"],
      items: [{ to: "/inferences/catalog", label: "模型库", ns: "inference-fleets", key: "catalog", icon: Layers, end: true }],
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanup = () => {
      act(() => root.unmount());
      host.remove();
    };

    const renderWith = async (groups: NavGroup[]) => {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={["/"]}>
            <Sidebar groups={groups} collapsed={false} />
          </MemoryRouter>,
        );
      });
    };

    // Initial render before async plugins finish: Playground is the first titled group.
    await renderWith([overview, playground]);
    expect(host.querySelector('button[aria-expanded="true"]')?.textContent).toContain("Playground");

    // Once inference-fleets loads ahead of Playground, the sidebar should expand it automatically.
    await renderWith([overview, inferences, playground]);
    const expanded = [...host.querySelectorAll('button[aria-expanded="true"]')];
    expect(expanded).toHaveLength(1);
    expect(expanded[0]?.textContent).toMatch(/Models & Inference|模型与推理/);
  });
});
