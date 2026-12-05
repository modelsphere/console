/** Build-time color tokens are complete CSS color values. Reference them with var(--token). */

/** Neutral grayscale in OKLCH, with zero chroma. */
const N = {
  100: 'oklch(1 0 0)', //     #FFFFFF
  98: 'oklch(0.985 0 0)', //  #FAFAFA · neutral-50
  96: 'oklch(0.97 0 0)', //   #F5F5F5 · neutral-100
  90: 'oklch(0.922 0 0)', //  #E5E5E5 · neutral-200
  83: 'oklch(0.87 0 0)', //   #D4D4D4 · neutral-300
  63: 'oklch(0.708 0 0)', //  #A3A3A3 · neutral-400
  45: 'oklch(0.556 0 0)', //  #737373 · neutral-500
  37: 'oklch(0.371 0 0)', //  #404040 · neutral-700
  15: 'oklch(0.269 0 0)', //  #262626 · neutral-800
  9: 'oklch(0.205 0 0)', //   #171717 · neutral-900
  4: 'oklch(0.145 0 0)', //   #0A0A0A · neutral-950
}

const BRAND = {
  light: N[9], // #171717 · neutral-900 · oklch(0.205 0 0)
  dark: N[90], // #E5E5E5 · neutral-200 · oklch(0.922 0 0)
}

// Chrome tokens control the header and sidebar independently of the primary color.
const NAVY = 'oklch(0.28 0.037 260)' // #1E293B
const NAVY_HOVER = 'oklch(0.372 0.039 257.3)' // #334155

/** @type {Record<string, string>} */
const lightColors = {
  background: N[100],
  foreground: N[4],
  card: N[100],
  'card-foreground': N[4],
  popover: N[100],
  'popover-foreground': N[4],
  // Tooltip foreground and background remain independent of the primary color.
  tooltip: N[37],
  'tooltip-foreground': N[98],
  primary: BRAND.light,
  'primary-foreground': N[98],
  secondary: N[96],
  'secondary-foreground': N[9],
  'badge-foreground': 'var(--foreground)',
  muted: N[96],
  'muted-foreground': 'oklch(0.52 0 0)',
  accent: N[96],
  'accent-foreground': N[9],
  destructive: 'oklch(0.637 0.208 25.3)', // #EF4444
  'destructive-foreground': N[98],
  border: N[90],
  input: N[90],
  ring: BRAND.light,

  // Semantic status colors
  success: 'oklch(0.704 0.123 182.5)', // #14B8A6
  'success-foreground': N[98],
  warning: 'oklch(0.769 0.165 70.1)', // #F59E0B
  'warning-foreground': N[9],
  info: 'oklch(0.623 0.188 259.8)', // #3B82F6
  'info-foreground': N[98],
  // Use the text variants for labels on tinted status backgrounds.
  'success-text': 'oklch(0.48 0.085 182.5)', // #036D62
  'warning-text': 'oklch(0.5 0.107 70.1)', // #895703
  'info-text': 'oklch(0.5 0.188 259.8)', // #115BCC
  'destructive-text': 'oklch(0.53 0.208 25.3)', // #C81123

  // Code blocks and the editor share these syntax and surface colors.
  'code-bg': N[100],
  'code-fg': N[4],
  'code-line-number': N[45],
  'code-selection': 'oklch(0.9 0.04 250)',
  'code-comment': 'oklch(0.52 0.12 142)',
  'code-keyword': 'oklch(0.48 0.2 264)',
  'code-string': 'oklch(0.48 0.16 27)',
  'code-number': 'oklch(0.55 0.12 165)',
  'code-key': 'oklch(0.42 0.15 258)',

  // Chart series colors are independent of the active primary color.
  'chart-1': 'oklch(0.623 0.188 259.8)', // #3B82F6 blue-500
  'chart-2': 'oklch(0.696 0.149 162.5)', // #10B981 emerald-500
  'chart-3': 'oklch(0.769 0.165 70.1)', // #F59E0B amber-500
  'chart-4': 'oklch(0.606 0.219 292.7)', // #8B5CF6 violet-500
  'chart-5': 'oklch(0.715 0.126 215.1)', // #06B6D4 cyan-500
  // Reserve chart-6 through chart-10 for explicit Top-N charts with up to ten categories.
  'chart-6': 'oklch(0.592 0.218 0.6)', // #DB2777 pink-600
  'chart-7': 'oklch(0.591 0.257 322.9)', // #C026D3 fuchsia-600
  'chart-8': 'oklch(0.646 0.194 41.1)', // #EA580C orange-600
  'chart-9': 'oklch(0.648 0.175 131.7)', // #65A30D lime-600
  'chart-10': 'oklch(0.588 0.139 242.0)', // #0284C7 sky-600
  // Neutral color for aggregated categories in Top-N charts.
  'chart-others': N[63], // #A1A1A1

  // Chrome colors for the dark header and sidebar on light pages. Both modes share these values.
  chrome: NAVY,
  'chrome-accent': NAVY_HOVER,
  'chrome-foreground': N[98],

  // Light sidebar surface
  sidebar: N[98],
  'sidebar-foreground': N[9],
  'sidebar-primary': BRAND.light,
  'sidebar-primary-foreground': N[98],
  'sidebar-accent': N[96],
  'sidebar-accent-foreground': N[9],
  'sidebar-border': N[90],
  'sidebar-ring': BRAND.light,

  // Light surfaces progress from page to section to toolbar. Borders and text use separate tokens.
  'surface-page': 'oklch(0.967 0 0)',
  'surface-toolbar': 'oklch(0.988 0 0)',
  'surface-section': 'oklch(0.978 0 0)',
  'surface-dialog-header': 'oklch(0.991 0 0)',
  'surface-monitor': 'oklch(0.969 0 0)',
  // Outer canvas behind the shell board. Layouts without a board use the page background.
  'surface-canvas': 'oklch(0.967 0 0)',
  // Shell board behind the header and page content. Cards nested inside it still use the card token.
  'surface-shell': N[100],
  // Disabled surfaces communicate interaction state independently of the page and card elevation scale.
  'surface-disabled': 'oklch(0.961 0 0)',
}

