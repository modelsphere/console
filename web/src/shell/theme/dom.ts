import type { PrimaryTheme } from '@modelsphere/ui'

import { applyDomContract, buildDomContract, DENSITY } from './contract'
import { effectivePalette, hasShellBoard, NARROW_NAVIGATION_QUERY } from './layout-traits'
import type { Preferences, ThemeMode } from './types'

export const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)'

export function resolveIsDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true
  if (mode === 'light') return false
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia(DARK_MEDIA_QUERY).matches
}

export function applyPreferencesToDOM(prefs: Preferences, primary: PrimaryTheme | null): void {
  if (typeof document === 'undefined') return
  const isDark = resolveIsDark(prefs.theme.mode)
  const narrow = typeof window !== 'undefined' && window.matchMedia?.(NARROW_NAVIGATION_QUERY).matches

  const sidebar = narrow
    ? { ...prefs.sidebar, collapsed: document.documentElement.getAttribute('data-sidebar-collapsed') !== 'false' }
    : prefs.sidebar
  document.documentElement.dataset.palette = effectivePalette(prefs.theme.palette, prefs.theme.layout)
  applyDomContract(
    document.documentElement,

    buildDomContract(
      prefs.theme,
      isDark,
      primary,
      sidebar,
      DENSITY,
      hasShellBoard(prefs.theme.layout),
      {}
    )
  )
}
