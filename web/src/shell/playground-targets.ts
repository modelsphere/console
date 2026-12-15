import { useSyncExternalStore } from "react";
import type { PlaygroundTargetProvider } from "../../packages/plugin-sdk/src/types";

export interface RegisteredPlaygroundTargetProvider extends PlaygroundTargetProvider {
  plugin: string;
  registration: number;
}

let providers: readonly RegisteredPlaygroundTargetProvider[] = [];
let registration = 0;
const listeners = new Set<() => void>();

export function registerPlaygroundTargetProvider(plugin: string, provider: PlaygroundTargetProvider): () => void {
  if (!provider || typeof provider.id !== "string" || !provider.id.trim() || typeof provider.load !== "function") {
    throw new Error(`Invalid Playground target provider in plugin ${plugin}: id and load are required`);
  }
  if (provider.order !== undefined && (typeof provider.order !== "number" || !Number.isFinite(provider.order))) {
    throw new Error(`Invalid Playground target provider order: ${plugin}/${provider.id}`);
  }
  if (provider.permission !== undefined && (typeof provider.permission !== "string" || !provider.permission.trim())) {
    throw new Error(`Invalid Playground target provider permission: ${plugin}/${provider.id}`);
  }
  for (const path of [provider.catalogPath, provider.managePath]) {
    if (path !== undefined && (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || /[\\\s]/.test(path))) {
      throw new Error(`Invalid Playground target provider path: ${plugin}/${provider.id}`);
    }
  }
  if (providers.some((entry) => entry.plugin === plugin && entry.id === provider.id)) {
    throw new Error(`Duplicate Playground target provider: ${plugin}/${provider.id}`);
  }
  const entry = { ...provider, plugin, registration: ++registration };
  providers = [...providers, entry].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  listeners.forEach((listener) => listener());
  return () => {
    if (!providers.includes(entry)) return;
    providers = providers.filter((candidate) => candidate !== entry);
    listeners.forEach((listener) => listener());
  };
}

export function getPlaygroundTargetProviders(): readonly RegisteredPlaygroundTargetProvider[] {
  return providers;
}

export function usePlaygroundTargetProviders(): readonly RegisteredPlaygroundTargetProvider[] {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, getPlaygroundTargetProviders, getPlaygroundTargetProviders);
}
