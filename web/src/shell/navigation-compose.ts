import type { LucideIcon } from "lucide-react";
import type { ConsoleModule, NavGroup, NavItem } from "./module";
import { entryItem, entryVisible, type RegisteredEntry } from "./navigation-registry";
import type { CompositionGroup, HostNavigation } from "./navigation-types";

export interface Placement {
  entry: RegisteredEntry;
  application: string;
  group: string;
  title: string;
  ns?: string;
  icon?: LucideIcon;
  explicit: boolean;
  rank?: number;
}

export function compositionPlacements(groups: CompositionGroup[], entries: RegisteredEntry[], application: string, ns?: string, scope?: string): Placement[] {
  return groups.flatMap(group => group.menus.flatMap((reference, index) => {
    if (scope && reference.scope && reference.scope !== scope) return [];
    const entry = entries.find(candidate => candidate.provider === reference.provider && candidate.name === reference.entry);
    const context = reference.scope ?? scope;
    return entry && (!context || (entry.menu.scope ?? "platform") === context)
      ? [{ entry, application, group: group.name, title: group.title, ns: ns ?? group.ns, icon: group.icon, explicit: true, rank: entry.menu.section ? entry.menu.order ?? index : index }] : [];
  }));
}

export function defaultPlacements(modules: ConsoleModule[], entries: RegisteredEntry[], host: HostNavigation): Placement[] {
  const groups = new Map(modules.map(module => [module.id, module]));
  return entries.filter(entry => entry.legacy || entry.menu.section).flatMap<Placement>(entry => {
    if (entry.menu.section) {
      const section = host.groups.find(candidate => candidate.name === entry.menu.section);
      if (!section) throw new Error(`Unknown navigation section "${entry.menu.section}" for "${entry.id}"`);
      return [{ entry, application: "console", group: section.name, title: section.title, ns: section.ns, icon: section.icon, explicit: false }];
    }
    const target = entry.menu.parent ?? entry.module.id;
    const owner = groups.get(target);
    const group = host.groups.find(candidate => candidate.name === target);
    if (owner) return [{ entry, application: "console", group: owner.id, title: group?.title ?? owner.title, ns: owner.id, icon: group?.icon, explicit: false }];
    return group ? [{ entry, application: "console", group: group.name, title: group.title, ns: group.ns, icon: group.icon, explicit: false }] : [];
  });
}

function orderedItems(items: NavItem[], explicit: Map<string, number>): NavItem[] {
  const groups = new Map<string, NavItem[]>();
  const order = (left: NavItem, right: NavItem) => {
    const leftIndex = explicit.get(left.to);
    const rightIndex = explicit.get(right.to);
    return (leftIndex ?? left.order ?? 999) - (rightIndex ?? right.order ?? 999);
  };
  for (const item of [...items].sort(order)) {
    const group = item.group ?? "";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push({ ...item, ...(item.children ? { children: orderedItems(item.children, explicit) } : {}) });
  }
  return [...groups.values()].flat();
}

function groupItems(placements: Placement[]): NavItem[] {
  const items = new Map(placements.map(placement => [placement.entry.id, entryItem(placement.entry)]));
  const roots: NavItem[] = [];
  for (const placement of placements) {
    const item = items.get(placement.entry.id)!;
    if (placement.explicit) item.group = undefined;
    const parent = placements.find(candidate => candidate.entry.module.id === placement.entry.module.id && candidate.entry.path === placement.entry.menu.treeParent);
    if (parent) (items.get(parent.entry.id)!.children ??= []).push(item);
    else roots.push(item);
  }
  const explicit = new Map(placements.flatMap((placement, index) => placement.explicit ? [[placement.entry.path, placement.rank ?? index] as const] : []));
  return orderedItems(roots, explicit);
}

export function navigationGroups(placements: Placement[], entries: RegisteredEntry[], has: (permission: string) => boolean): NavGroup[] {
  const groups = new Map<string, Placement[]>();
  for (const placement of placements) {
    if (!groups.has(placement.group)) groups.set(placement.group, []);
    groups.get(placement.group)!.push(placement);
  }
  return [...groups.values()].map(group => ({
    id: `${group[0].application}/${group[0].group}`, title: group[0].title || undefined, ns: group[0].ns,
    icon: group.find(placement => placement.icon)?.icon,
    items: groupItems(group.filter(placement => entryVisible(placement.entry, entries, has))),
    paths: group.flatMap(placement => [placement.entry.path, `${placement.entry.path}/*`]),
  })).filter(group => group.items.length);
}
