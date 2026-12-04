const { N } = require('./colors.cjs')

const SLATE_96 = 'oklch(0.968 0.007 247.9)' // 浅灰底：画布、轨道、hover
const SLATE_93 = 'oklch(0.929 0.013 255.5)' // 边框档：比上面深一档

const minimal = {
  light: {
    // 画布（板外面那圈）+ 侧栏坐的底。极简下**只有这一层是灰的**。
    '--surface-canvas': SLATE_96,
    // 外壳板：顶栏 + 内容区合成的那一块，纯白。
    '--surface-shell': N[100],
    '--surface-page': N[100],
    '--surface-toolbar': N[100],
    '--surface-section': 'oklch(0.985 0.003 247.9)',
    '--muted': SLATE_96,
    '--accent': SLATE_96,
    // 边框跟着偏冷一档，否则纯灰的线压在冷灰底上会显脏
    '--border': SLATE_93,
    '--input': SLATE_93,
    '--sidebar': N[100],
    '--sidebar-accent': SLATE_96,
    '--sidebar-border': SLATE_93,
  },
  dark: {
    '--surface-canvas': N[4],
    '--surface-shell': N[9],
    '--surface-page': N[9],
    '--surface-toolbar': N[9],
    // 介于 page(0.145) 与 shell(0.205) 之间，比默认档的暗色 section 更贴近板。
    '--surface-section': 'oklch(0.18 0 0)',
  },
}

const minimalWhite = {
  light: {
    ...minimal.light,
    '--surface-canvas': N[100],
    '--sidebar': N[100],
  },
  dark: minimal.dark,
}

const minimalGradient = {
  light: {
    ...minimal.light,
    '--surface-canvas': 'oklch(0.93 0.01 202)',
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
  default: null,
  minimal,
  'minimal-white': minimalWhite,
  'minimal-gradient': minimalGradient,
  'minimal-primary': minimalPrimary,
}

const PALETTE_VARS = [
  ...new Set(
    Object.values(PALETTES)
      .filter(Boolean)
      .flatMap((p) => [...Object.keys(p.light), ...Object.keys(p.dark)])
  ),
]

module.exports = { PALETTES, PALETTE_VARS }
