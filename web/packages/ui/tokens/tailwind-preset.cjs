/** Emit base color variables before their .dark overrides so dark mode wins at equal specificity. */

const {
  radius,
  radiusBase,
  shadows,
  fontFamily,
  fontSizeBase,
  keyframes,
  animation,
} = require('./design-tokens.cjs')
const { lightColors, darkColors, softText } = require('./colors.cjs')
const {
  cockpitColors,
  darkCockpitColors,
  topologyColors,
  darkTopologyColors,
} = require('./viz-colors.cjs')
const { buildSemanticColors } = require('./build-semantic-colors.cjs')

const cssVars = (tokens) =>
  Object.fromEntries(Object.entries(tokens).map(([k, v]) => [`--${k}`, v]))

/** Map camelCase cockpit keys to kebab-case --cockpit-* variables. */
const cockpitVars = (tokens) =>
  Object.fromEntries(
    Object.entries(tokens).map(([k, v]) => [
      `--cockpit-${k.replace(/([A-Z])/g, '-$1').toLowerCase()}`,
      v,
    ])
  )

const topologyVars = (c) => ({
  '--topology-bg': c.bg,
  '--cluster': c.cluster,
  '--cluster-foreground': c.clusterForeground,
  '--node-group': c.nodeGroup,
  '--node-group-foreground': c.nodeGroupForeground,
  '--node': c.node,
  '--node-foreground': c.nodeForeground,
})

/** A continuous outward pulse marks transitional states such as starting or deleting. */
const statusHalo = {
  keyframes: {
    /** Indeterminate progress for table refreshes that keep existing rows visible. */
    'loading-slide': {
      '0%': { transform: 'translateX(-100%)' },
      '100%': { transform: 'translateX(400%)' },
    },
    'status-halo': {
      '0%': { transform: 'scale(1)', opacity: '0.45' },
      '100%': { transform: 'scale(1.9)', opacity: '0' },
    },
  },
  animation: {
    'status-halo': 'status-halo 1.8s ease-out infinite',
    'loading-slide': 'loading-slide 1.2s ease-in-out infinite',
  },
}

