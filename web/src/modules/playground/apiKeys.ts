export interface SavedApiKey {
  id: string;
  name: string;
  value: string;
}

const STORAGE_KEY = "modelsphere.playground.apiKeys.v1";

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSavedApiKeys(): SavedApiKey[] {
  const s = storage();
  if (!s) return [];
  try {
    const raw = s.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedApiKey =>
        !!item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        typeof item.value === "string" &&
        item.value.trim().length > 0,
    );
  } catch {
    return [];
  }
}

function persist(keys: SavedApiKey[]): SavedApiKey[] {
  const s = storage();
  if (s) {
    try {
      s.setItem(STORAGE_KEY, JSON.stringify(keys));
    } catch {
      /* ignore quota errors */
    }
  }
  return keys;
}

export function saveApiKey(name: string, value: string): SavedApiKey[] {
  const trimmed = value.trim();
  if (!trimmed) return loadSavedApiKeys();
  const label = name.trim() || maskApiKey(trimmed);
  const current = loadSavedApiKeys().filter((k) => k.value !== trimmed);
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `key-${Date.now()}`;
  return persist([{ id, name: label, value: trimmed }, ...current]);
}

export function removeSavedApiKey(id: string): SavedApiKey[] {
  return persist(loadSavedApiKeys().filter((k) => k.id !== id));
}

export function maskApiKey(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 10) return trimmed ? `${trimmed.slice(0, 3)}***` : "";
  return `${trimmed.slice(0, 7)}***`;
}
