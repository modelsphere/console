"use client"

// ⚠️ 本地改动（相对 shadcn 官方 base-nova）
// ─────────────────────────────────────────────────────────────────────────────
// 除下面这几处，本文件与官方注册表逐字节一致
// （`https://ui.shadcn.com/r/styles/base-nova/sheet.json`，可用 shadcn-diff 脚本对账）：
//
// 1. **新增 `size` 宽度档位**（见 SHEET_SIZE）。官方只有一个写死的
//    `sm:max-w-sm`（384px），调用方要加宽得自己去对抗它 ——
//    这个坑在本仓造出了 6 个调用点 6 种宽度写法。
// 2. **新增 `SheetBody`**。官方 `SheetContent` 没有滚动区，长表单直接溢出视口，
//    于是每个调用点自己补 `overflow-y-auto` 或 `p-0` + 内层滚动。
// 3. **dev 模式警告**两条，见 SheetContent：className 里写死宽度；
//    多槽位却没中和基类的 `gap-4`。
// 5. **把基类里的宽度全部挪进了 `auto` 档**（`data-[side=*]:w-3/4` 和
//    `data-[side=*]:sm:max-w-sm` 两条）。
//
//    留在基类上时它们会**压过所有档位**：那两条规则的选择器带属性选择器
//    （`.data-\[side=right\]\:w-3\/4[data-side=right]`，特异度 0,2,0），
//    而档位类只是普通类（0,1,0）—— 特异度更高的赢，`sm:max-w-none` 这种
//    "解除"写法根本盖不住。
//
//    症状极隐蔽，分两次才暴露干净：
//      · 先是 `sm`/`md`/`full` 被静默夹到 384px，而 `lg`/`2xl` 看着正常 ——
//        因为后两者带 `min-w-*`，**CSS 里 min-width 压过 max-width**，绕过去了。
//      · 摘掉 max-width 之后，压在下面的 `w-3/4` 又冒出来，`md` 从 384 变成 75%。
//
//    所以规则是：**基类不留任何宽度**，宽度只由档位给。官方那套默认值原样保存在
//    `auto` 档里，需要时显式选它。
// 6. **`SheetHeader` 加了 `pr-12`**，给绝对定位的关闭按钮留位 —— 官方没留，
//    header 右侧放任何东西都会被 X 压住。
// 4. `SheetTitle` 少了官方的 `cn-font-heading`（base-nova 的标题字体 utility，
//    我们没有这一层字体分级，跟不了）。
// 7. **关闭守卫**：官方四个出口都直接关。本仓**必须表态是哪一类** —— 表单类传 `dirty`
//    （按「改过没有」决定直接关还是先弹确认框），其它类传 `dismissible`（直接关）。
//    同时新增 `SheetCancelButton`（footer 的取消要走同一个闸门）与 `useSheetClose`。
//    这是全局硬规范，PATTERNS 4.8 有条目。
// 8. 未保存拦截与 `SheetCancelButton` 的默认文案取自 ui 词表（国际化），不是 shadcn 原件内容。
//
// 别把这些"修回"官方——它们是有意的，理由见 `design/PATTERNS.md` 第 4 节。

import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"

import { cn } from "../../utils"
import { Button } from "./button"
import { ConfirmDialog } from "../confirm-dialog"
import { XIcon } from "lucide-react"
import { useUiT } from "../../i18n/index"

/**
 * A form sheet accepts dirty. With no edits it closes immediately; otherwise Escape, outside presses, the close button and footer cancellation go through discard confirmation. Pass dismissible for read-only sheets such as logs or comparisons.
 *
 * **两者必须二选一，没有默认。** 曾经「什么都不传」= 拦掉 Esc / 点遮罩并提示，那是
 * 迁移期给存量抽屉留的档（freeland#311 / #327，2026-09-11 全部迁完后删）。留着的代价是
 * 漏传会**静默**退回那套行为、看起来「也能用」，没人会发现它其实没接守卫；现在漏传在
 * console 侧是编译错误，插件侧由 verify-page 的 `sheet-missing-guard` 拦。
 *
 * 此前的例外口子 `disablePointerDismissal={false}` 只放开点遮罩、Esc 仍被拦（onOpenChange
 * 里无条件 cancel），等于坏的；现在统一走 `dismissible`，那个 prop 显式传 false 时视同 dismissible。
 */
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
    {/*
      确认框。渲染在 Root 旁边、**且只在需要时挂载** —— 它自己 portal 到 body，
      挂载顺序在抽屉之后，所以叠在抽屉之上；Esc 由最上层的可关闭层接走（上面
      `confirming` 那个分支是第二道保险，防止两层同时响应）。
    */}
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

