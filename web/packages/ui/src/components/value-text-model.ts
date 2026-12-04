import { cn } from "../utils"

export type TruncateMode = boolean | "end" | "middle" | "start"

export interface ValuePresentationInput {
  value: string
  truncate?: TruncateMode
  truncateAt: number
  masked?: boolean
  revealed: boolean
}

export interface ValuePresentation {
  /** 替代 value 显示的文本（打码点或裁剪后的字符串）。 */
  shown: string
  /** 超出容器宽度时尾部加省略号；为 false 时折行显示全文。 */
  ellipsis: boolean
  /** 悬停看到的完整值；打码未揭示时绝不能给。 */
  title?: string
}

/**
 * 可点文本的**悬停反馈** —— **规范：不用下划线，用一层很淡的底色**。
 *
 * 为什么悬停不用下划线：
 *   1. 表格里高频出现（每行的 ID、名称都可点），一排下划线会把版面切得很碎
 *   2. 长 ID 本身就带截断省略号，下划线跟省略号叠在一起像排版事故
 *   3. 产品口径：跳页面 / 进详情的文本一律不带下划线，静态、悬停都不带（PATTERNS §7，LF 2026-09-17）
 *
 * 底色比色相变化更稳：文字颜色一变，可读性和对比度都要重算；底色只是加一层
 * 6% 的中性遮罩，任何前景色上都成立，暗色下也不用另调。
 *
 * `-mx-1 px-1` 让底色向左右各外扩 4px —— 紧贴文字边缘的色块看着像没对齐。
 */
const HOVER_BASE =
  "rounded -mx-1 px-1 transition-colors hover:bg-foreground/[0.06]"

/**
 * 可点值的类名，`href`（`<a>`）与 `onClick`（`<button>`）两档共用（PATTERNS §7：
 * 视觉一致，主色文字 + 悬停淡色底，**不画下划线**，LF 2026-09-17 定）。
 *
 * 主色排在 `valueClassName` **之前**：tailwind-merge 让后者覆盖前者，调用方显式给的
 * 文字色（静态与 `hover:`）照样生效 —— `ResourceNameCell` 的 ID 行保持 muted 灰与悬停加深。
 * 悬停层排在之后、只加底色不写文字色：悬停改色会把调用方的颜色顶掉（LF 2026-09-17 反馈：
 * 名称的蓝色一悬停就变回墨色）。
 *
 * ⚠️ **这里放弃了一条 a11y 论证，记下来免得以后被「修回去」**（原文出自 project#291）：
 * 靠颜色区分链接的下限是 3:1（WCAG 1.4.1 / G183），而 `--primary` 跟了 shadcn 的
 * neutral（浅色 #171717 / 暗色 #E5E5E5），压在正文旁边**对比度只有 1.10:1 / 1.21:1**；
 * 主色又由用户自选（5 个内置主题 + 取色器），「蓝色」那档 3.83:1 过得去、「默认」那档
 * 过不去 —— 也就是说去掉下划线之后，**可点与否在部分主题下只能靠悬停才分得出来**。
 * 这是明知代价后的产品选择，不是漏看。悬停反馈（淡底色）对两档都在。
 */
export function interactiveValueClassName(base: string, valueClassName?: string): string {
  return cn(base, "text-primary", valueClassName, HOVER_BASE)
}

/** 中/首截断：CSS 做不到，只能裁字符串。 */
export function truncateText(text: string, mode: TruncateMode, at: number): string {
  if (mode !== "middle" && mode !== "start") return text
  if (text.length <= at) return text
  if (mode === "start") return "…" + text.slice(text.length - at)
  const head = Math.ceil((at - 1) / 2)
  return text.slice(0, head) + "…" + text.slice(text.length - (at - 1 - head))
}

/**
 * 值的呈现规则。
 *
 * 不变式：除显式 `truncate={false}`（折行显示全文）外，一律带 CSS 尾部省略号兜底 ——
 * 外层常是 `truncate`（nowrap + overflow:hidden，如规格条 dd），值节点继承 nowrap 折不了行，
 * 自己不带省略号就被无提示切掉；中/首截断裁完仍可能超宽，同理。
 * 只要可能被截断就挂 `title` 全文；打码未揭示时不挂，否则悬停即泄露明文。
 */
export function resolveValuePresentation({
  value,
  truncate,
  truncateAt,
  masked,
  revealed,
}: ValuePresentationInput): ValuePresentation {
  if (masked && !revealed) {
    return { shown: "•".repeat(Math.min(value.length, 24)), ellipsis: true }
  }
  const ellipsis = truncate !== false
  return {
    shown: truncateText(value, truncate ?? "end", truncateAt),
    ellipsis,
    title: ellipsis && value ? value : undefined,
  }
}
