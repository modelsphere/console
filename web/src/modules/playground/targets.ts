import type { Deployment } from "@swiss/lib/api";

// RouteModels is one gateway route as console's /oapis/router.modelsphere.dev/v1alpha1/routes
// reports it: the models it lists, or why it listed none.
export interface RouteModels {
  route: string;
  models?: string[] | null;
  error?: string;
}

// FleetTargetSource is the subset of a ModelFleet resource Playground needs to
// present published model services alongside standalone Swiss deployments.
export interface FleetTargetSource {
  metadata: { name: string; namespace: string };
  spec: {
    modelName?: string;
    members?: {
      name: string;
      disabled?: boolean;
      hardware?: { vendor?: string; model?: string };
      backend?: { modelRouteRef?: string };
    }[];
  };
  status?: {
    endpoint?: string;
    conditions?: { type: string; status: string; reason?: string; message?: string }[];
  };
}

// A Target is one callable model service or standalone deployment as the
// Playground offers it. id uniquely identifies the selection in the picker;
// route is the gateway route sent via X-ModelSphere-Route; model is the name
// the engine answers to, what goes in the request body.
export interface Target {
  id: string;
  route?: string;
  model: string;
  release: string;
  namespace: string;
  kind?: "fleet" | "deployment";
  serviceName?: string;
  fleetName?: string;
  // Catalog model, version and variant, as the deployment pages show them.
  catalogModel?: string;
  version?: string;
  variant?: string;
  ready: boolean;
  reason?: NotReady;
}

// Why a service or deployment cannot be talked to yet.
export type NotReady =
  // Deployed without a gateway route (modelRoute off): nothing to send a turn to.
  | { kind: "noRoute" }
  // The route is not in the gateway's route ConfigMap yet.
  | { kind: "notPublished"; route: string }
  // The route is published but its engines did not list a model: not ready.
  | { kind: "notServing"; route: string; error?: string }
  // The model service has all members disabled / shut down.
  | { kind: "stopped" };

// routeNameOf extracts the gateway route segment from a ModelRoute reference
// such as "qwen-distilled-k3-single/qwen-distilled-k3-single-01" or "qwen-trial".
export function routeNameOf(ref?: string): string {
  const trimmed = ref?.trim().replace(/^\/+|\/+$/g, "") ?? "";
  if (!trimmed) return "";
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1).trim() : trimmed;
}

function isRouteReady(r?: RouteModels): r is RouteModels & { models: [string, ...string[]] } {
  return Boolean(r && !r.error && r.models && r.models.length > 0 && r.models[0]);
}

function isFleetStopped(fleet: FleetTargetSource): boolean {
  const members = fleet.spec.members ?? [];
  if (members.length > 0 && members.every((m) => m.disabled)) return true;
  return Boolean(
    fleet.status?.conditions?.some(
      (c) => c.type === "GatewaySynced" && c.status === "True" && c.reason === "AllMembersDisabled",
    ),
  );
}

// targetTitle is the primary human-facing name for a target: the ModelFleet
// service name for fleets, or the release name for standalone deployments.
export function targetTitle(t: Target): string {
  return t.serviceName || t.release;
}

// targetLabel formats the compact picker/empty-state label without repeating
// identical service and served model names (e.g. "qwen-trial" instead of
// "qwen-trial · qwen-trial").
export function targetLabel(t: Target): string {
  const title = targetTitle(t);
  if (!t.ready || !t.model || t.model === title) return title;
  return `${title} · ${t.model}`;
}

