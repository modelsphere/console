'use client'

import React, { useSyncExternalStore } from 'react'

import { resolveIsDark } from './dom'
import { resolvePrimaryTheme } from './resolve'
import { getPreferences, getServerPreferences, subscribe } from './store'
import type { Preferences } from './types'

import { hasFixedChrome } from './layout-traits'

export { BUILT_IN_THEMES, findBuiltInTheme } from './built-in-themes'
export type { BuiltInTheme } from './built-in-themes'

export {
  DEFAULT_PREFERENCES,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_SIZE_STEP,
  PREFERENCES_SCHEMA_VERSION,
  PREFERENCES_STORAGE_KEY,
  RADIUS_STEPS,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STEP,
  WATERMARK_OPACITY_STEPS,
  WIDGET_ITEMS,
} from './defaults'
export { applyPreferencesToDOM, resolveIsDark } from './dom'
export {
  hasSidebarSub,
  hasShellBoard,
  hasFixedChrome,
} from './layout-traits'
export { resolvePrimaryTheme } from './resolve'
export { getIsDark, getPreferences, resetPreferences, updatePreferences } from './store'
export type {
  EntryPlacement,
  LayoutType,
  Preferences,
  ThemeMode,
  ThemePreferences,
  WidgetPlacement,
  WidgetPreferences,
} from './types'

export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, getPreferences, getServerPreferences)
}

export function useShellTheme(part: 'header' | 'sidebar' | 'sidebar-sub'): {
  className: 'dark' | ''
  style?: React.CSSProperties
} {
  const { theme } = usePreferences()

  const semi =
    hasFixedChrome(theme.layout)
      ? false
      : part === 'header'
        ? theme.semiDarkHeader
        : part === 'sidebar-sub'
          ? theme.semiDarkSidebar && theme.semiDarkSidebarSub
          : theme.semiDarkSidebar
  const realDark = resolveIsDark(theme.mode)
  const dark = realDark || semi
  if (!dark) return { className: '' }

  const t = resolvePrimaryTheme(theme)

  const navyChrome = semi && !realDark
  // Use the deeper royal primary tone for solid brand and avatar fills on the dark navy header.
  const headerBrand = part === 'header' && navyChrome

  return {
    className: 'dark',
    style: {
      ...(t
        ? headerBrand
          ? { '--primary': t.light, '--primary-foreground': t.fgLight }
          : { '--primary': t.dark, '--primary-foreground': t.fgDark }
        : {}),
      ...(navyChrome
        ? {
            '--sidebar': 'var(--chrome)',
            '--sidebar-accent': 'var(--chrome-accent)',
            '--sidebar-border': 'var(--chrome-accent)',
            '--sidebar-foreground': 'var(--chrome-foreground)',
          }
        : {}),
    } as React.CSSProperties,
  }
}
