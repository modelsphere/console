// @vitest-environment happy-dom
import { act } from "react";
import * as ReactDOM from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPlugin } from "../../../packages/plugin-sdk/src/core";
import { applicationNavigation } from "@/shell/application-navigation";
import { createGlobalHost } from "./host";
import { createRegistration } from "./runtime";
import { getPlaygroundTargetProviders } from "@/shell/playground-targets";
import { DEFAULT_LOCALE, getT, i18n, navLabel, setLocale } from "@/shell/i18n";
import { apiFetch, ApiError, request } from "@/shell/api";
import { useModulePath } from "@/shell/module";
import { PermissionGuard } from "@/shell/permissions";
import { evaluateResourceAction } from "@/extensions/registry";
import { useResourceActions, useResourceExtensionData } from "@/extensions/queries";
import { ResourceExtensionSurface, useResourcePresentations } from "@/extensions/surface";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup());
  setLocale(DEFAULT_LOCALE);
  vi.unstubAllGlobals();
});

function registration() {
  const runtime = createRegistration();
  runtime.begin({ id: "generic-tools", entry: "/plugins/generic-tools/index.js" });
  runtime.sdk.registerPluginComponent("generic-tools", "Home", () => null);
  cleanups.push(runtime.rollback);
  return runtime;
}
const base = { name: "generic-tools", version: "1", menus: [{ name: "home", path: "/generic-tools" }] };

