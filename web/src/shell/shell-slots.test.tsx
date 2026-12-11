// @vitest-environment happy-dom
import { act, forwardRef, memo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { Boxes } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildModule, type Definition } from "./global-sdk/navigation";
import { applicationNavigation } from "./application-navigation";
import { topbarItems, type ConsoleModule } from "./module";
import { Sidebar } from "./Sidebar";
import { Home } from "./pages/Home";
import { PermissionsProvider } from "./permissions";
import { DEFAULT_LOCALE, i18n, registerI18n, setLocale } from "./i18n";

const auth = vi.hoisted(() => ({ permissions: ["widgets.view"] }));
vi.mock("@/shell/auth", () => ({ useAuth: () => ({ me: { name: "tester", permissions: auth.permissions } }) }));

const Page = () => null;
function plugin(definition: Partial<Definition>): ConsoleModule {
  return buildModule({ plugin: { id: "remote", entry: "/plugins/remote.js" },
    definition: { name: "remote", version: "1", ...definition }, components: {},
    routes: Object.fromEntries([...(definition.menus ?? []), ...(definition.entries ?? [])].map(menu => [menu.path, Page])),
  });
}
const builtin: ConsoleModule = { id: "example", title: "Examples", basePath: "/example", pages: [
  { path: "catalog", element: null, menu: { label: "Catalog", icon: Boxes }, topbar: { label: "Builtin catalog" } },
  { path: "", element: null, menu: { label: "Services", icon: Boxes } },
  { path: "runs", element: null, menu: { label: "Runs", icon: Boxes } },
] };

afterEach(() => {
  auth.permissions = ["widgets.view"];
  setLocale(DEFAULT_LOCALE);
  for (const locale of ["zh-CN", "en-US"]) i18n.removeResourceBundle(locale, "remote");
});

