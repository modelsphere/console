import { buildPrimaryTheme, type PrimaryTheme } from '@modelsphere/ui'

export interface BuiltInTheme {
  key: string
  label: string
  swatch: string
  theme: PrimaryTheme | null
}

export const BUILT_IN_THEMES: BuiltInTheme[] = [

  { key: 'neutral', label: '默认', swatch: '#171717', theme: null },

  { key: 'blue', label: '蓝色', swatch: '#2563EB', theme: buildPrimaryTheme('#2563EB', '#3B82F6') },
  { key: 'violet', label: '紫罗兰', swatch: '#7166F0', theme: buildPrimaryTheme('#7166F0') },
  { key: 'deepGreen', label: '深绿色', swatch: '#0D9496', theme: buildPrimaryTheme('#0D9496') },
  { key: 'orange', label: '橙黄色', swatch: '#C1420B', theme: buildPrimaryTheme('#C1420B') },
]

export const DEFAULT_THEME_KEY = 'neutral'

export function findBuiltInTheme(key: string): BuiltInTheme | undefined {
  return BUILT_IN_THEMES.find((t) => t.key === key)
}
