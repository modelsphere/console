import { buildPrimaryTheme } from '@modelsphere/ui'

import { BUILT_IN_THEMES, DEFAULT_THEME_KEY } from './built-in-themes'
import type { Preferences } from './types'

const DEFAULT_THEME = BUILT_IN_THEMES.find((t) => t.key === DEFAULT_THEME_KEY)!

export const DEFAULT_PREFERENCES: Preferences = {
  theme: {
    mode: 'light',
    primary: 'blue', // 出厂档：蓝色（tokens 的 #2563EB，= shadcn 官方 blue）
    primaryCustom: buildPrimaryTheme(DEFAULT_THEME.swatch),
    primaryCustomHex: DEFAULT_THEME.swatch,
    semiDarkHeader: true, // 顶栏本来就是深色
    semiDarkSidebar: false, // 侧栏本来是浅色
    semiDarkSidebarSub: false, // 同上;且只在双列布局 + 深色侧边栏时才有意义
    layout: 'minimal', // 出厂档：极简（LF 2026-09-07）
    palette: 'minimal-gradient', // 出厂档：渐变（LF 2026-09-11；别的布局下按 effectivePalette 回默认）
    radius: 0.5, // = tokens spacing.ts 的 radiusBase
    density: 'default', // = 现状：--spacing 0.25rem + text-sm 14px，零视觉变化
    colorWeak: false,
    grayscale: false,
    pageBannerEnabled: true,
    pageBannerDescription: true,
    pageBannerIcon: false,
    pageTabsForm: 'line',
  },
  sidebar: {
    collapsed: false,
    width: 212, // 设置页原型的默认宽度；已保存的个人宽度保持不变。
    collapsedWidth: 64, // = w-16
    collapsedShowTitle: false,
    accordion: true, // = 原先写死的「同时只展开一个组」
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
