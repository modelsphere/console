"use client"

// SegmentedControl —— radio 语义的按钮化外观（对齐 Element Plus el-radio-button 的地位，
// shadcn 无此组件）。底座 Base UI Radio/RadioGroup：必选、不可取消、方向键导航、name 表单集成。
//
// ── 选中态的 hover 必须显式写，不能靠「后写的赢」 ──────────────────────────────
// `data-checked:` 是 shadcn 的自定义变体，选择器用 `:where([data-checked])`，特异度只有
// 类本身的 (0,1,0)；而 `hover:` 编译成 `.x:hover`，是 (0,2,0)。于是鼠标一进选中项，
// `hover:text-foreground` 压过 `data-checked:text-primary-foreground` —— 近黑字压 primary
// 底（中性主题下两者都近黑 ⇒ 字消失；蓝/紫/绿/橙主题下变成黑字压彩底）。freeland#175
// 就是这个，报告人用 DevTools 检查时正悬停在元素上。
//
// 规矩照 shadcn：**实心选中态的 hover 只压背景、不改文字**（`ui/button.tsx` default 档
// `bg-primary text-primary-foreground hover:bg-primary/80`；Tabs 的选中态与 hover 同色）。
// 所以每个带 hover 文字色的档位都要补一条 `data-checked:hover:*`，
// 它编译成 `.x:where([data-checked]):hover`，与 `hover:` 同特异度且排在其后。
//
// 与家族其它成员的分工：
//   - RadioGroup/RadioGroupItem：圆点 + 文字（经典表单形态）
//   - RadioGroup + Field*：带描述 / Choice Card 卡片
//   - SegmentedControl（本组件）：按钮化外观，options 数组一行用（选项常来自接口）
//
// 判据（勿用错组件）：值要作为参数提交 → 本组件/RadioGroup；纯切视图不提交 → Tabs；
// 允许"全不选"的筛选 → ToggleGroup。
//
// 偏好约束（rise-global 偏好面板）：圆角全走 var 档（用户拨 0 即方角）；各 variant
// 的实心选中态使用 primary 配对；tabs 使用白底和 primary 文字。颜色跟随主题，参考图里的深色只是
// 中性色主题下的呈现，不是固定色。

import * as React from "react"
import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "../utils"
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip"

/**
 * `w-fit` 不能省，也不要在调用处用 `w-full` 覆盖它。
 *
 * 光有 `inline-flex` 挡不住拉伸，要 `w-fit` **和** `max-w-fit` 两条，各挡一种拉法：
 *
 *   `w-fit`     挡 `align-items: stretch` —— flex/grid 容器会把子项拉到满宽。
 *               显式宽度对 stretch 免疫。
 *   `max-w-fit` 挡**父级直接写死的 `width: 100%`** —— 比如 `Field` 的垂直布局带了
 *               `*:w-full`，那是给所有直接子元素上的规则，特异度和 `w-fit` 打平、
 *               靠源码顺序取胜，`w-fit` 挡不住。max-width 是另一条约束，
 *               用时宽度取 `min(100%, fit-content)`，照样收回来。
 *
 * 少任何一条，pill 档那条灰色轨道就会横贯整栏，右边拖着一大片空底，
 * 像个没填满的进度条。
 *
 * 轨道**只该包住选项本身**：它表达的是"这几个里选一个"，不是"这一栏归我"。
 */
const rootVariants = cva("inline-flex w-fit max-w-fit", {
  variants: {
    variant: {
      pill: "relative isolate min-h-8 flex-wrap items-center gap-1 rounded-xl bg-muted p-1",
      solid: "items-stretch rounded-md border border-input bg-background overflow-hidden dark:bg-input/30",
      outline: "items-stretch rounded-md border border-input bg-background overflow-hidden dark:bg-input/30",
      chips: "flex-wrap items-center gap-2",
      tabs: "relative isolate min-h-10.5 flex-wrap items-center gap-1 rounded-xl bg-muted p-1",
    },
  },
  defaultVariants: { variant: "pill" },
})

