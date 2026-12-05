import type { PrimaryTheme } from '@modelsphere/ui'

import type { DensityLevel, SidebarPreferences, ThemePreferences } from './types'

export interface DomContract {
  dark: boolean
  layout: string
  sidebarCollapsed: boolean
  pageBanner: boolean
  pageBannerStyle: string
  pageTabsStyle: string
  pageTabsForm: string
  surface: string | null
  primaryTone: string | null
  pageBannerDescription: boolean
  pageBannerIcon: boolean
  vars: Record<string, string | null>
}

export const DENSITY: Record<DensityLevel, { '--spacing': string; '--font-size-base': string }> = {
  compact: { '--spacing': '0.21875rem', '--font-size-base': '13.7143px' },
  default: { '--spacing': '0.25rem', '--font-size-base': '16px' },
  comfortable: { '--spacing': '0.28125rem', '--font-size-base': '17.1429px' },
  loose: { '--spacing': '0.3125rem', '--font-size-base': '18.2857px' },
}

export function buildDomContract(
  theme: ThemePreferences,
  isDark: boolean,
  primary: PrimaryTheme | null,
  sidebar: SidebarPreferences,
  density: Record<string, Record<string, string>>,
  shellBoard: boolean,
  palette: Record<string, string | null>
): DomContract {
  return {
    dark: isDark,
    layout: theme.layout,
    sidebarCollapsed: sidebar.collapsed,
    pageBanner: theme.pageBannerEnabled ?? true,
    pageBannerStyle: theme.layout === 'classic' ? 'classic' : 'default',
    pageTabsStyle: theme.layout === 'classic' ? 'classic' : 'default',
    pageTabsForm: theme.pageTabsForm ?? 'line',
    surface: shellBoard ? 'board' : null,
    primaryTone: primary ? 'colored' : null,
    pageBannerDescription: theme.pageBannerDescription ?? true,
    pageBannerIcon: theme.pageBannerIcon ?? false,
    vars: {
      '--radius': theme.radius + 'rem',
      ...density[theme.density ?? 'default'],

      ...palette,

      '--sidebar-width': (sidebar.collapsed ? sidebar.collapsedWidth : sidebar.width) + 'px',
      '--primary': primary ? (isDark ? primary.dark : primary.light) : null,
      '--primary-foreground': primary ? (isDark ? primary.fgDark : primary.fgLight) : null,

      '--ring': primary ? (isDark ? primary.dark : primary.light) : null,
      '--sidebar-primary': primary ? (isDark ? primary.dark : primary.light) : null,
      '--sidebar-primary-foreground': primary ? (isDark ? primary.fgDark : primary.fgLight) : null,
      '--sidebar-ring': primary ? (isDark ? primary.dark : primary.light) : null,

      '--canvas-h': (function () {
        const v = primary ? (isDark ? primary.dark : primary.light) : null
        const m = v ? /oklch\(\s*[\d.]+%?\s+([\d.]+)\s+([\d.]+)/.exec(v) : null
        return m ? m[2] : '0'
      })(),
      '--canvas-c': (function () {
        const v = primary ? (isDark ? primary.dark : primary.light) : null
        const m = v ? /oklch\(\s*[\d.]+%?\s+([\d.]+)/.exec(v) : null
        return m && parseFloat(m[1]) > 0.005 ? '1' : '0'
      })(),
      filter: (function () {
        const fs = []
        if (theme.colorWeak) fs.push('saturate(180%) contrast(105%)')
        if (theme.grayscale) fs.push('grayscale(100%)')
        return fs.length ? fs.join(' ') : null
      })(),
    },
  }
}

export function applyDomContract(root: HTMLElement, contract: DomContract): void {
  root.classList.toggle('dark', contract.dark)
  root.setAttribute('data-layout', contract.layout)
  root.setAttribute('data-sidebar-collapsed', contract.sidebarCollapsed ? 'true' : 'false')
  root.setAttribute('data-page-banner', contract.pageBanner ? 'on' : 'off')
  root.setAttribute('data-page-banner-style', contract.pageBannerStyle)
  root.setAttribute('data-page-tabs-style', contract.pageTabsStyle)
  root.setAttribute('data-page-tabs-form', contract.pageTabsForm)
  root.setAttribute('data-page-banner-desc', contract.pageBannerDescription ? 'on' : 'off')
  root.setAttribute('data-page-banner-icon', contract.pageBannerIcon ? 'on' : 'off')

  if (contract.surface) root.setAttribute('data-surface', contract.surface)
  else root.removeAttribute('data-surface')
  if (contract.primaryTone) root.setAttribute('data-primary-tone', contract.primaryTone)
  else root.removeAttribute('data-primary-tone')
  const vars = contract.vars
  for (const key in vars) {
    const value = vars[key]
    if (value === null) root.style.removeProperty(key)
    else root.style.setProperty(key, value)
  }
}

export function parseStoredGroup<T>(
  raw: string | null,
  group: string,
  defaults: T,
  version: number
): T {
  if (!raw) return defaults
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || parsed.v !== version) return defaults

    if (group === 'widget') {
      const stored = parsed[group] || {}
      return Object.fromEntries(Object.entries(defaults as Record<string, unknown>).map(([key, value]) =>
        [key, key === 'themeSettings' && stored[key] !== 'header' && stored[key] !== 'user-menu'
          ? value
          : Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : value]
      )) as T
    }
    const stored = Object.assign({}, parsed[group] || {})

    if (group === 'theme') delete stored.dockStyle

    if (group === 'sidebar' && parsed.sidebarWidthVersion !== 1 && stored.width === 256) {
      stored.width = (defaults as { width?: number }).width
    }
    for (const [key, fallback] of Object.entries(defaults as Record<string, unknown>)) {
      if (stored[key] === null || typeof stored[key] !== typeof fallback) delete stored[key]
    }
    return Object.assign({}, defaults, stored)
  } catch (e) {
    return defaults
  }
}
