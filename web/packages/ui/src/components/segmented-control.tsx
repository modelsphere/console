"use client"

// A single-choice radio group with arrow-key navigation and form submission through name.

import * as React from "react"
import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "../utils"
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip"

/** Both width and maximum width fit the options, including inside form fields that stretch their controls. */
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
          // Checked text keeps its contrast when hovered.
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

export interface SegmentedOption {
  /** Each option needs a unique submitted value. */
  value: string
  label: React.ReactNode
  icon?: React.ReactNode
  badge?: React.ReactNode
  /** Reserve room for an asynchronously loaded badge so a changing count does not resize its option. */
  reserveBadgeSpace?: boolean
  disabled?: boolean
  /** Hints open on icon hover or radio focus and share the radio’s keyboard focus target. */
  hint?: { content: React.ReactNode; icon: React.ReactNode; contentClassName?: string }
}

export interface SegmentedControlProps
  extends Omit<RadioGroupPrimitive.Props, "children">,
    VariantProps<typeof rootVariants> {
  options: SegmentedOption[]
  /** Fires on a click even when the option is already selected. onValueChange reports changes only. */
  onValueClick?: (value: string) => void
  /** Optional label inside the sliding track, before the choices. */
  leadingLabel?: React.ReactNode
  /** Disable the built-in indicator when the parent draws its own. */
  slidingIndicator?: boolean
}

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

/** Measure the checked option after wrapping, resizing or a selection change. */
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
