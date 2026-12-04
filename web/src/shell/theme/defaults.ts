import { buildPrimaryTheme } from '@modelsphere/ui'

import { BUILT_IN_THEMES, DEFAULT_THEME_KEY } from './built-in-themes'
import type { Preferences } from './types'

const DEFAULT_THEME = BUILT_IN_THEMES.find((t) => t.key === DEFAULT_THEME_KEY)!

export const DEFAULT_PREFERENCES: Preferences = {
  theme: {
    mode: 'light',
    primary: 'blue',
    primaryCustom: buildPrimaryTheme(DEFAULT_THEME.swatch),
    primaryCustomHex: DEFAULT_THEME.swatch,
    semiDarkHeader: true,
    semiDarkSidebar: false,
    semiDarkSidebarSub: false,
    layout: 'minimal',
    palette: 'minimal-gradient',
    radius: 0.5,
    density: 'default',
    colorWeak: false,
    grayscale: false,
    pageBannerEnabled: true,
    pageBannerDescription: true,
    pageBannerIcon: false,
    pageTabsForm: 'line',
  },
  sidebar: {
    collapsed: false,
    width: 212,
    collapsedWidth: 64,
    collapsedShowTitle: false,
    accordion: true,
  },
  widget: {
    themeToggle: 'hidden',
    themeSettings: 'header',
    billing: 'user-menu',
    language: 'header',
    notification: 'hidden',
  },
  general: {
    dynamicTitle: true,
    watermark: false,
    watermarkText: '',
    watermarkOpacity: 6,
  },
}

export const SIDEBAR_WIDTH_MIN = 200
export const SIDEBAR_WIDTH_MAX = 320
export const SIDEBAR_WIDTH_STEP = 8

export const WIDGET_ITEMS = [
  { key: 'themeSettings', labelKey: 'preferences.widgetThemeSettings' },
  { key: 'themeToggle', labelKey: 'preferences.widgetThemeToggle' },
  { key: 'language', labelKey: 'preferences.widgetLanguage' },
] as const

export const WATERMARK_OPACITY_STEPS = [
  { value: 3, labelKey: 'preferences.watermarkLight' },
  { value: 6, labelKey: 'preferences.watermarkMedium' },
  { value: 10, labelKey: 'preferences.watermarkStrong' },
] as const

export const PREFERENCES_STORAGE_KEY = 'rise-preferences'

export const PREFERENCES_SCHEMA_VERSION = 4

export const RADIUS_STEPS = [0, 0.25, 0.5, 0.75, 1] as const

export const FONT_SIZE_MIN = 15
export const FONT_SIZE_MAX = 22
export const FONT_SIZE_STEP = 1
