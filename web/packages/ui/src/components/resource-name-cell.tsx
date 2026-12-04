"use client"

import * as React from "react"
import { ExternalLink } from "lucide-react"
import { cn } from "../utils"
import { ValueText } from "./value-text"

export interface ResourceNameCellProps {
  name: React.ReactNode
  /** 名称行是否省略，默认 true；false 时完整换行。 */
  truncateName?: boolean
  /** 第二行的 ID/标识；省略则只显示名称行 */
  id?: string
  /** 左侧图标（尺寸由调用方控制，常用 h-5 w-5 ~ h-8 w-8） */
  icon?: React.ReactNode
  badge?: React.ReactNode
  onIdClick?: () => void
  /** 名称行点击（备用通道；用于名称本身就是主键的场景） */
  onNameClick?: () => void
  linkIcon?: boolean
  /** ID 行是否带复制按钮。默认 true */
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
              {/* `aria-hidden`：装饰，可点语义由里面那个 `<button>` 自己带。理由见 `linkIcon` */}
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
              valueClassName="text-xs font-normal text-muted-foreground/70 hover:text-muted-foreground"
            />
          </div>
        )}
      </div>
    </div>
  )
}
