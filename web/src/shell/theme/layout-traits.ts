import type { LayoutType } from './types'

export function hasSidebarSub(layout: LayoutType): boolean {
  return (
    layout === 'vertical-two-column-nav' ||
    layout === 'sidebar-mixed-nav' ||
    layout === 'header-mixed-nav' ||
    layout === 'sidebar-header-mixed-nav'
  )
}

export const BOARD_LAYOUTS: LayoutType[] = ['minimal']

export function hasShellBoard(layout: LayoutType): boolean {
  return BOARD_LAYOUTS.includes(layout)
}

export function hasFixedChrome(layout: LayoutType): boolean {
  return layout === 'minimal'
}

export const PALETTE_REQUIRES_LAYOUT: Record<string, LayoutType[]> = {
  minimal: BOARD_LAYOUTS,
  'minimal-white': BOARD_LAYOUTS,
  'minimal-gradient': BOARD_LAYOUTS,
  'minimal-primary': BOARD_LAYOUTS,
}

export const LAYOUT_DEFAULT_PALETTE: Record<string, string> = {
  minimal: 'minimal-gradient',
}

export function paletteAppliesTo(palette: string | undefined, layout: string): boolean {
  const required = PALETTE_REQUIRES_LAYOUT[palette ?? 'default']
  return !required || required.includes(layout as LayoutType)
}

export function effectivePalette(palette: string | undefined, layout: string): string {
  const key = palette ?? 'default'
  const chosen = key !== 'default' && paletteAppliesTo(key, layout) ? key : 'default'
  return chosen === 'default' ? (LAYOUT_DEFAULT_PALETTE[layout] ?? 'default') : chosen
}

export const NARROW_NAVIGATION_QUERY = '(max-width: 767px)'
