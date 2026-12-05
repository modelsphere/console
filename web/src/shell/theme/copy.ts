'use client'

import { copyToClipboard } from '@modelsphere/ui'

import { DEFAULT_PREFERENCES } from './defaults'
import { getPreferences } from './store'
import type { Preferences } from './types'

export function buildPreferencesDiff(prefs = getPreferences()): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const group of Object.keys(DEFAULT_PREFERENCES) as (keyof Preferences)[]) {
    const defaults: Record<string, unknown> = { ...DEFAULT_PREFERENCES[group] }
    const changes = Object.entries(prefs[group]).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(defaults[key]))
    if (changes.length) out[group] = Object.fromEntries(changes)
  }
  return out
}

export function copyPreferencesDiff(): Promise<boolean> {
  return copyToClipboard(JSON.stringify(buildPreferencesDiff(), null, 2))
}
