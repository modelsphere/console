import { afterEach, describe, expect, it, vi } from "vitest";
import * as ReactDOM from "react-dom";
import * as Recharts from "recharts";
import * as YAML from "yaml";
import * as TailwindMerge from "tailwind-merge";
import * as Clsx from "clsx";
import { createGlobalHost } from "./host";

const scope = globalThis as typeof globalThis & { __MODELSPHERE_SDK__?: unknown };
afterEach(() => {
  delete scope.__MODELSPHERE_SDK__;
  vi.resetModules();
});

describe("Global SDK shared libraries", () => {
  it("exposes the complete library namespaces by reference", () => {
    const { host } = createGlobalHost();
    expect(host.ReactDOM).toBe(ReactDOM);
    expect(host.Recharts).toBe(Recharts);
    expect(host.YAML).toBe(YAML);
    expect(host.TailwindMerge).toBe(TailwindMerge);
    expect(host.Clsx).toBe(Clsx);
    expect(host.Recharts.Area).toBeDefined();
    expect(host.Recharts.ComposedChart).toBeDefined();
    expect(host.YAML.parse(host.YAML.stringify({ shared: true }))).toEqual({ shared: true });
    expect(host.TailwindMerge.twMerge("p-2", "p-4")).toBe("p-4");
    expect(host.Clsx.default).toBe(host.Clsx.clsx);
    expect(host.Clsx.default("a", false, { b: true })).toBe("a b");
  });

  it("forwards every public react-dom export through the SDK react-dom shim", async () => {
    const { host } = createGlobalHost();
    scope.__MODELSPHERE_SDK__ = host;
    const shim = await import("../../../packages/plugin-sdk/src/react-dom-shim");
    expect(shim.default).toBe(ReactDOM);
    const publicExports = Object.keys(ReactDOM).filter(key => key !== "default" && key !== "module.exports" && !key.startsWith("__"));
    expect(publicExports.length).toBeGreaterThanOrEqual(14);
    for (const name of publicExports) {
      expect((shim as Record<string, unknown>)[name], name).toBe((ReactDOM as Record<string, unknown>)[name]);
    }
  });
});