// joinTargets combines published ModelFleet services and standalone Swiss
// deployments with what the gateway reports for each route. Member deployments
// already owned by a ModelFleet are folded into their parent service so users
// see the same service names shown under Model Services (/inference-fleets).
// Routes owned by neither a fleet nor a deployment are left out.
export function joinTargets(
  deployments: Deployment[],
  routes: RouteModels[],
  fleets: FleetTargetSource[] = [],
): Target[] {
  const byRoute = new Map(routes.map((r) => [r.route, r]));
  const deploymentByRoute = new Map<string, Deployment>();
  const deploymentByRelease = new Map<string, Deployment>();
  for (const d of deployments) {
    if (d.route) deploymentByRoute.set(d.route, d);
    deploymentByRelease.set(`${d.namespace}/${d.release}`, d);
    if (!deploymentByRelease.has(d.release)) deploymentByRelease.set(d.release, d);
  }

  const claimedRoutes = new Set<string>();
  const usedIds = new Set<string>();
  const claimId = (preferred: string, fallback: string): string => {
    const id = preferred && !usedIds.has(preferred) ? preferred : fallback;
    usedIds.add(id);
    return id;
  };

  const fleetTargets = fleets.map((f): Target => {
    const serviceName = f.spec.modelName?.trim() || f.metadata.name;
    const members = f.spec.members ?? [];
    const activeMemberRoutes: string[] = [];
    const allMemberRoutes: string[] = [];
    for (const member of members) {
      const route = routeNameOf(member.backend?.modelRouteRef);
      if (!route) continue;
      allMemberRoutes.push(route);
      claimedRoutes.add(route);
      if (!member.disabled) activeMemberRoutes.push(route);
    }

    // Match the first ready route belonging to this fleet: prefer active member
    // routes serving the fleet's modelName, then any ready active member route,
    // then a direct aggregate route named after the service or fleet, then any
    // ready gateway route serving the fleet's modelName.
    const candidateRoutes = [
      ...activeMemberRoutes,
      ...(serviceName ? [serviceName] : []),
      ...(f.metadata.name && f.metadata.name !== serviceName ? [f.metadata.name] : []),
    ];
    const uniqueCandidates = [...new Set(candidateRoutes)];

    let matchedRoute: (RouteModels & { models: [string, ...string[]] }) | undefined;
    for (const routeName of uniqueCandidates) {
      const r = byRoute.get(routeName);
      if (isRouteReady(r) && r.models.includes(serviceName)) {
        matchedRoute = r;
        break;
      }
    }
    if (!matchedRoute) {
      for (const routeName of uniqueCandidates) {
        const r = byRoute.get(routeName);
        if (isRouteReady(r)) {
          matchedRoute = r;
          break;
        }
      }
    }
    if (!matchedRoute && !isFleetStopped(f)) {
      const byModel = routes.find((r) => isRouteReady(r) && r.models.includes(serviceName));
      if (byModel && isRouteReady(byModel)) matchedRoute = byModel;
    }

    const fallbackId = `fleet:${f.metadata.namespace}/${f.metadata.name}`;
    const metadataDeployment =
      (matchedRoute ? deploymentByRoute.get(matchedRoute.route) : undefined) ??
      allMemberRoutes.map((r) => deploymentByRoute.get(r) ?? deploymentByRelease.get(r)).find(Boolean);

    const base = {
      kind: "fleet" as const,
      serviceName,
      fleetName: f.metadata.name,
      release: metadataDeployment?.release ?? matchedRoute?.route ?? serviceName,
      namespace: f.metadata.namespace,
      catalogModel: metadataDeployment?.model,
      version: metadataDeployment?.version,
      variant: metadataDeployment?.variant,
    };

    if (matchedRoute) {
      const served = matchedRoute.models.includes(serviceName) ? serviceName : matchedRoute.models[0];
      claimedRoutes.add(matchedRoute.route);
      return {
        ...base,
        id: claimId(matchedRoute.route, fallbackId),
        route: matchedRoute.route,
        model: served,
        ready: true,
      };
    }

    if (isFleetStopped(f)) {
      return { ...base, id: claimId(fallbackId, fallbackId), model: "", ready: false, reason: { kind: "stopped" } };
    }

    const primaryRoute = activeMemberRoutes[0] ?? allMemberRoutes[0];
    if (!primaryRoute) {
      return { ...base, id: claimId(fallbackId, fallbackId), model: "", ready: false, reason: { kind: "noRoute" } };
    }
    const r = byRoute.get(primaryRoute);
    if (!r) {
      return {
        ...base,
        id: claimId(fallbackId, fallbackId),
        route: primaryRoute,
        model: "",
        ready: false,
        reason: { kind: "notPublished", route: primaryRoute },
      };
    }
    return {
      ...base,
      id: claimId(fallbackId, fallbackId),
      route: primaryRoute,
      model: "",
      ready: false,
      reason: { kind: "notServing", route: primaryRoute, error: r.error },
    };
  });

  const deploymentTargets = deployments
    .filter((d) => !d.route || !claimedRoutes.has(d.route))
    .map((d): Target => {
      const fallbackId = `${d.namespace}/${d.release}`;
      const base = {
        kind: "deployment" as const,
        release: d.release,
        namespace: d.namespace,
        catalogModel: d.model,
        version: d.version,
        variant: d.variant,
      };
      if (!d.route) return { ...base, id: claimId(fallbackId, fallbackId), model: "", ready: false, reason: { kind: "noRoute" } };
      const r = byRoute.get(d.route);
      if (!r) return { ...base, id: claimId(d.route, fallbackId), route: d.route, model: "", ready: false, reason: { kind: "notPublished", route: d.route } };
      const served = r.models?.[0];
      if (r.error || !served) return { ...base, id: claimId(d.route, fallbackId), route: d.route, model: "", ready: false, reason: { kind: "notServing", route: d.route, error: r.error } };
      return { ...base, id: claimId(d.route, fallbackId), route: d.route, model: served, ready: true };
    });

  return [...fleetTargets, ...deploymentTargets].sort((a, b) => {
    const readyDiff = Number(b.ready) - Number(a.ready);
    if (readyDiff !== 0) return readyDiff;
    const fleetDiff = Number(b.kind === "fleet") - Number(a.kind === "fleet");
    return fleetDiff;
  });
}

// findPreferredTarget resolves ?model= and/or ?route= query parameters against
// ready Playground targets, prioritizing ModelFleet service names, then served
// model names, then route/release names (with a case-insensitive fallback).
export function findPreferredTarget(targets: Target[], requestedModel: string, requestedRoute = ""): Target | undefined {
  const ready = targets.filter((t) => t.ready);
  if (!ready.length) return undefined;

  const routeNeedle = requestedRoute.trim();
  if (routeNeedle) {
    const byRoute = ready.find((t) => t.route === routeNeedle || t.id === routeNeedle);
    if (byRoute) return byRoute;
  }

  const needle = requestedModel.trim();
  if (!needle) return undefined;

  const exact =
    ready.find((t) => t.serviceName === needle || t.fleetName === needle) ??
    ready.find((t) => t.model === needle) ??
    ready.find((t) => t.route === needle || t.id === needle || t.release === needle);
  if (exact) return exact;

  const lower = needle.toLowerCase();
  return (
    ready.find((t) => t.serviceName?.toLowerCase() === lower || t.fleetName?.toLowerCase() === lower) ??
    ready.find((t) => t.model.toLowerCase() === lower) ??
    ready.find((t) => t.route?.toLowerCase() === lower || t.id.toLowerCase() === lower || t.release.toLowerCase() === lower)
  );
}
