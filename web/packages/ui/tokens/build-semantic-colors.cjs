function buildSemanticColors(tokens) {
  const colors = {}
  const grouped = {}

  for (const key of Object.keys(tokens)) {
    const parts = key.split('-')
    if (parts.length === 2) {
      const [group, variant] = parts
      if (!grouped[group]) grouped[group] = {}
      grouped[group][variant] = `var(--${key})`
    } else {
      colors[key] = `var(--${key})`
    }
  }

  for (const [group, variants] of Object.entries(grouped)) {
    if (colors[group]) {
      colors[group] = { DEFAULT: colors[group], ...variants }
    } else {
      colors[group] = variants
    }
  }

  return colors
}

module.exports = { buildSemanticColors }