describe("generic host extensions", () => {
  it("keeps omitted menu order through the SDK and the host composition", () => {
    const runtime = registration();
    vi.stubGlobal("__MODELSPHERE_SDK__", runtime.sdk);
    createPlugin({
      name: base.name, version: "1", displayName: "Generic tools",
      menus: [
        { name: "first", path: "/generic-tools/first", scope: "platform", section: "resources" },
        { name: "second", path: "/generic-tools/second", scope: "platform", section: "resources", order: 5 },
      ],
      components: { First: () => null, Second: () => null },
    });
    const module = runtime.finish();
    const navigation = applicationNavigation([module], () => true, "/", { groups: [{
      name: "resources", title: "Resources", menus: [
        { provider: `modelsphere.dev/${base.name}`, entry: "first" },
        { provider: `modelsphere.dev/${base.name}`, entry: "second" },
      ],
    }] });
    expect(navigation.groups[1].items.map(item => item.to)).toEqual(["/generic-tools/first", "/generic-tools/second"]);
    expect(module.pages.find(page => page.path === "first")?.menu?.order).toBeUndefined();
  });
  it("shares real ReactDOM portal and flushSync exports with plugins", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { host } = createGlobalHost();
    expect(host.ReactDOM).toBe(ReactDOM);
    expect(host.ReactDOM.createPortal).toBe(ReactDOM.createPortal);
    expect(host.ReactDOM.flushSync).toBe(ReactDOM.flushSync);
    const container = document.createElement("div");
    const portal = document.createElement("div");
    document.body.append(container, portal);
    const root = createRoot(container);
    await act(() => root.render(host.ReactDOM.createPortal(<button>Remote action</button>, portal)));
    expect(portal.textContent).toBe("Remote action");
    expect(container.textContent).toBe("");
    await act(() => root.unmount());
    container.remove();
    portal.remove();
  });

  it("exposes the actual shared shell helpers instead of copies", () => {
    const helpers = createGlobalHost().host.business.console;
    expect(helpers.apiFetch).toBe(apiFetch);
    expect(helpers.request).toBe(request);
    expect(helpers.ApiError).toBe(ApiError);
    expect(helpers.useModulePath).toBe(useModulePath);
    expect(helpers.PermissionGuard).toBe(PermissionGuard);
    expect(helpers.useResourceExtensionData).toBe(useResourceExtensionData);
    expect(helpers.useResourceActions).toBe(useResourceActions);
    expect(helpers.evaluateResourceAction).toBe(evaluateResourceAction);
    expect(helpers.useResourcePresentations).toBe(useResourcePresentations);
    expect(helpers.ResourceExtensionSurface).toBe(ResourceExtensionSurface);
  });

  it("bridges host resource presentations and action policies to extracted plugins", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { host, begin, finish, rollback } = createGlobalHost();
    begin({ id: "canary-ext", entry: "/plugins/canary-ext/index.js" });
    cleanups.push(rollback);
    host.registerPluginComponent("canary-ext", "Home", () => null);
    host.registerPluginComponent("canary-ext", "Badge", ({ resourceKey, data }: { resourceKey: string; data: Record<string, unknown> }) => (
      <span>{`${resourceKey}:${String((data.policy as { owner?: string } | undefined)?.owner ?? "")}`}</span>
    ));
    host.registerPlugin({ name: "canary-ext", version: "1", menus: [{ name: "home", path: "/canary-ext" }] });
    host.registerDataExtension("canary-ext", {
      id: "policy",
      resourceType: "inference-service",
      load: () => ({ owner: "canary" }),
    });
    host.registerPresentationExtension("canary-ext", {
      id: "badge",
      component: "Badge",
      resourceType: "inference-service",
      placement: "resource.badges",
      key: "owner-badge",
    });
    host.registerActionExtension("canary-ext", {
      id: "guard-delete",
      resourceType: "inference-service",
      action: "delete",
      evaluate: ({ data }) => ((data.policy as { owner?: string } | undefined)?.owner === "canary" ? "Managed by canary" : false),
    });
    finish();

    const helpers = host.business.console;
    const Surface = helpers.ResourceExtensionSurface;
    let actionBlocked: false | string = false;
    function ExtractedConsumer() {
      const checkAction = helpers.useResourceActions("inference-service", [{ resourceKey: "ns/svc", resource: { name: "svc" } }]);
      actionBlocked = checkAction("ns/svc", { name: "svc" }, "delete");
      return <Surface resourceType="inference-service" resourceKey="ns/svc" resource={{ name: "svc" }} placement="resource.badges" />;
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ExtractedConsumer />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      expect(container.textContent).toBe("ns/svc:canary");
      expect(actionBlocked).toBe("Managed by canary");
    });
    await act(() => root.unmount());
    container.remove();
  });

  it("registers both locales in the plugin namespace and resolves explicit navigation keys", () => {
    const runtime = registration();
    runtime.sdk.registerPlugin({ ...base, translations: {
      "zh-CN": { "links.tools": "工具" }, "en-US": { "links.tools": "Tools" },
    } });
    runtime.finish();
    expect(navLabel(getT("shell"), base.name, "menu", "home", "Fallback", "links.tools")).toBe("工具");
    setLocale("en-US");
    expect(navLabel(getT("shell"), base.name, "menu", "home", "Fallback", "links.tools")).toBe("Tools");
    expect(navLabel(getT("shell"), base.name, "menu", "home", "Fallback", "missing")).toBe("Fallback");
    runtime.rollback();
    expect(i18n.hasResourceBundle("en-US", base.name)).toBe(false);
  });

  it("rolls back providers and dictionaries if a later extension fails", () => {
    const runtime = registration();
    runtime.sdk.registerPlugin({ ...base,
      translations: { "en-US": { heading: "Tools" } },
      playgroundTargets: [{ id: "external", load: async () => [] }],
    });
    runtime.sdk.registerPresentationExtension(base.name, { id: "broken", component: "Missing", resourceType: "example", placement: "resource.header", key: "header" });
    expect(() => runtime.finish()).toThrow(/was not registered/);
    runtime.rollback();
    expect(getPlaygroundTargetProviders()).toEqual([]);
    expect(i18n.hasResourceBundle("en-US", base.name)).toBe(false);
  });

  it("restores existing translations on rollback without leaving failed keys", () => {
    i18n.addResourceBundle("en-US", base.name, { existing: "Before" });
    cleanups.push(() => i18n.removeResourceBundle("en-US", base.name));
    const runtime = registration();
    runtime.sdk.registerPlugin({ ...base, translations: { "en-US": { existing: "After", extra: "New" } } });
    runtime.finish();
    runtime.rollback();
    expect(i18n.getResourceBundle("en-US", base.name)).toEqual({ existing: "Before" });
  });
});
