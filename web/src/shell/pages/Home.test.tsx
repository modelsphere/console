import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Home } from "@/shell/pages/Home";
import { buildModule } from "@/shell/global-sdk/navigation";
import { useModulePath, type ConsoleModule } from "@/shell/module";
import { PermissionsProvider } from "@/shell/permissions";
import { DEFAULT_LOCALE, setLocale } from "@/shell/i18n";

const auth = vi.hoisted(() => ({ permissions: ["widgets.view"] }));
vi.mock("@/shell/auth", () => ({
  useAuth: () => ({ me: { name: "tester", isAdmin: true, groups: [], permissions: auth.permissions } }),
}));

function render(modules: ConsoleModule[]) {
  setLocale("en-US");
  return renderToStaticMarkup(<PermissionsProvider><Home modules={modules} /></PermissionsProvider>);
}

afterEach(() => {
  setLocale(DEFAULT_LOCALE);
  auth.permissions = ["widgets.view"];
});

describe("shell home", () => {
  it.each([{ modules: [] }, { modules: [{ id: "empty", title: "Empty", basePath: "/empty", pages: [] }] }])(
    "retains the session when modules have no overview widgets ($modules)", ({ modules }) => {
      const html = render(modules);
      expect(html).toContain("tester");
      expect(html).toContain("Administrator");
      expect(html.match(/<summary[^>]*>Current session<\/summary>/g)).toHaveLength(1);
    },
  );

  it("renders a registered plugin widget within its module context", () => {
    function Widget() {
      const path = useModulePath();
      return <a href={path("activity")}>Plugin activity</a>;
    }
    const plugin = buildModule({
      plugin: { id: "remote", entry: "/plugins/remote.js" },
      definition: { name: "remote", version: "1", overviewWidgets: [{ id: "activity", component: Widget }] },
      components: {}, routes: {},
    });
    const html = render([plugin]);
    expect(html).toContain('href="/remote/activity"');
    expect(html).toContain("Plugin activity");
    expect(html.indexOf("Current session")).toBeGreaterThan(html.indexOf("Plugin activity"));
    expect(html.match(/<summary/g)).toHaveLength(1);
  });

  it("filters widget permissions and sorts allowed widgets before the default order", () => {
    const plugin = buildModule({
      plugin: { id: "remote", entry: "/plugins/remote.js" },
      definition: { name: "remote", version: "1", overviewWidgets: [
        { id: "default", component: () => <div>Default widget</div> },
        { id: "private", component: () => <div>Private widget</div>, permission: "private.view", order: -10 },
        { id: "later", component: () => <div>Later widget</div>, permission: "widgets.view", order: 20 },
        { id: "first", component: () => <div>First widget</div>, order: 0 },
      ] },
      components: {}, routes: {},
    });
    const html = render([plugin]);
    expect(html).not.toContain("Private widget");
    expect(html).toContain("First widget");
    expect(html).toContain("Later widget");
    expect(html).toContain("Default widget");
    expect(html.indexOf("First widget")).toBeLessThan(html.indexOf("Later widget"));
    expect(html.indexOf("Later widget")).toBeLessThan(html.indexOf("Default widget"));

    auth.permissions = [];
    expect(render([plugin])).not.toContain("Later widget");
    auth.permissions = ["*"];
    expect(render([plugin])).toContain("Private widget");
  });
});
