// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { Boxes } from "lucide-react";
import { afterEach, describe, expect, it } from "vitest";
import { ApplicationLauncher, filterApplications, isLauncherShortcut } from "./ApplicationLauncher";
import { getLocale, setLocale } from "./i18n";
import type { ApplicationItem } from "./applications";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const locale = getLocale();
let mounted: { root: Root; host: HTMLDivElement } | null = null;

afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.host.remove();
    mounted = null;
  }
  setLocale(locale);
});

function render(items: ApplicationItem[], pathname = "/") {
  return renderToStaticMarkup(<MemoryRouter initialEntries={[pathname]}><ApplicationLauncher items={items} /></MemoryRouter>);
}

function mount(items: ApplicationItem[], pathname = "/") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[pathname]}>
        <header style={{ height: "56px" }}>
          <ApplicationLauncher items={items} />
        </header>
      </MemoryRouter>,
    );
  });
  mounted = { root, host };
  return host;
}

describe("application launcher", () => {
  it("does not show an empty control", () => {
    expect(render([])).toBe("");
  });

  it("hides the control if the only application opts out of the launcher", () => {
    const items: ApplicationItem[] = [
      { id: "console", ns: "shell", scope: "console", label: "Console", icon: Boxes, to: "/", paths: ["/"] },
      { id: "example/platform", ns: "example", scope: "platform", label: "Settings", icon: Boxes, to: "/settings", paths: ["/settings"], launcher: false },
    ];
    expect(render(items, "/settings")).toBe("");
  });

  it.each(["zh-CN", "en-US"] as const)("renders a localized icon-only trigger in %s", language => {
    setLocale(language);
    const html = render([{ id: "example/platform", ns: "example", scope: "platform", label: "Example", icon: Boxes, to: "/example", paths: ["/example"] }]);
    expect(html).toContain('id="application-launcher-trigger"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain(`aria-label="${language === "zh-CN" ? "应用" : "Applications"}"`);
    expect(html).toContain('aria-keyshortcuts="Meta+/ Control+/"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-open="false"');
    expect(html).not.toContain(">Applications<");
    expect(html).not.toContain(">应用<");
  });

  it("shows the current application in accessible metadata without rendering a text label", () => {
    setLocale("en-US");
    const items: ApplicationItem[] = [
      { id: "console", ns: "shell", scope: "console", label: "Console", icon: Boxes, to: "/", paths: ["/"] },
      { id: "example/cluster", ns: "example", scope: "cluster", label: "Cluster Tools", icon: Boxes, to: "/example", paths: ["/example"] },
    ];
    const clusterHtml = render(items, "/example/pods/42");
    const consoleHtml = render(items, "/inferences");
    expect(clusterHtml).toContain('title="Applications: Cluster Tools"');
    expect(clusterHtml).toContain('aria-label="Applications: Cluster Tools"');
    expect(clusterHtml).not.toContain(">Cluster Tools<");
    expect(consoleHtml).toContain('title="Applications: ModelSphere"');
    expect(consoleHtml).toContain('aria-label="Applications: ModelSphere"');
    expect(consoleHtml).not.toContain(">ModelSphere<");
  });

  it("toggles the full-screen panel below the header and swaps the trigger icon to close while open", () => {
    setLocale("en-US");
    const items: ApplicationItem[] = [
      { id: "console", ns: "shell", scope: "console", label: "Console", icon: Boxes, to: "/", paths: ["/"] },
      { id: "example/cluster", ns: "example", scope: "cluster", label: "Cluster Tools", icon: Boxes, to: "/example", paths: ["/example"] },
    ];
    mount(items, "/inferences");
    const trigger = document.getElementById("application-launcher-trigger") as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(document.getElementById("application-launcher-panel")).toBeNull();
    expect(trigger.dataset.open).toBe("false");

    act(() => { trigger.click(); });
    const panel = document.getElementById("application-launcher-panel");
    expect(panel).not.toBeNull();
    expect(trigger.dataset.open).toBe("true");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-label")).toBe("Close");
    const [gridIcon, closeIcon] = Array.from(trigger.querySelectorAll("svg"));
    expect(gridIcon?.getAttribute("data-visible")).toBe("false");
    expect(closeIcon?.getAttribute("data-visible")).toBe("true");

    act(() => { trigger.click(); });
    expect(document.getElementById("application-launcher-panel")).toBeNull();
    expect(trigger.dataset.open).toBe("false");
    expect(trigger.getAttribute("aria-label")).toBe("Applications: ModelSphere");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", metaKey: true, cancelable: true }));
    });
    expect(document.getElementById("application-launcher-panel")).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(document.getElementById("application-launcher-panel")).toBeNull();
  });

  it("matches Cmd+/ and Ctrl+/ while ignoring modified, repeated, or composing events", () => {
    const base = { key: "/", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, repeat: false };
    expect(isLauncherShortcut({ ...base, metaKey: true })).toBe(true);
    expect(isLauncherShortcut({ ...base, ctrlKey: true })).toBe(true);
    expect(isLauncherShortcut(base)).toBe(false);
    expect(isLauncherShortcut({ ...base, metaKey: true, shiftKey: true })).toBe(false);
    expect(isLauncherShortcut({ ...base, metaKey: true, altKey: true })).toBe(false);
    expect(isLauncherShortcut({ ...base, metaKey: true, repeat: true })).toBe(false);
    expect(isLauncherShortcut({ ...base, metaKey: true, isComposing: true })).toBe(false);
    expect(isLauncherShortcut({ ...base, metaKey: true, key: "k" })).toBe(false);
  });

  it("filters applications by localized label, fallback label, or id", () => {
    const items: ApplicationItem[] = [
      { id: "console", ns: "shell", scope: "console", label: "Console", icon: Boxes, to: "/", paths: ["/"] },
      { id: "fleet/cluster", ns: "fleet", scope: "cluster", label: "Model Fleet", icon: Boxes, to: "/fleet", paths: ["/fleet"] },
    ];
    const labelFor = (item: ApplicationItem) => item.id === "fleet/cluster" ? "模型集群" : item.label;
    expect(filterApplications(items, "  ", labelFor)).toHaveLength(2);
    expect(filterApplications(items, "集群", labelFor).map(i => i.id)).toEqual(["fleet/cluster"]);
    expect(filterApplications(items, "FLEET", labelFor).map(i => i.id)).toEqual(["fleet/cluster"]);
    expect(filterApplications(items, "console", labelFor).map(i => i.id)).toEqual(["console"]);
    expect(filterApplications(items, "nonexistent", labelFor)).toEqual([]);
  });
});
