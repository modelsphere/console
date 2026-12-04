/**
 * 换主色的算法 —— 给一个品牌色，算出它在明暗两态下的完整取值。
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * 2026-09-05 从 `@theriseunion/tokens` 搬进本仓（freeland#212）。此前色值层已接管、
 * 算法还从 npm 包引，等于真源分两处；而终局是「清空 rise-design-v3、本仓的回归过去」，
 * 留一半在上游最后会变成两个来源要合并。
 *
 * 搬运时**一行没改**（含 `WHITE_CONTRAST_FLOOR = 3.5` 那个阈值的取法）——
 * 它的实现是对的：用 WCAG 相对亮度选前景色，不是拍脑袋。
 *
 * 2026-09-05 随全仓切 OKLCH（freeland#214）重写：`hexToHslChannels` → `hexToOklch`。
 * 前景色的选法（WCAG 相对亮度 + 3.5 阈值）**没动** —— 那部分与色彩空间无关，
 * 它算的是 sRGB 亮度，不是 token 格式。
 *
 * ── 为什么这里只有算法、没有主题目录 ────────────────────────────────────
 * 「我们对外给哪几个主题、叫什么名」是产品决策，随时会加会删。固化成公开 API
 * 会让加删主题变成版本事件。目录放在消费方（`console/src/lib/preferences/
 * built-in-themes.ts`），加一个主题改一行。
 */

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

/**
 * 前景色的两个候选，直接取自语义 token，避免另立常量后与 token 漂移。
 *
 * 注意它们并非「浅色用前者、暗色用后者」—— 选哪个只取决于**主色本身的明度**，
 * 与当前是不是暗色模式无关。这正是不能沿用 token 默认值的原因：
 * `darkColors['primary-foreground']` 是近黑，因为暗色 `--primary` 是亮色；
 * 一旦把暗色主色换成偏深的彩色，近黑前景就读不了了。
 */
const FG_ON_DARK_COLOR = lightColors["primary-foreground"] // 近白，压在深色主色上
const FG_ON_LIGHT_COLOR = darkColors["primary-foreground"] // 近黑，压在亮色主色上

/**
 * 白色前景的对比度低于此值时改用深色前景。
 *
 * 取阈值而非「选对比度更高的那个」：后者会把常规的品牌蓝也判成深字
 * （白 4.81 / 深 4.34，两者很接近），而蓝底黑字不是任何设计系统的做法。
 * 只有明显读不了的（亮黄、亮绿一类）才翻。
 */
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

/**
 * hex → OKLCH 字面量，如 `'oklch(0.623 0.188 259.8)'`。无法解析时返回默认主色。
 *
 * 走的是 Björn Ottosson 的 OKLab 变换：sRGB → 线性光 → LMS（立方根压缩）→ OKLab
 * → 极坐标。矩阵系数是那篇定义里的原值。
 *
 * **色度接近 0 时把色相也归零**（`oklch(0.97 0 0)`）—— 灰色的色相是没有意义的，
 * 浮点误差会算出 `0 0.0001 143.2` 这种，写进 token 里下一个人会以为它有偏色。
 */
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

/**
 * 由品牌色生成一套完整的主色取值。
 *
 * @example
 * ```ts
 * // 彩色主题：明暗同色（深浅两态下同一个品牌色都成立）
 * buildPrimaryTheme('#006BE6')
 *
 * // 单色主题：浅色用近黑、暗色用近白
 * buildPrimaryTheme('#0A0A0B', '#FAFAFA')
 *
 * // 用户取色器同一条路，自定义不是特例
 * buildPrimaryTheme(pickedHex)
 * ```
 *
 * 算出来的值不满意就别用这个函数 —— `PrimaryTheme` 是公开类型，直接给字面量即可完全手控。
 *
 * @param light 浅色模式的主色（hex）
 * @param dark  暗色模式的主色（hex）。省略则与 `light` 相同
 */
export function buildPrimaryTheme(light: string, dark: string = light): PrimaryTheme {
  return {
    light: hexToOklch(light),
    dark: hexToOklch(dark),
    fgLight: pickForeground(light),
    fgDark: pickForeground(dark),
  }
}