const localPreset = {
  darkMode: ['class'],
  theme: {
    container: {
      center: true,
      padding: '2rem',
      screens: { '2xl': '1400px' },
    },
    extend: {
      colors: buildSemanticColors(lightColors),
      boxShadow: shadows,
      fontFamily,
      fontSize: {
        interface: ['var(--text-interface)', { lineHeight: '1.6' }],
        'page-title': ['var(--text-page-title)', { lineHeight: '1.25' }],
      },
      // Keep the unqualified rounded utility in sync with the configured radius.
      borderRadius: {
        ...radius,
        DEFAULT: 'calc(var(--radius) - 2px)',
      },
      keyframes: { ...keyframes, ...statusHalo.keyframes },
      animation: { ...animation, ...statusHalo.animation },
    },
  },
  plugins: [
    function ({ addUtilities }) {
      addUtilities({
        '.switch-motion': {
          '--switch-progress': '0',
          '--switch-thumb-size': '1rem',
          transition: 'all 150ms ease, background-color 350ms ease, --switch-progress 350ms cubic-bezier(0.34, 1.56, 0.64, 1)',
          '@supports (transition-timing-function: linear(0, 1))': {
            transition: 'all 150ms ease, background-color 350ms ease, --switch-progress 350ms linear(0, 0.0624, 0.2128, 0.4036, 0.5988, 0.7741, 0.9158, 1.0189, 1.0846, 1.118, 1.1262, 1.1169, 1.0972, 1.0728, 1.0483, 1.0265, 1.0091, 0.9966, 0.9887, 0.9849, 0.9841, 0.9854, 0.988, 0.9911, 0.9942, 0.9969, 0.999, 1.0006, 1.0015, 1.0019, 1.002, 1.0018, 1.0015, 1.0011, 1.0007, 1)',
          },
          '&[data-checked]': { '--switch-progress': '1' },
          '&[data-size="sm"]': { '--switch-thumb-size': '0.75rem' },
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
        },
        '.switch-thumb-motion': {
          '--switch-thumb-width': 'calc(var(--switch-thumb-size) * (1 + 0.45 * sin(clamp(0, var(--switch-progress), 1) * 180deg)))',
          width: 'var(--switch-thumb-width)',
          height: 'var(--switch-thumb-size)',
          translate: 'calc(var(--switch-progress) * (var(--switch-thumb-size) - 2px) - (var(--switch-thumb-width) - var(--switch-thumb-size)) / 2) 0',
          transition: 'background-color 350ms ease',
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
        },
        '.button-press': {
          scale: '1',
          transition: 'all 150ms ease, scale 600ms cubic-bezier(0.34, 1.56, 0.64, 1)',
          '@supports (transition-timing-function: linear(0, 1))': {
            transition: 'all 150ms ease, scale 600ms linear(0, 0.0413, 0.1499, 0.3029, 0.4786, 0.6582, 0.8266, 0.9729, 1.0901, 1.1751, 1.2281, 1.2517, 1.2502, 1.2292, 1.1945, 1.1517, 1.106, 1.0617, 1.0219, 0.9888, 0.9637, 0.9469, 0.9378, 0.9356, 0.939, 0.9465, 0.9567, 0.9681, 0.9797, 0.9903, 0.9995, 1.0067, 1.0119, 1.015, 1.0163, 1.016, 1.0145, 1.0121, 1.0093, 1.0064, 1)',
          },
          '&:is(:active, [data-press-active]):not(:disabled):not([aria-disabled="true"]):not([data-disabled])': {
            scale: '0.92',
            transition: 'all 150ms ease, scale 80ms ease-out',
            // Preserve the hit area while the button scales down.
            '&::before': {
              content: '""',
              position: 'absolute',
              inset: '-4.347827%',
            },
          },
          '@media (prefers-reduced-motion: reduce)': {
            '&, &:is(:active, [data-press-active]):not(:disabled):not([aria-disabled="true"]):not([data-disabled])': {
              scale: '1',
              transition: 'none',
              '&::before': { content: 'none' },
            },
          },
        },
      })
    },
    function ({ addBase }) {
      addBase({
        '@property --switch-progress': {
          syntax: '"<number>"',
          inherits: 'true',
          'initial-value': '0',
        },
        ':root': {
          // Scale type with density while preserving minimum sizes for small labels.
          '--text-xs': 'max(11px, calc(var(--font-size-base) * 0.75))',
          '--text-page-title': 'calc(var(--font-size-base) * 1.5)',
          '--text-interface': 'max(12px, calc(var(--font-size-base) * 0.8125))',
          '--text-sm': 'max(12px, calc(var(--font-size-base) * 0.875))',
          '--text-base': 'var(--font-size-base)',
          '--text-lg': 'calc(var(--font-size-base) * 1.125)',
          '--text-xl': 'calc(var(--font-size-base) * 1.25)',
          '--text-2xl': 'calc(var(--font-size-base) * 1.5)',
          '--text-3xl': 'calc(var(--font-size-base) * 1.875)',
          // Use unitless line heights so line boxes scale with the configured font size.
          '--text-xs--line-height': 'calc(1 / 0.75)',
          '--text-sm--line-height': 'calc(1.25 / 0.875)',
          '--text-base--line-height': 'calc(1.5 / 1)',
          '--text-lg--line-height': 'calc(1.75 / 1.125)',
          '--text-xl--line-height': 'calc(1.75 / 1.25)',
          '--text-2xl--line-height': 'calc(2 / 1.5)',
          '--text-3xl--line-height': 'calc(2.25 / 1.875)',
          '--radius': radiusBase,
          // Expose radius variables for Tailwind v4 utilities.
          '--radius-sm': 'calc(var(--radius) - 4px)',
          '--radius-md': 'calc(var(--radius) - 2px)',
          '--radius-lg': 'var(--radius)',
          '--radius-xl': 'calc(var(--radius) + 4px)',
          '--font-size-base': fontSizeBase,
          // Share the monospace stack between host styles and the editor.
          '--font-code': fontFamily.code.join(', '),
          // Code font size and line height are shared with Monaco and independent of interface density.
          '--code-font-size': '13px',
          '--code-line-height': '20px',
          ...cssVars(lightColors),
          ...cockpitVars(cockpitColors),
          ...topologyVars(topologyColors),
        },
        '.dark': {
          ...cssVars(darkColors),
          ...cockpitVars(darkCockpitColors),
          ...topologyVars(darkTopologyColors),
        },
        // Apply softer text only to the light root when the host has selected a colored primary theme.
        ':root[data-primary-tone=colored]:not(.dark)': cssVars(softText),
      })

      addBase({
        // Enable disambiguated glyphs for machine-readable identifiers.
        '.font-mono': { 'font-feature-settings': '"ss02", "zero", "tnum"' },
        // Disable ligatures in monospace text to keep operators such as -> and != distinct in logs.
        '.font-code': { 'font-feature-settings': '"liga" 0, "calt" 0' },
        '*': { 'border-color': 'var(--border)' },
        body: {
          'background-color': 'var(--background)',
          color: 'var(--foreground)',
          'font-size': 'var(--font-size-base)',
        },
      })
    },
  ],
}

module.exports = localPreset
module.exports.default = localPreset
module.exports.edgePreset = localPreset
module.exports.buildSemanticColors = buildSemanticColors