const itemVariants = cva(
  [
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap text-sm transition-colors",
    "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:z-10",
    "disabled:cursor-not-allowed disabled:opacity-50",
    "cursor-pointer",
  ],
  {
    variants: {
      variant: {
        pill: [
          "relative z-10 h-6 rounded-lg border-0 px-[13px] text-muted-foreground transition-colors duration-200 motion-reduce:transition-none",
          "hover:bg-transparent hover:text-primary",
          "data-checked:bg-background data-checked:text-primary data-checked:font-medium data-checked:hover:text-primary",
          "group-data-[moving=true]/sliding-tabs:data-checked:bg-transparent",
        ],
        solid: [
          // 首尾格补与容器一致的圆角：容器 overflow-hidden 只能裁背景，
          // 裁不了选中描边/填充的直角——不补圆角，选中首尾项时四角包不住。
          "h-9 px-4 text-foreground/80 border-l border-input first:border-l-0 first:rounded-l-md last:rounded-r-md",
          "hover:text-primary",
          "data-checked:bg-primary data-checked:text-primary-foreground data-checked:hover:text-primary-foreground",
        ],
        outline: [
          "h-9 px-4 text-foreground/80 border-l border-input first:border-l-0 first:rounded-l-md last:rounded-r-md",
          "hover:text-primary",
          "data-checked:text-primary data-checked:ring-1 data-checked:ring-inset data-checked:ring-primary data-checked:z-1",
        ],
        chips: [
          "h-9 px-3 rounded-md border border-input bg-background text-foreground/80",
          "hover:border-primary/50 hover:text-foreground",
          "data-checked:border-primary data-checked:bg-primary/5 data-checked:text-primary",
          // 同 pill：选中项 hover 不能被 hover:text-foreground 抢成黑字
          "data-checked:hover:text-primary data-checked:hover:border-primary",
        ],
        tabs: [
          "relative z-10 h-8 rounded-lg border-0 px-5 text-muted-foreground transition-colors duration-200 motion-reduce:transition-none",
          "hover:bg-transparent hover:text-primary",
          "data-checked:bg-background data-checked:text-primary data-checked:font-medium data-checked:hover:text-primary",
          "group-data-[moving=true]/sliding-tabs:data-checked:bg-transparent",
        ],
      },
    },
    defaultVariants: { variant: "pill" },
  }
)

/** 分段控件的单个选项。 */
export interface SegmentedOption {
  /** 选中时提交的值。必填且需在一组内唯一。 */
  value: string
  /** 选项显示内容，可传节点（如带徽标的文字）。 */
  label: React.ReactNode
  /** 显示在 label 左侧的图标节点。 */
  icon?: React.ReactNode
  /** tabs 形态名称后的附加内容（如统计数量）。 */
  badge?: React.ReactNode
  /** 为异步计数保留固定宽度；未知数量留空，长数字截断并保留完整值。 */
  reserveBadgeSpace?: boolean
  /** 禁用该选项：不可点击、方向键跳过。 */
  disabled?: boolean
  /** 图标悬停或选项键盘聚焦时显示；业务内容由调用方提供。 */
  hint?: { content: React.ReactNode; icon: React.ReactNode; contentClassName?: string }
}

/**
 * 分段控件的 props。
 *
 * 继承 Radix RadioGroup.Root 的全部 props（`value` / `defaultValue` /
 * `onValueChange` / `name` / `required` / `disabled` …），仅去掉两个：
 * 布局恒为横排（rootVariants 的 flex 决定，Base UI RadioGroup 不管布局），`children` 由 `options` 生成。
 *
 * `variant` 来自 CVA：`pill`（默认，32px 灰底轨道与白色滑动选中块）/ `solid`（描边+实心选中）/
 * `outline`（描边）/ `chips`（可换行标签）/ `tabs`（较宽松的灰底滑动选中块）。选中态跟随主题。
 */
export interface SegmentedControlProps
  extends Omit<RadioGroupPrimitive.Props, "children">,
    VariantProps<typeof rootVariants> {
  /** 选项数组。渲染顺序即数组顺序；常直接来自接口返回。 */
  options: SegmentedOption[]
  /** 用户点击选项时通知，包含当前已选项；不改变 onValueChange 的值变更语义。 */
  onValueClick?: (value: string) => void
  /** pill / tabs 滑动形态的左侧标签，与选项共用外框。 */
  leadingLabel?: React.ReactNode
  /** 关闭组件内置滑块，供 PageTabs 等自行绘制滑块的容器使用。 */
  slidingIndicator?: boolean
}


/** Keep one radio focus target; only the hint icon participates in pointer hover. */
function SegmentedRadio({ hint, children, trailing, ...props }: React.ComponentProps<typeof RadioPrimitive.Root> & { hint?: SegmentedOption['hint']; trailing?: React.ReactNode }) {
  const [open, setOpen] = React.useState(false)
  const triggerId = React.useId()
  const hasHint = !!hint
  React.useEffect(() => { if (!hasHint) setOpen(false) }, [hasHint])
  return <Tooltip open={!!hint && open} triggerId={triggerId} onOpenChange={(next, details) => {
    if (!hint || details.reason === 'trigger-hover') { details.cancel(); return }
    setOpen(next)
  }}>
    <TooltipTrigger id={triggerId} render={<RadioPrimitive.Root {...props} />}>
      {children}
      {hint && <span className="inline-flex shrink-0" data-slot="segmented-hint-icon"
        onPointerEnter={() => setOpen(true)} onPointerLeave={() => setOpen(false)}
        onPointerDown={event => { event.preventDefault(); event.stopPropagation() }}
        onClick={event => { event.preventDefault(); event.stopPropagation() }}>{hint.icon}</span>}
      {trailing}
    </TooltipTrigger>
    {hint && <TooltipContent side="bottom"><div className={hint.contentClassName || 'space-y-2 text-left'}>{hint.content}</div></TooltipContent>}
  </Tooltip>
}

interface TabIndicator { left: number; top: number; width: number; height: number; value: string }

