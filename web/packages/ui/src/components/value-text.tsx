"use client"

import * as React from "react"
import { Check, Copy, Eye, EyeOff, ExternalLink, X } from "lucide-react"
import { useCopy } from "../hooks/use-copy"
import { cn } from "../utils"
import { useUiT } from "../i18n/index"
import { interactiveValueClassName, resolveValuePresentation, type TruncateMode } from "./value-text-model"

/**
 * ValueText —— **一个值 + 它的呈现与可操作性**。
 *
 * ID / URL / 密钥 / 命令 / 普通文本这些场景不是五个组件，是同一原子的五种配置。
 * 两个轴：
 *   呈现  完整 / 尾截断 / 中截断 / 首截断 / 打码，是否等宽
 *   操作  复制 / 揭示 / 跳转（内链 onClick 或外链 href）
 *
 * ```tsx
 * <ValueText value={id}     mono truncate           copyable onClick={toDetail} />
 * <ValueText value={url}    truncate="middle"       copyable href={url} external />
 * <ValueText value={apiKey} mono masked             copyable />
 * <ValueText value={cmd}    mono                    copyable />
 * ```
 *
 * **截断为什么必须可选**：UUID 砍尾无所谓；URL 砍尾就废了（域名与路径尾都得留）；
 * 文件路径反而要砍头。用 CSS `text-overflow` 只能砍尾，所以中/首截断走字符串裁剪 —— 代价是
 * 需要一个字符数上限，按容器宽度自适应做不到，交由调用方用 `truncateAt` 指定。
 * 呈现规则（默认尾部省略号兜底、`title` 全文、打码不泄露）见 `value-text-model.ts`。
 *
 * `masked` 先并进本组件而不是单开 SecretText：它只是又一种「呈现」。等真出现
 * 「揭示需二次确认 / 需审计日志」这类语义、且有了第二消费方，再按 EXTRACTION_GUIDE 拆。
 */

export type { TruncateMode }

export interface ValueTextProps {
  /** 要展示（也是被复制）的值。 */
  value: string
  /** 展示文本，默认等于 value —— 用于「显示别名、复制原值」。 */
  display?: React.ReactNode
  /** 等宽字体。ID / 命令 / 密钥建议开。 */
  mono?: boolean
  /**
   * 截断方式。不传、`true`、`"end"` 都是尾部省略号（纯 CSS，随容器自适应）；
   * `"middle"` / `"start"` 走字符裁剪（需配 `truncateAt`），放不下时仍以尾部省略号兜底；
   * `false` 不截断、折行显示全文（命令这类必须看全的值）。
   */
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
  // 两档的真实区别是**渲染成什么**：`href` 出 `<a href>` —— 真链接，有 URL、能新标签页
  // 打开、走整页导航；`onClick` 出 `<button>`，跳哪儿由消费方的路由决定（表格里的
  // ID / 名称都是这档，PATTERNS §4.2 规定它们「一律是路由跳转」）。视觉一致，规则与
  // a11y 取舍见 `interactiveValueClassName`。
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
    // max-w-full 是截断能生效的**前提**：inline-flex 默认按 max-content 定宽，
    // 没有确定宽度可收缩，里面那个 `truncate` 就永远不触发 —— 整块直接溢出父容器，
    // 表格里表现为「ID 被后一列盖住，连复制按钮都挤没了」。
    // min-w-0 管的是「能不能缩到内容以下」，max-w-full 管的是「上限是多少」，两者缺一不可。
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
