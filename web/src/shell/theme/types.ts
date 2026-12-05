import type { PrimaryTheme } from '@modelsphere/ui'

export type ThemeMode = 'light' | 'dark' | 'auto'

export type PaletteKey = 'default' | 'minimal' | 'minimal-white' | 'minimal-gradient' | 'minimal-primary'

export type LayoutType =
  | 'mixed-nav'
  | 'classic'
  | 'vertical-two-column-nav'
  | 'sidebar-mixed-nav'
  | 'header-mixed-nav'
  | 'sidebar-header-mixed-nav'

  | 'minimal'

export interface ThemePreferences {
  mode: ThemeMode
  primary: string
  primaryCustom: PrimaryTheme
  primaryCustomHex: string
  semiDarkHeader: boolean
  semiDarkSidebar: boolean
  semiDarkSidebarSub: boolean
  layout: LayoutType
  palette: PaletteKey
  radius: number
  colorWeak: boolean
  grayscale: boolean
  density: DensityLevel
  pageBannerEnabled: boolean
  pageBannerDescription: boolean
  pageBannerIcon: boolean
  pageTabsForm: PageTabsForm
}

export type DensityLevel = 'compact' | 'default' | 'comfortable' | 'loose'

export type PageTabsForm = 'default' | 'line'

export interface SidebarPreferences {
  collapsed: boolean
  width: number
  collapsedWidth: number
  collapsedShowTitle: boolean
  accordion: boolean
}

export interface GeneralPreferences {
  dynamicTitle: boolean
  watermark: boolean
  watermarkText: string
  watermarkOpacity: number
}

export type WidgetPlacement = 'header' | 'user-menu' | 'hidden'
export type EntryPlacement = WidgetPlacement

export interface WidgetPreferences {
  themeToggle: WidgetPlacement
  themeSettings: Exclude<WidgetPlacement, 'hidden'>
  billing: WidgetPlacement
  language: WidgetPlacement
  notification: WidgetPlacement
}

export interface Preferences {
  theme: ThemePreferences
  sidebar: SidebarPreferences
  general: GeneralPreferences
  widget: WidgetPreferences
}
