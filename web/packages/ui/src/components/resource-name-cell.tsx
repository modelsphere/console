"use client"

// Name and optional ID for a resource row. The caller supplies badges and navigation callbacks.

import * as React from "react"
import { ExternalLink } from "lucide-react"
import { cn } from "../utils"
import { ValueText } from "./value-text"

export interface ResourceNameCellProps {
  name: React.ReactNode
  /** Truncate the name by default. Set false to wrap it. */
  truncateName?: boolean
  id?: string
  icon?: React.ReactNode
  badge?: React.ReactNode
  onIdClick?: () => void
  onNameClick?: () => void
  /** Optional navigation cue for a clickable name when its color alone is hard to distinguish. */
  linkIcon?: boolean
  /** Allow copying the full ID. Defaults to true. */
  copyable?: boolean
  className?: string
}

export function ResourceNameCell({
  name,
  truncateName = true,
  id,
  icon,
  badge,
  onIdClick,
  onNameClick,
  copyable = true,
  linkIcon = false,
  className,
}: ResourceNameCellProps) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2.5", className)}>
      {icon && <span className="shrink-0">{icon}</span>}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {onNameClick ? (
            <>
              <ValueText
                value={typeof name === "string" ? name : ""}
                display={name}
                truncate={truncateName}
                onClick={onNameClick}
                valueClassName="text-sm font-normal text-primary"
              />
              {linkIcon && <ExternalLink aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
            </>
          ) : (
            <ValueText
              value={typeof name === "string" ? name : ""}
              display={name}
              truncate={truncateName}
              valueClassName="text-sm font-normal text-foreground/90"
            />
          )}
          {badge && <span className="shrink-0">{badge}</span>}
        </div>
        {id && (
          <div className="mt-1 text-xs font-normal text-muted-foreground/70">
            <ValueText
              value={id}
              truncate
              copyable={copyable}
              onClick={onIdClick}
              /* Keep the ID visually secondary even when it opens a detail view. */
              valueClassName="text-xs font-normal text-muted-foreground/70 hover:text-muted-foreground"
            />
          </div>
        )}
      </div>
    </div>
  )
}
