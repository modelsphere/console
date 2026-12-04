// 色值层是 CommonJS（与 tailwind.config.js 共用同一份文件）。
import { darkColors, lightColors } from "../../tokens/colors.cjs"

/** 一个主色在明暗两态下的完整取值。均为 **OKLCH 字面量**，与其余 token 同格式。 */
export interface PrimaryTheme {
  /** 浅色模式的 `--primary` */
  light: string
  /** 暗色模式的 `--primary` */
  dark: string
  /** 浅色模式的 `--primary-foreground` */
  fgLight: string
  /** 暗色模式的 `--primary-foreground` */
  fgDark: string
}

const FG_ON_DARK_COLOR = lightColors["primary-foreground"] // 近白，压在深色主色上
const FG_ON_LIGHT_COLOR = darkColors["primary-foreground"] // 近黑，压在亮色主色上

const WHITE_CONTRAST_FLOOR = 3.5

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1]
  const n = parseInt(h, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** sRGB 通道 → 线性光。gamma 解码，OKLab 与 WCAG 亮度都要先做这一步。 */
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))

const round = (x: number, n: number) => {
  const v = Number(x.toFixed(n))
  // `-0` 会原样打进 CSS（`oklch(0.5 0 -0)`），虽然合法但读起来像出了错。
  return Object.is(v, -0) ? 0 : v
}

export function hexToOklch(hex: string): string {
  const rgb = parseHex(hex)
  if (!rgb) return lightColors.primary
  const [r, g, b] = rgb.map((v) => toLinear(v / 255))
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  const C = Math.sqrt(A * A + B * B)
  if (C < 0.0005) return `oklch(${round(L, 3)} 0 0)`
  let H = (Math.atan2(B, A) * 180) / Math.PI
  if (H < 0) H += 360
  return `oklch(${round(L, 3)} ${round(C, 3)} ${round(H, 1)})`
}

/** sRGB 相对亮度（WCAG 定义），用于选前景色。**与 token 格式无关**，算的是 sRGB。 */
function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex)
  if (!rgb) return 0
  const [r, g, b] = rgb.map((v) => toLinear(v / 255))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** 该主色上应该用近白还是近黑前景。 */
function pickForeground(hex: string): string {
  const contrastWithWhite = 1.05 / (relativeLuminance(hex) + 0.05)
  return contrastWithWhite < WHITE_CONTRAST_FLOOR ? FG_ON_LIGHT_COLOR : FG_ON_DARK_COLOR
}

export function buildPrimaryTheme(light: string, dark: string = light): PrimaryTheme {
  return {
    light: hexToOklch(light),
    dark: hexToOklch(dark),
    fgLight: pickForeground(light),
    fgDark: pickForeground(dark),
  }
}
