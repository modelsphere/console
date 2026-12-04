"use client"

import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"

import { cn } from "../../utils"
import { Button } from "./button"
import { ConfirmDialog } from "../confirm-dialog"
import { XIcon } from "lucide-react"
import { useUiT } from "../../i18n/index"

interface SheetCloseGate {
  requestClose: () => void
  dirty: boolean
}

const SheetGateContext = React.createContext<SheetCloseGate | null>(null)

export function useSheetClose(): SheetCloseGate {
  const ctx = React.useContext(SheetGateContext)
  if (!ctx) {
    if (process.env.NODE_ENV !== "production") {
      console.warn(
        "[Sheet] useSheetClose / SheetCancelButton 用在了 <Sheet> 外面，拿不到关闭闸门 —— " +
          "这个按钮点了不会有任何反应。把它挪进 <Sheet> 里面（通常是 SheetFooter）。",
      )
    }
    return { requestClose: () => undefined, dirty: false }
  }
  return ctx
}

type SheetGuardProps =
  | {
      dirty: boolean
      dismissible?: never
      onDiscard?: () => void
    }
  | {
      dismissible: true
      dirty?: never
      onDiscard?: never
    }

function Sheet({
  onOpenChange,
  dismissible,
  disablePointerDismissal,
  dirty,
  onDiscard,
  ...props
}: SheetPrimitive.Root.Props & SheetGuardProps) {
  const t = useUiT()
  const canDismiss = !!dismissible || disablePointerDismissal === false
  const guarded = dirty !== undefined
  React.useEffect(() => {
    if (process.env.NODE_ENV === "production") return
    if (guarded || dismissible) return
    console.warn("[Sheet] 抽屉没表态是哪一类：表单类传 dirty、其它类传 dismissible（PATTERNS 4.8）。现在按旧行为走（Esc / 遮罩被拦）。")
  }, [guarded, dismissible])
  const [confirming, setConfirming] = React.useState(false)
  const onOpenChangeRef = React.useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  const pendingDetails = React.useRef<unknown>(null)

  const close = React.useCallback(() => {
    setConfirming(false)
    const details = pendingDetails.current
    pendingDetails.current = null
    ;(onOpenChangeRef.current as ((open: boolean, details?: unknown) => void) | undefined)?.(
      false,
      details ?? undefined,
    )
  }, [])

  const requestClose = React.useCallback(() => {
    pendingDetails.current = null
    if (dirty) { setConfirming(true); return }
    close()
  }, [dirty, close])

  const gate = React.useMemo<SheetCloseGate>(
    () => ({ requestClose, dirty: !!dirty }),
    [requestClose, dirty],
  )
  return (
    <SheetGateContext.Provider value={gate}>
    <SheetPrimitive.Root
      data-slot="sheet"
      {...props}
      disablePointerDismissal={guarded ? false : !canDismiss}
      onOpenChange={(open, details) => {
        if (guarded && !open) {
          if (confirming) { details.cancel(); return }
          if (details.reason === "focus-out") { details.cancel(); return }
          if (dirty) { details.cancel(); pendingDetails.current = details; setConfirming(true); return }
          onOpenChange?.(open, details)
          return
        }
        onOpenChange?.(open, details)
      }}
    />
    {confirming && (
      <ConfirmDialog
        open
        onOpenChange={(next: boolean) => { if (!next) setConfirming(false) }}
        title={t("sheet.discard.title")}
        description={t("sheet.discard.description")}
        cancelLabel={t("sheet.discard.keepEditing")}
        confirmLabel={t("sheet.discard.confirm")}
        tone="destructive"
        onCancel={() => setConfirming(false)}
        onConfirm={() => { onDiscard?.(); close() }}
      />
    )}
    </SheetGateContext.Provider>
  )
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetCancelButton({
  children,
  variant = "outline",
  ...props
}: React.ComponentProps<typeof Button>) {
  const t = useUiT()
  const { requestClose } = useSheetClose()
  return (
    <Button data-slot="sheet-cancel" variant={variant} onClick={requestClose} {...props}>
      {children === undefined ? t("shared.cancel") : children}
    </Button>
  )
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/10 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs",
        className
      )}
      {...props}
    />
  )
}

const SHEET_SIZE = {
  sm: "w-[480px] max-w-full",
  md: "w-[600px] max-w-full",
  lg: "w-1/2 min-w-[min(720px,100vw)] max-w-[min(1000px,100vw)]",
  "2xl": "w-3/4 min-w-[min(900px,100vw)] max-w-full",
  full: "w-[calc(100vw-var(--sidebar-width,16rem))] max-w-full",
  auto: "w-3/4 sm:max-w-sm",
} as const

export type SheetSize = keyof typeof SHEET_SIZE

const WIDTH_UTIL = /(^|\s)([a-z-]+:)*(min-|max-)?w-/

function SheetContent({
  className,
  children,
  side = "right",
  size = "md",
  showCloseButton = true,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left"
  /** For side sheets, full spans the viewport minus the sidebar width. */
  size?: SheetSize
  showCloseButton?: boolean
}) {
  const horizontal = side === "left" || side === "right"

  if (
    process.env.NODE_ENV !== "production" &&
    horizontal &&
    size !== "auto" &&
    typeof className === "string" &&
    WIDTH_UTIL.test(className)
  ) {
    console.warn(
      `[Sheet] className 里写死了宽度（${className}）。宽度请走 size 档位：` +
        `sm=480 一个决定 / md=600 一栏内容（表单单列两列都在这档）/ 2xl=代码、宽表格、左右对比；` +
        `lg 已退役。确实要自定义时传 size="auto" 再覆写并写明理由，见 design/PATTERNS.md 第 4 节`
    )
  }

  if (process.env.NODE_ENV !== "production") {
    const slots = React.Children.toArray(children).length
    const neutralized = typeof className === "string" && /(^|\s)gap-/.test(className)
    if (slots > 2 && !neutralized) {
      console.warn(
        "[Sheet] SheetContent 有多个槽位但没中和基类的 `gap-4` —— " +
          "header / 工具栏 / 正文 / footer 之间会各多 16px。" +
          '加 `className="gap-0"`，间距交给各槽位自己的 padding。'
      )
    }
  }

  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg transition duration-200 ease-in-out data-ending-style:opacity-0 data-starting-style:opacity-0 data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=bottom]:data-ending-style:translate-y-[2.5rem] data-[side=bottom]:data-starting-style:translate-y-[2.5rem] data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:border-r data-[side=left]:data-ending-style:translate-x-[-2.5rem] data-[side=left]:data-starting-style:translate-x-[-2.5rem] data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:border-l data-[side=right]:data-ending-style:translate-x-[2.5rem] data-[side=right]:data-starting-style:translate-x-[2.5rem] data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=top]:data-ending-style:translate-y-[-2.5rem] data-[side=top]:data-starting-style:translate-y-[-2.5rem]",
          horizontal && SHEET_SIZE[size],
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-3 right-3"
                size="icon-sm"
              />
            }
          >
            <XIcon
            />
            <span className="sr-only">Close</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-0.5 p-4 pr-12", className)}
      {...props}
    />
  )
}

function SheetBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-body"
      className={cn("min-h-0 flex-1 content-start overflow-y-auto px-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "text-base font-medium text-foreground",
        className
      )}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetCancelButton,
  SheetContent,
  SheetBody,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
