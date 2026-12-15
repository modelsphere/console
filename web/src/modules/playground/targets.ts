import type { PlaygroundExternalTarget } from "../../../packages/plugin-sdk/src/types";

export interface Target {
  id: string;
  route?: string;
  model: string;
  label: string;
  kind: "external" | "router";
  detailPath?: string;
  groupLabel?: string;
  badge?: string;
  meta?: Record<string, unknown>;
  ready: boolean;
}

export function externalTarget(plugin: string, provider: string, target: PlaygroundExternalTarget): Target {
  return {
    id: `external:${encodeURIComponent(plugin)}/${encodeURIComponent(provider)}/${encodeURIComponent(target.id)}`,
    kind: "external",
    model: target.modelName,
    label: target.label,
    ready: target.status === "ready",
    route: target.route,
    detailPath: target.detailPath,
    groupLabel: target.groupLabel,
    badge: target.badge,
    meta: target.meta,
  };
}

export function targetTitle(target: Target): string {
  return target.label;
}

export function targetLabel(target: Target): string {
  if (!target.ready || !target.model || target.model === target.label) return target.label;
  return `${target.label} · ${target.model}`;
}

export function findPreferredTarget(targets: Target[], requestedModel: string, requestedRoute = ""): Target | undefined {
  const ready = targets.filter((target) => target.ready);
  const route = requestedRoute.trim();
  if (route) {
    const match = ready.find((target) => target.route === route || target.id === route);
    if (match) return match;
  }
  const model = requestedModel.trim();
  if (!model) return undefined;
  const exact = ready.find((target) => target.model === model) ?? ready.find((target) => target.label === model || target.route === model || target.id === model);
  if (exact) return exact;
  const lower = model.toLowerCase();
  return ready.find((target) => target.model.toLowerCase() === lower) ?? ready.find((target) => target.label.toLowerCase() === lower || target.route?.toLowerCase() === lower || target.id.toLowerCase() === lower);
}
