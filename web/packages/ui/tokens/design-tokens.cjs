const radius = {
  none: '0',
  sm: 'calc(var(--radius) - 4px)',
  md: 'calc(var(--radius) - 2px)',
  lg: 'var(--radius)',
  xl: 'calc(var(--radius) + 4px)',
  full: '9999px',
}

const radiusBase = '0.5rem'

const shadows = {
  sm: '0 1px 2px 0 rgb(0 0 0 / 0.05)',
  md: '0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)',
  lg: '0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)',
  xl: '0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)',
}

const SANS = [
  'var(--font-inter, Inter)',
  '-apple-system',
  'BlinkMacSystemFont',
  '"Segoe UI"',
  'Roboto',
  '"Helvetica Neue"',
  'Arial',
  'sans-serif',
  '"Apple Color Emoji"',
  '"Segoe UI Emoji"',
]

const CODE = [
  'var(--font-jetbrains-mono, "JetBrains Mono")',
  '"SF Mono"',
  'Monaco',
  '"Cascadia Code"',
  '"Fira Code"',
  'Consolas',
  '"Liberation Mono"',
  'monospace',
]

const fontFamily = {
  sans: SANS,
  mono: SANS,
  code: CODE,
}

const fontSizeBase = '16px'

const keyframes = {
  'accordion-down': {
    from: { height: '0' },
    to: { height: 'var(--radix-accordion-content-height)' },
  },
  'accordion-up': {
    from: { height: 'var(--radix-accordion-content-height)' },
    to: { height: '0' },
  },
  'ring-fill': { from: { strokeDashoffset: '251' } },
  'status-pulse': {
    '0%, 100%': { opacity: '1' },
    '50%': { opacity: '0.6' },
  },
  'count-fade-in': {
    from: { opacity: '0', transform: 'translateY(2px)' },
    to: { opacity: '1', transform: 'translateY(0)' },
  },
  'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
  'fade-out': { from: { opacity: '1' }, to: { opacity: '0' } },
  'slide-in-from-top': {
    from: { transform: 'translateY(-100%)' },
    to: { transform: 'translateY(0)' },
  },
  'slide-in-from-bottom': {
    from: { transform: 'translateY(100%)' },
    to: { transform: 'translateY(0)' },
  },
  'scale-in': {
    from: { opacity: '0', transform: 'scale(0.95)' },
    to: { opacity: '1', transform: 'scale(1)' },
  },
}

const animation = {
  'accordion-down': 'accordion-down 0.2s ease-out',
  'accordion-up': 'accordion-up 0.2s ease-out',
  'ring-fill': 'ring-fill 0.8s cubic-bezier(0.4, 0, 0.2, 1) forwards',
  'status-pulse': 'status-pulse 2s ease-in-out infinite',
  'count-fade-in': 'count-fade-in 0.3s ease-out',
  'fade-in': 'fade-in 0.2s ease-out',
  'fade-out': 'fade-out 0.2s ease-out',
  'slide-in-from-top': 'slide-in-from-top 0.2s ease-out',
  'slide-in-from-bottom': 'slide-in-from-bottom 0.2s ease-out',
  'scale-in': 'scale-in 0.2s ease-out',
}

module.exports = {
  radius,
  radiusBase,
  shadows,
  fontFamily,
  fontSizeBase,
  keyframes,
  animation,
}