describe("generic remote shell slots", () => {
  it("injects into multiple stable sections and interleaves numeric order with host references", () => {
    const remote = plugin({ menus: [
      { name: "middle", path: "/remote/middle", section: "inferences", order: 1.5, authKey: "middle.view", i18nKey: "navigation.middle" },
      { name: "resource", path: "/remote/resource", section: "resources" },
      { name: "hidden", path: "/remote/hidden", section: "system", hidden: true },
    ] });
    const host = { groups: [
      { name: "inferences", title: "Models", menus: [
        { provider: "console/example", entry: "catalog" },
        { provider: "console/example", entry: "index" },
        { provider: "console/example", entry: "runs" },
      ] },
      { name: "resources", title: "Resources", menus: [] },
      { name: "system", title: "System", menus: [] },
    ] };
    const navigation = applicationNavigation([builtin, remote], () => true, "/remote/middle", host);
    expect(navigation.groups.map(group => group.id)).toEqual([undefined, "console/inferences", "console/resources"]);
    expect(navigation.groups[1].items.map(item => item.to)).toEqual(["/example/catalog", "/example", "/remote/middle", "/example/runs"]);
    expect(navigation.groups[1].items[2].i18nKey).toBe("navigation.middle");
    const denied = applicationNavigation([builtin, remote], () => false, "/", host);
    expect(denied.groups.flatMap(group => group.items).map(item => item.to)).not.toContain("/remote/middle");
  });

  it("omits empty sections and places plugin-only menus in stable section order", () => {
    expect(applicationNavigation([], () => true, "/").groups.map(group => group.id)).toEqual([undefined]);
    const remote = plugin({ menus: [
      { name: "settings", path: "/remote/settings", section: "system" },
      { name: "resource", path: "/remote/resource", section: "resources" },
      { name: "last", path: "/remote/last", section: "inferences", order: 20 },
      { name: "first", path: "/remote/first", section: "inferences", order: 10 },
    ], topbarItems: [{ id: "catalog", label: "Catalog", to: "/remote/catalog" }] });
    const navigation = applicationNavigation([remote], () => true, "/remote/first");
    expect(navigation.groups.map(group => group.id)).toEqual([undefined, "console/inferences", "console/resources", "console/system"]);
    expect(navigation.groups[1].items.map(item => item.to)).toEqual(["/remote/first", "/remote/last"]);
    expect(topbarItems([remote], () => true).map(item => item.to)).toEqual(["/remote/catalog"]);
    expect(topbarItems([], () => true)).toEqual([]);
  });

  it("keeps a section entry's explicit host reference position when order is omitted", () => {
    const remote = plugin({ menus: [{ name: "middle", path: "/remote/middle", section: "inferences" }] });
    const navigation = applicationNavigation([builtin, remote], () => true, "/", { groups: [{
      name: "inferences", title: "Services", menus: [
        { provider: "modelsphere.dev/remote", entry: "middle" },
        { provider: "console/example", entry: "catalog" },
      ],
    }] });
    expect(navigation.groups[1].items.slice(0, 2).map(item => item.to)).toEqual(["/remote/middle", "/example/catalog"]);
  });

  it.each(["zh-CN", "en-US"] as const)("renders explicit menu translation keys in %s", locale => {
    registerI18n("remote", { "zh-CN": { "navigation.middle": "远程入口" }, "en-US": { "navigation.middle": "Remote entry" } });
    setLocale(locale);
    const remote = plugin({ menus: [{ name: "middle", title: "Fallback", path: "/remote/middle", section: "inferences", i18nKey: "navigation.middle" }] });
    const { groups } = applicationNavigation([remote], () => true, "/remote/middle");
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={["/remote/middle"]}><Sidebar groups={groups} collapsed={false} /></MemoryRouter>);
    expect(html).toContain(locale === "zh-CN" ? "远程入口" : "Remote entry");
    expect(html).not.toContain("Fallback");
  });

  it("preserves builtin topbar destinations, filters permissions and sorts unique plugin paths", () => {
    const remote = plugin({ topbarItems: [
      { id: "duplicate", label: "Replacement", to: "/example/catalog", order: -10 },
      { id: "last", label: "Last", to: "/remote/last", order: 20, i18nKey: "topbar.last" },
      { id: "first", label: "First", to: "/remote/first", order: 0 },
      { id: "same-path", label: "Duplicate", to: "/remote/first", order: -5 },
      { id: "forbidden", label: "Forbidden", to: "/remote/private", permission: "private.view" },
    ] });
    const items = topbarItems([builtin, remote], () => false);
    expect(items.map(item => item.label)).toEqual(["First", "Last", "Builtin catalog"]);
    expect(items[1].i18nKey).toBe("topbar.last");
    expect(remote.pages).toEqual([]);
  });

  it("preserves builtin overviews and deduplicates global widget ids after permission filtering", () => {
    const remote = plugin({ overviewWidgets: [
      { id: "private", component: () => <div>Forbidden</div>, permission: "private.view" },
      { id: "shared", component: ({ session }) => <section>First{session}</section>, order: 0 },
      { id: "shared", component: () => <div>Duplicate</div>, order: -10 },
      { id: "builtin", component: () => <div>Replacement</div> },
    ] });
    const legacy: ConsoleModule = { id: "builtin", title: "Builtin", basePath: "/builtin", pages: [], overview: ({ session }) => <div>Preserved{session}</div> };
    const html = renderToStaticMarkup(<PermissionsProvider><Home modules={[remote, legacy]} /></PermissionsProvider>);
    expect(html).toContain("First");
    expect(html).toContain("Preserved");
    expect(html).toContain("tester");
    expect(html.match(/<summary/g)).toHaveLength(1);
    expect(html.indexOf("tester")).toBeGreaterThan(html.indexOf("Preserved"));
    for (const absent of ["Forbidden", "Duplicate", "Replacement"]) expect(html).not.toContain(absent);
    expect(html.indexOf("First")).toBeLessThan(html.indexOf("Preserved"));
  });

  it("isolates a plugin render failure and retains the session and sibling overview", async () => {
    const remote = plugin({ overviewWidgets: [
      { id: "broken", component: () => { throw new Error("broken widget"); }, order: 0 },
      { id: "working", component: () => <div>Working sibling</div>, order: 1 },
    ] });
    const container = document.createElement("div");
    const root = createRoot(container);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await act(async () => root.render(<PermissionsProvider><Home modules={[remote]} /></PermissionsProvider>));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).toContain("Working sibling");
    expect(container.textContent).toContain("tester");
    await act(async () => root.unmount());
    errors.mockRestore();
  });

  it("accepts memo and forwardRef overview components", () => {
    const remote = plugin({ overviewWidgets: [
      { id: "memo", component: memo(() => <div>Memo widget</div>) },
      { id: "forward", component: forwardRef(() => <div>Forward widget</div>) },
    ] });
    const html = renderToStaticMarkup(<Home modules={[remote]} />);
    expect(html).toContain("Memo widget");
    expect(html).toContain("Forward widget");
    expect(html.match(/<summary/g)).toHaveLength(1);
  });

  it("rejects unknown sections before a module reaches the shell", () => {
    expect(() => plugin({ menus: [{ name: "missing", path: "/remote/missing", section: "missing" }] })).toThrow(/Unknown navigation section/);
  });

  it("rejects malformed slot declarations at the plugin boundary", () => {
    expect(() => plugin({ topbarItems: [{ id: "bad", label: "Bad", to: "//elsewhere/page" }] })).toThrow(/same-origin/);
    expect(() => plugin({ overviewWidgets: [{ id: "bad", component: null as unknown as () => ReactNode }] })).toThrow(/component/);
  });
});
