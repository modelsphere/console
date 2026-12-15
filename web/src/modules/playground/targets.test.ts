import { describe, expect, it } from "vitest";
import { externalTarget, findPreferredTarget, targetLabel } from "./targets";

const target = (id: string, label: string, model: string, route?: string, ready = true) => externalTarget("custom", "models", { id, label, modelName: model, route, status: ready ? "ready" : "unavailable" });

describe("generic Playground targets", () => {
  it("scopes provider identities and keeps route separate from model", () => {
    const result = externalTarget("plugin/a", "provider/b", { id: "target/c", label: "Friendly", modelName: "engine", route: "gateway", status: "ready" });
    expect(result).toMatchObject({ id: "external:plugin%2Fa/provider%2Fb/target%2Fc", label: "Friendly", model: "engine", route: "gateway", ready: true });
  });

  it("formats labels without repeating model names or implying unavailable targets can chat", () => {
    expect(targetLabel(target("a", "Friendly", "engine"))).toBe("Friendly · engine");
    expect(targetLabel(target("a", "engine", "engine"))).toBe("engine");
    expect(targetLabel(target("a", "Friendly", "engine", undefined, false))).toBe("Friendly");
  });

  it("resolves query parameters by route, model, label and identity while excluding unavailable targets", () => {
    const targets = [target("cold", "Cold", "offline", "cold", false), target("one", "Friendly", "engine", "gateway-a"), target("two", "Other", "engine", "gateway-b")];
    expect(findPreferredTarget(targets, "engine", "gateway-b")).toBe(targets[2]);
    expect(findPreferredTarget(targets, "engine")).toBe(targets[1]);
    expect(findPreferredTarget(targets, "FRIENDLY")).toBe(targets[1]);
    expect(findPreferredTarget(targets, targets[2].id)).toBe(targets[2]);
    expect(findPreferredTarget(targets, "", "gateway-a")).toBe(targets[1]);
    expect(findPreferredTarget(targets, "offline", "cold")).toBeUndefined();
    expect(findPreferredTarget(targets, "missing")).toBeUndefined();
  });
});
