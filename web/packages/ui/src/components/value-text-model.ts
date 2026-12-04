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

const HOVER_BASE =
  "rounded -mx-1 px-1 transition-colors hover:bg-foreground/[0.06]"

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
