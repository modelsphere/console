"use client"

import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"

import { cn } from "../../utils"
import { Button } from "./button"
import { ConfirmDialog } from "../confirm-dialog"
import { XIcon } from "lucide-react"
import { useUiT } from "../../i18n/index"

/** Use dirty for forms and dismissible for read-only sheets. Closing a dirty form opens discard confirmation. */
/* ------------------------------------------------------------------ */
/* Close guard */
/* ------------------------------------------------------------------ */

/**
 * Route Escape, outside presses, the close button and footer cancellation through the same guard. Footer
 * controls call requestClose because they do not dispatch a primitive close event.
 */
interface SheetCloseGate {
  requestClose: () => void
  /** Whether the sheet contains unsaved changes. */
  dirty: boolean
}

const SheetGateContext = React.createContext<SheetCloseGate | null>(null)

/** Footer cancel controls must call requestClose so unsaved changes are checked. */
export function useSheetClose(): SheetCloseGate {
  const ctx = React.useContext(SheetGateContext)
  if (!ctx) {
    // Warn in development and return a no-op guard when the hook is used outside a sheet.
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

/**
 * Forms must provide dirty; other sheets must set dismissible. Clean forms close immediately, while dirty
 * forms ask before discarding changes. The two options are mutually exclusive.
 */
type SheetGuardProps =
  | {
      /** Whether the form has changed. Request confirmation before closing a dirty form. */
      dirty: boolean
      dismissible?: never
      /** Reset the form to its opening state after the user confirms discard. The caller owns that state. */
      onDiscard?: () => void
    }
  | {
      /** For non-form sheets that can close on Escape or an outside press without losing data. */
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
  // Untyped callers can also opt into dismissal with disablePointerDismissal={false}. A dirty form still uses its guard.
  const canDismiss = !!dismissible || disablePointerDismissal === false
  const guarded = dirty !== undefined
  // Warn in development when an untyped caller omits both guard options.
  React.useEffect(() => {
    if (process.env.NODE_ENV === "production") return
    if (guarded || dismissible) return
    console.warn("[Sheet] 抽屉没表态是哪一类：表单类传 dirty、其它类传 dismissible（PATTERNS 4.8）。现在按旧行为走（Esc / 遮罩被拦）。")
  }, [guarded, dismissible])
  const [confirming, setConfirming] = React.useState(false)
  // Keep requestClose stable while using the latest onOpenChange callback.
  const onOpenChangeRef = React.useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  /**
   * Replay the original close-event details after confirmation. Footer cancellation has no primitive event,
   * so its details are undefined.
   */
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
  // Mount the portaled confirmation beside Root so its children prop can still be a render function.
  return (
    <SheetGateContext.Provider value={gate}>
    <SheetPrimitive.Root
      data-slot="sheet"
      {...props}
      /* Let outside presses reach the close guard. Disabling pointer dismissal at the primitive would bypass it. */
      disablePointerDismissal={guarded ? false : !canDismiss}
      onOpenChange={(open, details) => {
        // Form close guard
        if (guarded && !open) {
          // Escape dismisses an open confirmation without also closing the sheet.
          if (confirming) { details.cancel(); return }
          // Ignore focus leaving the sheet; it is not an explicit close request.
          if (details.reason === "focus-out") { details.cancel(); return }
          if (dirty) { details.cancel(); pendingDetails.current = details; setConfirming(true); return }
          onOpenChange?.(open, details)
          return
        }
        onOpenChange?.(open, details)
      }}
    />
    {/* Mount the confirmation above the sheet so it handles Escape first. */}
    {confirming && (
      <ConfirmDialog
        open
        onOpenChange={(next: boolean) => { if (!next) setConfirming(false) }}
        title={t("sheet.discard.title")}
        description={t("sheet.discard.description")}
        cancelLabel={t("sheet.discard.keepEditing")}
        confirmLabel={t("sheet.discard.confirm")}
        // Use a destructive confirmation when discarding edits.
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

/**
 * Footer cancel button for guarded sheets. Uses requestClose so it follows the same discard policy as the
 * header close button.
 */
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

/** Use sm for a single decision, md for forms, 2xl for wide content and full for three-panel workflows. */
const SHEET_SIZE = {
  /** 480px for a single setting or decision. */
  sm: "w-[480px] max-w-full",
  md: "w-[600px] max-w-full",
  /** Legacy width preset. Use md for new forms or auto for a custom width. */
  lg: "w-1/2 min-w-[min(720px,100vw)] max-w-[min(1000px,100vw)]",
  "2xl": "w-3/4 min-w-[min(900px,100vw)] max-w-full",
  /** Leaves the sidebar visible, with a 16rem fallback outside the sidebar layout. */
  full: "w-[calc(100vw-var(--sidebar-width,16rem))] max-w-full",
  /**
   * Use auto for custom widths. Its default is three quarters of the viewport, capped at 384px from the
   * small breakpoint.
   */
  auto: "w-3/4 sm:max-w-sm",
} as const

export type SheetSize = keyof typeof SHEET_SIZE

/** Match explicit width, min-width and max-width utilities, including responsive variants. */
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
  /**
   * Width preset for side sheets; ignored for top and bottom placement. Use sm (480px) for one setting, md
   * (default, 600px) for a single panel, 2xl for comparisons, editable YAML or wide tables, and full for
   * three-panel workflows. Full reserves the sidebar width; all presets fit the viewport. Use auto for a
   * custom width. Prefer a detail route when users need a shareable URL or browser history.
   */
  size?: SheetSize
  showCloseButton?: boolean
}) {
  const horizontal = side === "left" || side === "right"

  if (
    process.env.NODE_ENV !== "production" &&
    horizontal &&
    // The auto preset explicitly permits width overrides.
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
          // Apply the preset after the base styles and before caller overrides.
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
      // Reserve header space for the absolutely positioned close button.
      className={cn("flex flex-col gap-0.5 p-4 pr-12", className)}
      {...props}
    />
  )
}

/**
 * Scrollable sheet body for long forms. Wrap the content between the header and footer to keep the actions
 * visible. The body supplies its own horizontal padding.
 */
function SheetBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-body"
      // Allow the flex child to shrink so overflow scrolls within the body instead of pushing the footer
      // offscreen.
      className={cn("min-h-0 flex-1 content-start overflow-y-auto px-5 py-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex shrink-0 flex-row flex-wrap justify-end gap-2 border-t border-border p-4", className)}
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
