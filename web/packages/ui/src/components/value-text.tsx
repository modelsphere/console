"use client"

import * as React from "react"
import { Check, Copy, Eye, EyeOff, ExternalLink, X } from "lucide-react"
import { useCopy } from "../hooks/use-copy"
import { cn } from "../utils"
import { useUiT } from "../i18n/index"
import { interactiveValueClassName, resolveValuePresentation, type TruncateMode } from "./value-text-model"

export type { TruncateMode }

export interface ValueTextProps {
  /** 要展示（也是被复制）的值。 */
  value: string
  /** 展示文本，默认等于 value —— 用于「显示别名、复制原值」。 */
  display?: React.ReactNode
  /** 等宽字体。ID / 命令 / 密钥建议开。 */
  mono?: boolean
  truncate?: TruncateMode
  /** 中/首截断保留的字符数上限。默认 32。 */
  truncateAt?: number
  /** 显示复制按钮。 */
  copyable?: boolean
  /** 打码显示（密钥场景），配一个眼睛按钮揭示。 */
  masked?: boolean
  /** 点击值本身（内部跳转等）。与 href 二选一。 */
  onClick?: () => void
  /** 跳转链接。与 onClick 二选一。 */
  href?: string
  /** 外链：新窗打开并显示外链图标。 */
  external?: boolean
  /** 值本身的类名（不含尾部按钮）。 */
  valueClassName?: string
  className?: string
}

export function ValueText({
  value,
  display,
  mono,
  truncate,
  truncateAt = 32,
  copyable,
  masked,
  onClick,
  href,
  external,
  valueClassName,
  className,
}: ValueTextProps) {
  const t = useUiT()
  const [revealed, setRevealed] = React.useState(false)
  const { copy, state } = useCopy()

  const presentation = resolveValuePresentation({ value, truncate, truncateAt, masked, revealed })
  const body = display ?? presentation.shown

  const valueCls = cn(
    "min-w-0 text-left",
    mono && "font-mono",
    presentation.ellipsis ? "truncate" : "whitespace-normal break-all"
  )

  const interactive = !!onClick || !!href
  const valueNode = href ? (
    <a
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}
      title={presentation.title}
      className={interactiveValueClassName(valueCls, valueClassName)}
    >
      {body}
    </a>
  ) : onClick ? (
    <button
      type="button"
      onClick={(e) => {
        // 表格行常挂整行点击，值的点击不应触发它
        e.stopPropagation()
        onClick()
      }}
      title={presentation.title}
      className={interactiveValueClassName(valueCls, valueClassName)}
    >
      {body}
    </button>
  ) : (
    <span title={presentation.title} className={cn(valueCls, valueClassName)}>
      {body}
    </span>
  )

  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1", className)}>
      {valueNode}
      {external && href && <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />}
      {masked && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            setRevealed((v) => !v)
          }}
          aria-label={revealed ? t("valueText.hide") : t("valueText.show")}
          className="inline-flex shrink-0 items-center justify-center rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden"
        >
          {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
      )}
      {copyable && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            void copy(value)
          }}
          aria-label={t("shared.copy")}
          title={state === "failed" ? t("shared.copyFailed") : undefined}
          className="inline-flex shrink-0 items-center justify-center rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden"
        >
          {state === "copied" ? (
            <Check className="h-3.5 w-3.5 text-success" />
          ) : state === "failed" ? (
            <X className="h-3.5 w-3.5 text-destructive" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
      )}
      {interactive && !href && !onClick && null}
    </span>
  )
}
