import { parseStoredGroup } from './contract'
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_SCHEMA_VERSION,
  PREFERENCES_STORAGE_KEY,
} from './defaults'
import { applyPreferencesToDOM, DARK_MEDIA_QUERY, resolveIsDark } from './dom'
import { resolvePrimaryTheme } from './resolve'
import type { Preferences } from './types'

type Listener = () => void

const listeners = new Set<Listener>()
let snapshot: Preferences = DEFAULT_PREFERENCES

function readStored(): Preferences {
  if (typeof window === 'undefined') return DEFAULT_PREFERENCES
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(PREFERENCES_STORAGE_KEY)
  } catch {
    return DEFAULT_PREFERENCES
  }
  const theme = parseStoredGroup(raw, 'theme', DEFAULT_PREFERENCES.theme, PREFERENCES_SCHEMA_VERSION)
  return {
    theme: {
      ...theme,
      // Lock the shell layout to mixed-nav regardless of prior stored values.
      layout: DEFAULT_PREFERENCES.theme.layout,
    },
    sidebar: parseStoredGroup(
      raw,
      'sidebar',
      DEFAULT_PREFERENCES.sidebar,
      PREFERENCES_SCHEMA_VERSION
    ),
    general: parseStoredGroup(
      raw,
      'general',
      DEFAULT_PREFERENCES.general,
      PREFERENCES_SCHEMA_VERSION
    ),
    widget: parseStoredGroup(
      raw,
      'widget',
      DEFAULT_PREFERENCES.widget,
      PREFERENCES_SCHEMA_VERSION
    ),
  }
}

function persist(prefs: Preferences): void {
  if (typeof window === 'undefined') return
  try {
    const payload = { v: PREFERENCES_SCHEMA_VERSION, sidebarWidthVersion: 1, ...prefs }
    window.localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // The current tab can still apply preferences when storage is unavailable.
  }
}

function notify(): void {
  listeners.forEach((l) => l())
}

let mediaQuery: MediaQueryList | null = null
function handleSystemChange(): void {
  snapshot = { ...snapshot }
  applyPreferencesToDOM(snapshot, resolvePrimaryTheme(snapshot.theme))
  notify()
}
function syncSystemListener(mode: Preferences['theme']['mode']): void {
  if (typeof window === 'undefined' || !window.matchMedia) return
  if (!mediaQuery) mediaQuery = window.matchMedia(DARK_MEDIA_QUERY)
  mediaQuery.removeEventListener('change', handleSystemChange)
  if (mode === 'auto') mediaQuery.addEventListener('change', handleSystemChange)
}

export function getPreferences(): Preferences {
  return snapshot
}

export function getServerPreferences(): Preferences {
  return DEFAULT_PREFERENCES
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function updatePreferences(patch: {
  theme?: Partial<Preferences['theme']>
  sidebar?: Partial<Preferences['sidebar']>
  general?: Partial<Preferences['general']>
  widget?: Partial<Preferences['widget']>
}): void {
  snapshot = {
    theme: {
      ...snapshot.theme,
      ...(patch.theme ?? {}),
      layout: DEFAULT_PREFERENCES.theme.layout,
    },
    sidebar: { ...snapshot.sidebar, ...(patch.sidebar ?? {}) },
    general: { ...snapshot.general, ...(patch.general ?? {}) },
    widget: { ...snapshot.widget, ...(patch.widget ?? {}) },
  }
  applyPreferencesToDOM(snapshot, resolvePrimaryTheme(snapshot.theme))
  syncSystemListener(snapshot.theme.mode)
  notify()
  persist(snapshot)
}

export function resetPreferences(): void {
  snapshot = DEFAULT_PREFERENCES
  applyPreferencesToDOM(snapshot, resolvePrimaryTheme(snapshot.theme))
  syncSystemListener(snapshot.theme.mode)
  notify()
  persist(snapshot)
}

export function getIsDark(): boolean {
  return resolveIsDark(snapshot.theme.mode)
}

function init(): void {
  if (typeof window === 'undefined') return
  // Apply preference changes and resets from other tabs to this tab’s shell.
  window.addEventListener("storage", (event) => {
    if (event.key !== PREFERENCES_STORAGE_KEY && event.key !== null) return
    snapshot = readStored()
    syncSystemListener(snapshot.theme.mode)
    handleSystemChange()
  })
  snapshot = readStored()
  applyPreferencesToDOM(snapshot, resolvePrimaryTheme(snapshot.theme))
  syncSystemListener(snapshot.theme.mode)
}

init()