/** @type {Record<string, string>} */
const darkColors = {
  background: N[4],
  foreground: N[98],
  // Cards are lighter than the page in dark mode.
  card: N[9],
  'card-foreground': N[98],
  popover: N[9],
  'popover-foreground': N[98],
  tooltip: N[83],
  'tooltip-foreground': N[9],
  primary: BRAND.dark,
  'primary-foreground': N[9],
  secondary: N[15],
  'secondary-foreground': N[98],
  'badge-foreground': 'var(--foreground)',
  muted: N[15],
  'muted-foreground': N[63],
  accent: N[15],
  'accent-foreground': N[98],
  destructive: 'oklch(0.711 0.166 22.2)',
  'destructive-foreground': N[9],
  border: N[15],
  input: 'oklch(0.301 0 0)',
  ring: BRAND.dark,

  success: 'oklch(0.785 0.132 182)',
  'success-foreground': N[9],
  warning: 'oklch(0.837 0.164 84.5)', // #FBBF24
  'warning-foreground': N[9],
  info: 'oklch(0.713 0.144 254.6)', // #60A5FA
  'info-foreground': N[9],
  'success-text': 'oklch(0.785 0.132 182)',
  'warning-text': 'oklch(0.837 0.164 84.5)',
  'info-text': 'oklch(0.713 0.144 254.6)',
  'destructive-text': 'oklch(0.711 0.166 22.2)',

  // Code block and editor colors for dark mode.
  'code-bg': N[9],
  'code-fg': N[90],
  'code-line-number': 'oklch(0.62 0 0)',
  'code-selection': 'oklch(0.4 0.05 250)',
  'code-comment': 'oklch(0.63 0.1 135)',
  'code-keyword': 'oklch(0.68 0.11 245)',
  'code-string': 'oklch(0.7 0.09 45)',
  'code-number': 'oklch(0.82 0.06 130)',
  'code-key': 'oklch(0.85 0.07 230)',

  'chart-1': 'oklch(0.713 0.144 254.6)', // #60A5FA blue-400
  'chart-2': 'oklch(0.773 0.154 163.2)', // #34D399 emerald-400
  'chart-3': 'oklch(0.837 0.164 84.5)', // #FBBF24 amber-400
  'chart-4': 'oklch(0.709 0.159 293.5)', // #A78BFA violet-400
  'chart-5': 'oklch(0.797 0.134 211.4)', // #22D3EE cyan-400
  'chart-6': 'oklch(0.725 0.175 349.8)', // #F472B6 pink-400
  'chart-7': 'oklch(0.748 0.207 322.2)', // #E879F9 fuchsia-400
  'chart-8': 'oklch(0.758 0.159 55.9)', // #FB923C orange-400
  'chart-9': 'oklch(0.849 0.207 128.8)', // #A3E635 lime-400
  'chart-10': 'oklch(0.754 0.139 232.7)', // #38BDF8 sky-400
  'chart-others': N[45], // #737373

  // Chrome colors shared across light and dark modes.
  chrome: NAVY,
  'chrome-accent': NAVY_HOVER,
  'chrome-foreground': N[98],

  sidebar: N[9],
  'sidebar-foreground': N[98],
  'sidebar-primary': BRAND.dark,
  'sidebar-primary-foreground': N[98],
  'sidebar-accent': N[15],
  'sidebar-accent-foreground': N[98],
  'sidebar-border': N[15],
  'sidebar-ring': BRAND.dark,

  // Mirror the light surface hierarchy in dark mode: page, section, then toolbar.
  'surface-page': 'oklch(0.17 0 0)',
  'surface-toolbar': 'oklch(0.227 0 0)',
  'surface-section': 'oklch(0.204 0 0)',
  'surface-dialog-header': 'oklch(0.227 0 0)',
  'surface-monitor': 'oklch(0.182 0 0)',
  'surface-canvas': 'oklch(0.17 0 0)',
  'surface-shell': N[9],
  'surface-disabled': 'oklch(0.30 0 0)',
}

// Softer text tones for colored themes in light mode.
const softText = {
  foreground: 'oklch(0.341 0 0)', //       #383838
  'card-foreground': 'oklch(0.341 0 0)',
  'popover-foreground': 'oklch(0.341 0 0)',
  'muted-foreground': 'oklch(0.54 0 0)', // #6F6F6F
}

// Export the neutral scale so palettes can use the same steps.
module.exports = { lightColors, darkColors, softText, N }
