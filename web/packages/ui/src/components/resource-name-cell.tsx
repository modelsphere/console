"use client"

// ResourceNameCell —— 表格首列的「名称 / ID」双行单元格（可选图标 + 名称行 +
// 名称右侧标记 + 截断的 ID 行 + 一键复制）。
//
// **纯排版组件**：两行都交给 `ValueText`，截断与复制的行为不在这里实现。
//
// 中性纪律：name/id/icon/badge 都是数据形状，点击跳转由回调交还消费方（路由是业务
// 概念）；「显示别名(原名)」之类的拼装规则也归消费方。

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
  /**
   * 名称右侧的标记 —— 常放版本数、能力标签一类的补充信息（如「+1 微调」）。
   * 传 ReactNode 而非字符串：调用方可以给 `<Badge>`、也可以给纯文字，
   * 样式与语义色归调用方（本组件不猜「这个标记是什么级别」）。
   */
  badge?: React.ReactNode
  /**
   * ID 行点击（详情跳转的**默认通道** —— 惯例是点 ID 进详情）。
   * 提供后 ID 渲染为可点样式。
   */
  onIdClick?: () => void
  /** 名称行点击（备用通道；用于名称本身就是主键的场景） */
  onNameClick?: () => void
  /**
   * 名字后面画一个「会跳走」的外链图标。**默认不画。**
   *
   * 开给**详情页**里的跳转值（PATTERNS「跳转值的画法」）：那儿一页只有几个，
   * 图标接替了下划线的活 —— 跳转文本不再画下划线，而只靠主色区分可点是不够的
   * （主色由用户自选，「默认」那档对比度 1.10:1，低于 WCAG 1.4.1 要求的 3:1）。
   *
   * **表格的名称列不要开**：本组件 124 个调用点里 107 个是表格列，每行一个图标
   * 会把版面切碎 —— 与当初不给表格名称加下划线是同一条理由。表格里的可点名称
   * 靠位置约定（首列名称一律可点，§4.2）+ 悬停淡底色。
   */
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
              /*
                ID 可点击但使用 muted 的 70% 灰度（惯例：ID 视觉上不做成链接色，PATTERNS §5.4），
                靠**悬停加深**给可点暗示。这里显式给的文字色压过 ValueText 可点档的默认主色，
                悬停加深也写在这儿：ValueText 的悬停只给淡底色、不动文字色
                （见 value-text-model.ts 的 `interactiveValueClassName`）。
              */
              valueClassName="text-xs font-normal text-muted-foreground/70 hover:text-muted-foreground"
            />
          </div>
        )}
      </div>
    </div>
  )
}
