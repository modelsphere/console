import { Boxes, Network } from "lucide-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Layout } from "./Layout";
import { getLocale, i18n, registerI18n, setLocale } from "./i18n";
import type { ConsoleModule } from "./module";
import { PermissionsProvider } from "./permissions";

const state = vi.hoisted(() => ({
  authDisabled: false,
  layout: "minimal",
  permissions: ["reports.read"],
}));

vi.mock("@/shell/auth", () => ({
  useAuth: () => ({
    me: { name: "tester", isAdmin: state.authDisabled, authDisabled: state.authDisabled, permissions: state.permissions },
    logout: vi.fn(),
  }),
}));
vi.mock("@/shell/preferences", async (importOriginal) => ({
  ...await importOriginal<typeof import("./preferences")>(),
  useLayout: () => state.layout,
}));
vi.mock("@modelsphere/ui", async (importOriginal) => ({
  ...await importOriginal<typeof import("@modelsphere/ui")>(),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const module: ConsoleModule = {
  id: "reports",
  title: "Reports",
  basePath: "/reports",
  pages: [{ path: "", element: null, permission: "reports.read", menu: { key: "index", label: "Reports", icon: Boxes } }],
  userMenu: [{ id: "reports-home", title: "Open reports", target: { kind: "entry", name: "index" } }],
};

const locale = getLocale();
afterEach(() => {
  state.authDisabled = false;
  state.layout = "minimal";
  state.permissions = ["reports.read"];
  setLocale(locale);
  i18n.removeResourceBundle("en-US", module.id);
  i18n.removeResourceBundle("zh-CN", module.id);
});

function render() {
  return renderToStaticMarkup(
    <MemoryRouter>
      <PermissionsProvider>
        <Layout modules={[module]}><div /></Layout>
      </PermissionsProvider>
    </MemoryRouter>,
  );
}

describe("sidebar collapse control", () => {
  it.each(["minimal", "classic", "mixed-nav", "vertical-two-column-nav", "sidebar-mixed-nav", "header-mixed-nav", "sidebar-header-mixed-nav"])(
    "renders one toggle below the sidebar navigation in %s", layout => {
      state.layout = layout;
      setLocale("en-US");
      const html = render();
      expect(html.match(/aria-label="Collapse sidebar"/g)).toHaveLength(1);
      expect(html.match(/<aside\b[^>]*>[\s\S]*?<\/aside>/)?.[0]).toMatch(/<\/nav>[\s\S]*aria-label="Collapse sidebar"/);
    },
  );
});

describe("plug-in account menu links", () => {
  it.each(["minimal", "classic", "mixed-nav"])("renders the resolved link before the account actions in %s", layout => {
    state.layout = layout;
    setLocale("en-US");
    const html = render();
    expect(html).toMatch(/<a\b(?=[^>]*href="\/reports")(?=[^>]*role="menuitem")[^>]*>.*?Open reports<\/a>/);
    expect(html.indexOf("Open reports")).toBeLessThan(html.indexOf("Change password"));
    expect(html).toContain("Sign out");
  });

  it("renders the contribution's translation and keeps links in no-login mode", () => {
    registerI18n(module.id, {
      "zh-CN": { userMenu: { "reports-home": "打开报告" } },
      "en-US": { userMenu: { "reports-home": "View reports" } },
    });
    state.authDisabled = true;
    setLocale("zh-CN");
    expect(render()).toContain("打开报告");

    setLocale("en-US");
    const html = render();
    expect(html).toContain("View reports");
    expect(html.indexOf("Sign-in off")).toBeLessThan(html.indexOf("View reports"));
    expect(html).not.toContain("Change password");
    expect(html).not.toContain("Sign out");
  });

  it("omits the link and the extra separator when the target is unauthorized", () => {
    setLocale("en-US");
    state.permissions = [];
    const html = render();
    expect(html).not.toContain("Open reports");
    expect(html.match(/data-slot="dropdown-menu-separator"/g)).toHaveLength(1);
    expect(html).toMatch(/data-variant="destructive"[^>]*>.*?Sign out/);
  });
});

describe("application launcher placement", () => {
  it("renders the icon-only launcher at the far left of the header before the brand logo", () => {
    setLocale("en-US");
    const appModule: ConsoleModule = {
      id: "fleet",
      title: "Model Fleet",
      basePath: "/fleet",
      pages: [{ path: "nodes", element: null, menu: { key: "nodes", label: "Nodes", icon: Boxes, scope: "cluster" } }],
      navigation: {
        provider: "test/fleet",
        scopes: [{ scope: "cluster", title: "Model Fleet", icon: Boxes }],
        menus: [],
        entries: [{ name: "nodes", path: "/fleet/nodes" }],
        composition: {
          groups: [{ name: "resources", title: "", menus: [{ provider: "test/fleet", entry: "nodes" }] }],
        },
      },
    };
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <PermissionsProvider>
          <Layout modules={[appModule]}><div /></Layout>
        </PermissionsProvider>
      </MemoryRouter>,
    );
    const header = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
    const launcherIdx = header.indexOf('id="application-launcher-trigger"');
    const logoIdx = header.indexOf('aria-label="ModelSphere"');
    expect(launcherIdx).toBeGreaterThan(-1);
    expect(logoIdx).toBeGreaterThan(launcherIdx);
  });

  it("switches the top-left brand name, icon, and home link to the active application", () => {
    setLocale("en-US");
    const appModule: ConsoleModule = {
      id: "fleet",
      title: "Model Fleet",
      basePath: "/fleet",
      pages: [{ path: "nodes", element: null, menu: { key: "nodes", label: "Nodes", icon: Network, scope: "cluster" } }],
      navigation: {
        provider: "test/fleet",
        scopes: [{ scope: "cluster", title: "K8S Cluster Manager", icon: Network }],
        menus: [],
        entries: [{ name: "nodes", path: "/fleet/nodes" }],
        composition: {
          groups: [{ name: "resources", title: "", menus: [{ provider: "test/fleet", entry: "nodes" }] }],
        },
      },
    };
    const homeHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/"]}>
        <PermissionsProvider>
          <Layout modules={[appModule]}><div /></Layout>
        </PermissionsProvider>
      </MemoryRouter>,
    );
    const appHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/fleet/nodes"]}>
        <PermissionsProvider>
          <Layout modules={[appModule]}><div /></Layout>
        </PermissionsProvider>
      </MemoryRouter>,
    );
    const homeHeader = homeHtml.match(/<header\b[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
    const appHeader = appHtml.match(/<header\b[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(homeHeader).toContain('aria-label="ModelSphere"');
    expect(homeHeader).toContain("lucide-boxes");
    expect(appHeader).toContain('aria-label="K8S Cluster Manager"');
    expect(appHeader).toContain('href="/fleet/nodes"');
    expect(appHeader).toContain("lucide-network");
    expect(appHeader).not.toContain('aria-label="ModelSphere"');
  });
});
