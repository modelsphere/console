// Palettes override a coordinated set of surface and border tokens in light and dark mode.

const { N } = require('./colors.cjs')

/** Cool slate distinguishes the light canvas and controls from the board. */
const SLATE_96 = 'oklch(0.968 0.007 247.9)'
const SLATE_93 = 'oklch(0.929 0.013 255.5)'

const minimal = {
  light: {
    // The canvas surrounds the board. Page and toolbar surfaces match the board itself.
    '--surface-canvas': SLATE_96,
    '--surface-shell': N[100],
    '--surface-page': N[100],
    '--surface-toolbar': N[100],
    '--surface-section': 'oklch(0.985 0.003 247.9)',
    '--muted': SLATE_96,
    '--accent': SLATE_96,
    '--border': SLATE_93,
    '--input': SLATE_93,
    '--sidebar': N[100],
    // The sidebar sits on the canvas, so its hover treatment must remain visible against that surface.
    '--sidebar-accent': SLATE_96,
    '--sidebar-border': SLATE_93,
  },
  dark: {
    '--surface-canvas': N[4],
    '--surface-shell': N[9],
    '--surface-page': N[9],
    '--surface-toolbar': N[9],
    '--surface-section': 'oklch(0.18 0 0)',
  },
}

/** The white palette relies on the board shadow for separation and shares the minimal dark palette. */
const minimalWhite = {
  light: {
    ...minimal.light,
    '--surface-canvas': N[100],
    '--sidebar': N[100],
  },
  dark: minimal.dark,
}

/** Only the shell canvas uses a gradient. Content surfaces stay solid. */
const minimalGradient = {
  light: {
    ...minimal.light,
    '--surface-canvas': 'oklch(0.93 0.01 202)',
    // Keep the sidebar transparent so the canvas gradient is continuous across its edge.
    '--surface-canvas-image':
      'linear-gradient(180deg, oklch(0.932 0.006 197) 0%, oklch(0.906 0.014 202.4) 20%, ' +
      'oklch(0.909 0.014 202.4) 32%, oklch(0.929 0.012 209.8) 46%, oklch(0.952 0.006 211) 60%, ' +
      'oklch(0.966 0.005 183) 72%, oklch(0.969 0.001 197.1) 82%, oklch(0.964 0.001 106.4) 100%)',
  },
  dark: {
    ...minimal.dark,
    '--surface-canvas': 'oklch(0.2 0.014 202)',
    '--surface-canvas-image':
      'linear-gradient(180deg, oklch(0.232 0.018 202) 0%, oklch(0.205 0.022 202.4) 20%, ' +
      'oklch(0.208 0.022 202.4) 32%, oklch(0.196 0.016 209.8) 46%, oklch(0.182 0.009 211) 60%, ' +
      'oklch(0.172 0.005 183) 72%, oklch(0.168 0.002 197.1) 82%, oklch(0.165 0.001 106.4) 100%)',
  },
}

/** Pass the primary hue through --canvas-h. Set --canvas-c to zero for a neutral gradient. */
const minimalPrimary = {
  light: {
    ...minimal.light,
    '--surface-canvas': 'oklch(0.93 calc(0.01 * var(--canvas-c, 1)) var(--canvas-h, 202))',
    '--surface-canvas-image': 'linear-gradient(180deg, ' +
      'oklch(0.932 calc(0.006 * var(--canvas-c, 1)) var(--canvas-h, 202)) 0%, oklch(0.906 calc(0.014 * var(--canvas-c, 1)) var(--canvas-h, 202)) 20%, oklch(0.909 calc(0.014 * var(--canvas-c, 1)) var(--canvas-h, 202)) 32%, oklch(0.929 calc(0.012 * var(--canvas-c, 1)) var(--canvas-h, 202)) 46%, oklch(0.952 calc(0.006 * var(--canvas-c, 1)) var(--canvas-h, 202)) 60%, oklch(0.966 calc(0.005 * var(--canvas-c, 1)) var(--canvas-h, 202)) 72%, oklch(0.969 calc(0.001 * var(--canvas-c, 1)) var(--canvas-h, 202)) 82%, oklch(0.964 calc(0.001 * var(--canvas-c, 1)) var(--canvas-h, 202)) 100%)',
  },
  dark: {
    ...minimal.dark,
    '--surface-canvas': 'oklch(0.2 calc(0.014 * var(--canvas-c, 1)) var(--canvas-h, 202))',
    '--surface-canvas-image': 'linear-gradient(180deg, ' +
      'oklch(0.232 calc(0.018 * var(--canvas-c, 1)) var(--canvas-h, 202)) 0%, oklch(0.205 calc(0.022 * var(--canvas-c, 1)) var(--canvas-h, 202)) 20%, oklch(0.208 calc(0.022 * var(--canvas-c, 1)) var(--canvas-h, 202)) 32%, oklch(0.196 calc(0.016 * var(--canvas-c, 1)) var(--canvas-h, 202)) 46%, oklch(0.182 calc(0.009 * var(--canvas-c, 1)) var(--canvas-h, 202)) 60%, oklch(0.172 calc(0.005 * var(--canvas-c, 1)) var(--canvas-h, 202)) 72%, oklch(0.168 calc(0.002 * var(--canvas-c, 1)) var(--canvas-h, 202)) 82%, oklch(0.165 calc(0.001 * var(--canvas-c, 1)) var(--canvas-h, 202)) 100%)',
  },
}

const PALETTES = {
  default: null, // Inherit base theme variables.
  minimal,
  'minimal-white': minimalWhite,
  'minimal-gradient': minimalGradient,
  'minimal-primary': minimalPrimary,
}

/** Clear all keys from the previous palette when switching or resetting. Inline overrides otherwise survive the switch. */
const PALETTE_VARS = [
  ...new Set(
    Object.values(PALETTES)
      .filter(Boolean)
      .flatMap((p) => [...Object.keys(p.light), ...Object.keys(p.dark)])
  ),
]

module.exports = { PALETTES, PALETTE_VARS }
