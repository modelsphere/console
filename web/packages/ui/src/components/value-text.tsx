"use client"

import * as React from "react"
import { Check, Copy, Eye, EyeOff, ExternalLink, X } from "lucide-react"
import { useCopy } from "../hooks/use-copy"
import { cn } from "../utils"
import { useUiT } from "../i18n/index"
import { interactiveValueClassName, resolveValuePresentation, type TruncateMode } from "./value-text-model"

// Displays a value with optional truncation, masking, copying and navigation.

export type { TruncateMode }

export interface ValueTextProps {
  value: string
  /** A custom display replaces the rendered value, including its masked presentation. Copy always uses the original value. */
  display?: React.ReactNode
  mono?: boolean
  /** End truncation follows the container width. Middle and start shorten by character count. Set false to wrap the full value. */
  truncate?: TruncateMode
  /** Character limit for middle and start truncation. Defaults to 32. */
  truncateAt?: number
  copyable?: boolean
  masked?: boolean
  /** Use onClick for a button or href for a link. The button stops the containing row click. */
  onClick?: () => void
  href?: string
  /** Open href in a new tab and show an external-link icon. */
  external?: boolean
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
    // Bound the inline flex container so the value can shrink while the action buttons stay visible.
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