/**
 * Width presets depend on content. Use sm for a single decision, md for a form, 2xl for comparisons or wide content, and full for a three-panel workflow. Choose a route when the detail view needs its own URL.
 *
 * ── 官方的默认 384px 已从基类摘走 ────────────────────────────────────────
 * 它现在只长在 `auto` 档上（见文件头第 5 条）。留在基类上时它会压过所有档位，
 * 而且症状极隐蔽：带 `min-w-*` 的 `lg`/`2xl` 正常，`sm`/`md`/`full` 被静默夹到 384。
 * 全档带 `max-w-full` 兜底，窄窗口不横向溢出。
 */
const SHEET_SIZE = {
  /** 480px for a single setting or decision. */
  sm: "w-[480px] max-w-full",
  /**
   * Single panel, 600px. The default for most forms.
   *
   * 单列、两列都在这一档 —— 列数是**内容的排布**，不是抽屉的形态，不该靠换宽度来实现。
   * 两列时每列约 268px（600 − 左右内边距 40 − 列间距 24，再对半），
   * 放得下一个 filled 字段；字段特别多或 label 特别长的，排单列。
   *
   * 确实需要更宽时：`size="auto"` + `className` 显式给宽度，并在代码上方写明理由。
   * 那是逃生口，不是第二个默认值。
   */
  md: "w-[600px] max-w-full",
  /**
   * 🧊 **已退役**（2026-09-04）。50%，720–1000。
   *
   * 它原本是「一栏 · 表单排两列」档。退役的理由：**列数是内容的排布，不是抽屉的形态** ——
   * 为了排两列就换一个更宽的抽屉，等于让布局细节决定容器尺寸。两列现在在 `md`
   * 里排，一栏表单只有 600 这一个宽度，少一次「该选哪档」的判断。
   *
   * **新页面不要用**。存量调用点（console 2 处、插件 4 处）保持不动，
   * 迁移时一并换成 `md`；真需要更宽的，走 `size="auto"` + 显式宽度并写明理由。
   */
  lg: "w-1/2 min-w-[min(720px,100vw)] max-w-[min(1000px,100vw)]",
  /**
   * Side-by-side panels: 75% of the viewport with a 900px minimum capped at the viewport width.
   *
   * 一栏但嵌了**按列算宽度的内容**（可编辑 YAML、6+ 列表格）也走这一档 ——
   * 代码是按列算的，与栏数、与可不可编辑都无关。
   *
   * 下限 900 不是 800：CodeEditor 是 13px 等宽 + 52px 行号槽，800px 只有约
   * 94 列（边缘），900px 约 105 列，装得下绝大多数 K8s CR。
   * **YAML 折行会误导语义** —— 缩进即结构，折行后看不出层级，这里不能将就。
   *
   * ⚠️ 用它之前先确认确有两栏或按列计算宽度的内容。75% 会盖掉大部分页面；
   * 详情若需要 URL，或内容多到需要分区 / 分页签，应按 PATTERNS 4.2 使用详情页。
   */
  "2xl": "w-3/4 min-w-[min(900px,100vw)] max-w-full",
  /**
   * Three-panel workflow: viewport width minus the sidebar.
   *
   * 只留侧栏可见是有意的：抽屉相对独立页的价值就是「没离开这个地方」，
   * 侧栏还在，用户知道自己仍在哪个模块里，关掉就回列表。全遮住就该用独立页了。
   *
   * ⚠️ **只给真正分了段的内容用。** 单列表单铺到 1600px 是本档最容易犯的错 ——
   * 字段有天然宽度上限，撑宽只会让右边空出一大片 —— 这正是当年"独立创建页横向太空旷"
   * 那个投诉的由来（独立页已废止，见 PATTERNS.md 4.1；分组多用锚点导航，见 4.6）。
   *
   * `--sidebar-width` 由 SidebarProvider 注入；不在侧栏布局里时兜底 16rem。
   */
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

  // 写死宽度会绕过档位，而且**在本地看起来是对的** —— 正是这个特性让本仓攒出了
  // 6 种宽度写法：每个作者都在自己那一处解决了问题，没人看见全局。
  // 所以要当场喊出来，把「本地正确」变成「全局可见的违规」。
  // 同 ResourceTable 的「固定列缺少 width」，只在 dev 生效。
  // typeof 判断不能省：Base UI 的 className 允许传函数（接收 popup state 再算类名），
  // 直接丢给正则会在运行期炸。函数形态放过 —— 那种写法本来就不该出现在这一族里。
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

  /**
   * 官方基类带 `gap-4`，会在 header / 工具栏 / 正文 / footer **每两个槽位之间各插 16px**。
   *
   * 槽位一多，这些 gap 叠起来非常显眼，而且**从块自己的 className 上完全看不出原因** ——
   * 两个结构和 padding 逐字相同的抽屉，一个写了 `gap-0` 一个没写，间距能差出 32px，
   * 排查时人会一路去调那个块的 padding（这一幕真发生过）。
   *
   * 所以超过两个槽位还没中和 gap 的，直接报出来。不改基类默认值是因为那会动到所有
   * 存量抽屉的观感；报一条足够让人当场知道该加什么。
   */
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
