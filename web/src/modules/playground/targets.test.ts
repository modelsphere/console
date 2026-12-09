import { describe, expect, it } from "vitest";
import type { Deployment } from "@swiss/lib/api";
import { findPreferredTarget, joinTargets, routeNameOf, targetLabel, type FleetTargetSource } from "@/modules/playground/targets";

const dep = (release: string, route?: string, model = "qwen3.6-35b-a3b"): Deployment => ({
  release,
  namespace: "ns",
  revision: 1,
  model,
  version: "1.1.0",
  route,
});

const fleet = (
  name: string,
  members: { name: string; ref: string; disabled?: boolean }[],
  modelName = name,
): FleetTargetSource => ({
  metadata: { name, namespace: "llm-route" },
  spec: {
    modelName,
    members: members.map((m) => ({
      name: m.name,
      disabled: m.disabled,
      backend: { modelRouteRef: m.ref },
    })),
  },
});

describe("routeNameOf", () => {
  it("extracts route name from namespace/name and plain route refs", () => {
    expect(routeNameOf("qwen-distilled-k3-single/qwen-distilled-k3-single-01")).toBe("qwen-distilled-k3-single-01");
    expect(routeNameOf("qwen-trial")).toBe("qwen-trial");
    expect(routeNameOf(" /qwen-trial/ ")).toBe("qwen-trial");
    expect(routeNameOf("")).toBe("");
  });
});

describe("joinTargets", () => {
  const routes = [
    { route: "qwen-a", models: ["qwen"] },
    { route: "qwen-b", models: ["qwen"] },
    { route: "cold", models: [], error: "GET /cold/v1/models: 502 Bad Gateway" },
    { route: "someone-elses", models: ["other"] },
  ];

  it("lists deployments only, ready first, each by its own route", () => {
    const got = joinTargets([dep("cold", "cold"), dep("a", "qwen-a"), dep("b", "qwen-b")], routes);
    expect(got.map((t) => [t.id, t.model, t.ready])).toEqual([
      ["qwen-a", "qwen", true],
      ["qwen-b", "qwen", true],
      ["cold", "", false],
    ]);
  });

  it("says why a deployment cannot be talked to", () => {
    const got = joinTargets([dep("cold", "cold"), dep("new", "not-yet"), dep("off")], routes);
    expect(got.map((t) => t.reason?.kind)).toEqual(["notServing", "notPublished", "noRoute"]);
    expect(got[2].id).toBe("ns/off");
  });

  it("is empty with no deployment, whatever the gateway serves", () => {
    expect(joinTargets([], routes)).toEqual([]);
  });

  it("lists ModelFleet services exclusively when fleets are provided, enriching catalog metadata and keeping non-Swiss fleet routes", () => {
    const liveRoutes = [
      { route: "qwen-01", models: null, error: "503" },
      { route: "qwen-distilled-k3-01", models: null, error: "503" },
      { route: "qwen-distilled-k3-02", models: ["qwen-distilled-k3"] },
      { route: "qwen-distilled-k3-single-01", models: ["qwen-distilled-k3-single"] },
      { route: "qwen-trial", models: ["qwen-trial"] },
      { route: "qwen3-8b-wizard-demo", models: ["Qwen3-8B"] },
      { route: "vllm-mock", models: ["test-model"] },
    ];
    const deployments = [
      dep("qwen-01", "qwen-01"),
      dep("qwen-distilled-k3-01", "qwen-distilled-k3-01"),
      dep("qwen-distilled-k3-02", "qwen-distilled-k3-02"),
      dep("qwen-distilled-k3-single-01", "qwen-distilled-k3-single-01"),
      dep("qwen3-8b-wizard-demo", "qwen3-8b-wizard-demo", "qwen3-8b"),
    ];
    const fleets = [
      fleet("qwen", [{ name: "member-01", ref: "qwen/qwen-01", disabled: true }]),
      fleet("qwen-distilled-k3", [
        { name: "member-01", ref: "qwen-distilled-k3/qwen-distilled-k3-01" },
        { name: "member-02", ref: "qwen-distilled-k3/qwen-distilled-k3-02" },
      ]),
      fleet("qwen-distilled-k3-single", [{ name: "member-01", ref: "qwen-distilled-k3-single/qwen-distilled-k3-single-01" }]),
      fleet("qwen-trial", [{ name: "member-01", ref: "qwen-trial" }]),
    ];

    const got = joinTargets(deployments, liveRoutes, fleets);
    expect(got.map((t) => [t.kind, t.serviceName ?? t.release, t.route ?? "", t.model, t.ready, t.reason?.kind ?? ""])).toEqual([
      ["fleet", "qwen-distilled-k3", "qwen-distilled-k3-02", "qwen-distilled-k3", true, ""],
      ["fleet", "qwen-distilled-k3-single", "qwen-distilled-k3-single-01", "qwen-distilled-k3-single", true, ""],
      ["fleet", "qwen-trial", "qwen-trial", "qwen-trial", true, ""],
      ["fleet", "qwen", "", "", false, "stopped"],
    ]);

    // Fleet inherits catalog metadata from its ready Swiss member deployment.
    const k3Single = got.find((t) => t.serviceName === "qwen-distilled-k3-single");
    expect(k3Single?.catalogModel).toBe("qwen3.6-35b-a3b");
    expect(k3Single && targetLabel(k3Single)).toBe("qwen-distilled-k3-single");

    // Standalone Swiss deployments are only shown when fleets is undefined.
    const fallback = joinTargets(deployments, liveRoutes);
    const standalone = fallback.find((t) => t.release === "qwen3-8b-wizard-demo");
    expect(standalone && targetLabel(standalone)).toBe("qwen3-8b-wizard-demo · Qwen3-8B");
  });

  it("matches requested query model or route across fleet services and deployment fallback", () => {
    const fleetTargets = joinTargets(
      [dep("qwen-distilled-k3-single-01", "qwen-distilled-k3-single-01")],
      [
        { route: "qwen-distilled-k3-single-01", models: ["qwen-distilled-k3-single"] },
        { route: "qwen-trial", models: ["qwen-trial"] },
      ],
      [
        fleet("qwen-distilled-k3-single", [{ name: "member-01", ref: "qwen-distilled-k3-single/qwen-distilled-k3-single-01" }]),
        fleet("qwen-trial", [{ name: "member-01", ref: "qwen-trial" }]),
      ],
    );

    expect(findPreferredTarget(fleetTargets, "qwen-distilled-k3-single")?.route).toBe("qwen-distilled-k3-single-01");
    expect(findPreferredTarget(fleetTargets, "qwen-trial")?.route).toBe("qwen-trial");
    expect(findPreferredTarget(fleetTargets, "missing-service")).toBeUndefined();
    expect(findPreferredTarget(fleetTargets, "", "qwen-trial")?.serviceName).toBe("qwen-trial");

    const deploymentTargets = joinTargets(
      [dep("qwen3-8b-wizard-demo", "qwen3-8b-wizard-demo", "qwen3-8b")],
      [{ route: "qwen3-8b-wizard-demo", models: ["Qwen3-8B"] }],
    );
    expect(findPreferredTarget(deploymentTargets, "qwen3-8b")?.route).toBe("qwen3-8b-wizard-demo");
  });
});
