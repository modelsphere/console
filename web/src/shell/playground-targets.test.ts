import { afterEach, describe, expect, it } from "vitest";
import { getPlaygroundTargetProviders, registerPlaygroundTargetProvider } from "./playground-targets";
import type { PlaygroundTargetProvider } from "../../packages/plugin-sdk/src/types";

const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach((cleanup) => cleanup()); });

describe("Playground target registry", () => {
  it("keeps snapshots stable, orders providers, and removes only the registration being cleaned up", () => {
    const initial = getPlaygroundTargetProviders();
    expect(getPlaygroundTargetProviders()).toBe(initial);
    const removeLate = registerPlaygroundTargetProvider("plugin", { id: "late", order: 10, load: async () => [] });
    cleanups.push(removeLate);
    const removeEarly = registerPlaygroundTargetProvider("plugin", { id: "early", order: -1, load: async () => [] });
    cleanups.push(removeEarly);
    expect(getPlaygroundTargetProviders().map((provider) => provider.id)).toEqual(["early", "late"]);
    expect(getPlaygroundTargetProviders()).toBe(getPlaygroundTargetProviders());
    removeLate();
    removeLate();
    expect(getPlaygroundTargetProviders().map((provider) => provider.id)).toEqual(["early"]);
    removeEarly();
    expect(getPlaygroundTargetProviders()).toEqual([]);
  });

  it("rejects duplicate registrations and lets another plugin use the same provider id", () => {
    const provider = { id: "models", load: async () => [] };
    cleanups.push(registerPlaygroundTargetProvider("one", provider));
    expect(() => registerPlaygroundTargetProvider("one", provider)).toThrow("Duplicate");
    cleanups.push(registerPlaygroundTargetProvider("two", provider));
    expect(getPlaygroundTargetProviders()).toHaveLength(2);
  });

  it.each([
    { id: "", load: async () => [] },
    { id: "models" },
    { id: "models", load: true },
    { id: "models", load: async () => [], order: Infinity },
    { id: "models", load: async () => [], permission: 3 },
    { id: "models", load: async () => [], catalogPath: "https://example.com/catalog" },
    { id: "models", load: async () => [], managePath: "//example.com/manage" },
    { id: "models", load: async () => [], managePath: "/\\example.com/manage" },
  ])("rejects malformed remote provider declarations at registration: %j", (provider) => {
    expect(() => registerPlaygroundTargetProvider("invalid", provider as PlaygroundTargetProvider)).toThrow("Invalid Playground");
    expect(getPlaygroundTargetProviders()).toEqual([]);
  });
});
