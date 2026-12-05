import type { PrimaryTheme } from '@modelsphere/ui'

import { BUILT_IN_THEMES } from './built-in-themes'
import type { ThemePreferences } from './types'

export function resolvePrimaryTheme(theme: ThemePreferences): PrimaryTheme | null {
  if (theme.primary === 'custom') return theme.primaryCustom
  const hit = BUILT_IN_THEMES.find((t) => t.key === theme.primary)
  return hit ? hit.theme : null
}