/** Shared indicator follows the actual tab bounds, including aliases, wrapping and density changes. */
function SlidingTabs({ className, options, leadingLabel, variant = 'pill', slidingIndicator = true, onValueClick, ...props }: SegmentedControlProps) {
  const root = React.useRef<HTMLDivElement>(null)
  const [indicator, setIndicator] = React.useState<TabIndicator | null>(null)
  React.useImperativeHandle(props.ref, () => root.current!, [])
  const activeValue = props.value ?? indicator?.value ?? props.defaultValue
  React.useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    const update = () => {
      const active = element.querySelector<HTMLElement>('[role="radio"][data-checked]')
      if (!active) { setIndicator(null); return }
      const next = { left: active.offsetLeft, top: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight, value: active.dataset.choiceValue || '' }
      setIndicator(previous => previous && Object.keys(next).every(key => previous[key as keyof TabIndicator] === next[key as keyof TabIndicator]) ? previous : next)
    }
    update()
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    resize?.observe(element)
    element.querySelectorAll<HTMLElement>('[role="radio"]').forEach(tab => resize?.observe(tab))
    const mutation = typeof MutationObserver !== 'undefined' ? new MutationObserver(update) : null
    mutation?.observe(element, { subtree: true, attributes: true, attributeFilter: ['data-checked'] })
    return () => { resize?.disconnect(); mutation?.disconnect() }
  }, [props.value, options])

  return (
    <RadioGroupPrimitive {...props} ref={root}
      data-slot="segmented-control" data-variant={variant}
      data-moving={slidingIndicator && indicator ? 'true' : undefined}
      className={cn(rootVariants({ variant }), 'group/sliding-tabs', className)}>
      {leadingLabel != null && <span aria-hidden="true"
        className="-my-1 -ml-1 mr-2 flex shrink-0 self-stretch items-center rounded-l-xl border-r border-border bg-muted px-3 text-sm font-medium text-muted-foreground">{leadingLabel}</span>}
      {slidingIndicator && indicator && <span aria-hidden="true"
        className="pointer-events-none absolute z-0 rounded-lg border border-border/50 bg-background shadow-sm transition-[left,top,width,height] duration-300 ease-out motion-reduce:transition-none"
        style={{ left: indicator.left, top: indicator.top, width: indicator.width, height: indicator.height }} />}
      {options.map(option => (
        <SegmentedRadio key={option.value} hint={option.hint} value={option.value} disabled={option.disabled} data-choice-value={option.value}
          onClick={() => { if (!props.disabled && !option.disabled) onValueClick?.(option.value) }}
          title={!option.hint && option.reserveBadgeSpace && (typeof option.badge === 'string' || typeof option.badge === 'number') ? String(option.badge) : undefined}
          style={{ zIndex: 1 }} className={cn(itemVariants({ variant }), (option.reserveBadgeSpace || option.badge != null) && 'gap-2')}
          trailing={(option.reserveBadgeSpace || option.badge != null) && <span
            aria-hidden={option.badge == null ? true : undefined}
            className={cn('pointer-events-none flex h-5 shrink-0 items-center justify-center text-xs font-medium tabular-nums', option.reserveBadgeSpace && 'w-8')}
            style={{ color: 'var(--muted-foreground)' }}>
            <span title={option.hint && option.reserveBadgeSpace && (typeof option.badge === 'string' || typeof option.badge === 'number') ? String(option.badge) : undefined}
              className={cn(option.reserveBadgeSpace && 'truncate', option.hint && 'pointer-events-auto')}>{option.badge}</span>
          </span>}>
          <span className="relative flex items-center gap-2" style={{ zIndex: 1, color: slidingIndicator && activeValue === option.value ? 'var(--primary)' : undefined }}>
            {option.icon}
            {typeof option.label === 'string' || typeof option.label === 'number' ? <span className="inline-grid">
              <span aria-hidden="true" className="invisible col-start-1 row-start-1 font-medium">{option.label}</span>
              <span className="col-start-1 row-start-1">{option.label}</span>
            </span> : option.label}
          </span>

        </SegmentedRadio>
      ))}
    </RadioGroupPrimitive>
  )
}

function SegmentedControl({ className, variant, options, leadingLabel, slidingIndicator, onValueClick, ...props }: SegmentedControlProps) {
  const resolvedVariant = variant ?? 'pill'
  if (resolvedVariant === 'pill' || resolvedVariant === 'tabs') {
    return <SlidingTabs variant={resolvedVariant} className={className} options={options} leadingLabel={leadingLabel} slidingIndicator={slidingIndicator} onValueClick={onValueClick} {...props} />
  }
  return (
    <RadioGroupPrimitive
      className={cn(rootVariants({ variant: resolvedVariant }), className)}
      {...props}
      data-slot="segmented-control" data-variant={resolvedVariant}
    >
      {options.map((opt) => (
        <SegmentedRadio
          hint={opt.hint}
          key={opt.value}
          value={opt.value}
          disabled={opt.disabled}
          onClick={() => { if (!props.disabled && !opt.disabled) onValueClick?.(opt.value) }}
          className={cn(itemVariants({ variant }))}
        >
          {opt.icon}
          {opt.label}
        </SegmentedRadio>
      ))}
    </RadioGroupPrimitive>
  )
}

export { SegmentedControl }
