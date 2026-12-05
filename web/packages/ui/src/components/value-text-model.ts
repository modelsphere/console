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
  shown: string
  ellipsis: boolean
  /** Full hover text is omitted while the value is masked. */
  title?: string
}

const HOVER_BASE =
  "rounded -mx-1 px-1 transition-colors hover:bg-foreground/[0.06]"

/** Links and buttons share a hover tint. With a neutral accent, an unhovered link can be hard to distinguish from plain text. */
export function interactiveValueClassName(base: string, valueClassName?: string): string {
  return cn(base, "text-primary", valueClassName, HOVER_BASE)
}

export function truncateText(text: string, mode: TruncateMode, at: number): string {
  if (mode !== "middle" && mode !== "start") return text
  if (text.length <= at) return text
  if (mode === "start") return "…" + text.slice(text.length - at)
  const head = Math.ceil((at - 1) / 2)
  return text.slice(0, head) + "…" + text.slice(text.length - (at - 1 - head))
}

/** Even character-truncated values need a CSS ellipsis when the container is narrower than the result. */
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
