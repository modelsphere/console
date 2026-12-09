import { usePreferences, updatePreferences, type LayoutType } from "./theme";

export type Layout = LayoutType;

export const LAYOUTS: { value: Layout; key: string }[] = [
  { value: "mixed-nav", key: "mixedNav" },
  { value: "sidebar-mixed-nav", key: "sidebarTwoColumn" },
  { value: "vertical-two-column-nav", key: "twoColumn" },
  { value: "header-mixed-nav", key: "mixedTwoColumn" },
  { value: "sidebar-header-mixed-nav", key: "sidebarMixedTwoColumn" },
  { value: "classic", key: "classic" },
  { value: "minimal", key: "minimal" },
];

export const DEFAULT_LAYOUT: Layout = "mixed-nav";

export const STORAGE_KEY = "rise-preferences";
const SCHEMA_VERSION = 4;

function isLayout(v: unknown): v is Layout {
  return LAYOUTS.some((l) => l.value === v);
}

function parse(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

export function readLayout(storage: Pick<Storage, "getItem">): Layout {
  const theme = parse(storage.getItem(STORAGE_KEY)).theme as Record<string, unknown> | undefined;
  return isLayout(theme?.layout) ? theme.layout : DEFAULT_LAYOUT;
}

export function writeLayout(storage: Pick<Storage, "getItem" | "setItem">, layout: Layout): void {
  const prefs = parse(storage.getItem(STORAGE_KEY));
  const theme = (prefs.theme && typeof prefs.theme === "object" ? prefs.theme : {}) as Record<string, unknown>;
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...prefs, v: prefs.v ?? SCHEMA_VERSION, theme: { ...theme, layout } }));
}

export function useLayout(): Layout {
  return usePreferences().theme.layout;
}

export function setLayout(layout: Layout): void {
  updatePreferences({ theme: { layout } });
}
