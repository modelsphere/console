import { describe, expect, it } from "vitest";
import * as Recharts from "recharts";
import * as YAML from "yaml";
import * as TailwindMerge from "tailwind-merge";
import * as Clsx from "clsx";
import { createGlobalHost } from "./host";

describe("Global SDK shared libraries", () => {
  it("exposes the complete library namespaces by reference", () => {
    const { host } = createGlobalHost();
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
});
