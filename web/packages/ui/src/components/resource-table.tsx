"use client"

// Resource list table.
//
// ══════════════════════════════════════════════════════════════════════════════
// Use this component for resource lists.
// ══════════════════════════════════════════════════════════════════════════════
//
// The table owns rendering, sorting, pagination, selection, batch actions and column visibility. The
// caller fetches and filters the rows.
//
// 为什么这么切：筛选形态千变万化（链式依赖、级联、日期范围、树选择、远程搜索下拉），
// 任何内置方案都必然不够用，最后一定长成「20 个配置项 + 一个 renderFilter 逃生口」，
// 而且仍然表达不了链式筛选。
//
// Columns describe rendering and sorting. The caller owns search controls, filters, routing and URL
// synchronization; mode only controls sorting and pagination.
//
// activeFilters describes applied filters for chips, empty states and Clear All.

import * as React from "react"
import {
  ChevronLeft,
  ChevronRight,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Columns3,
  Download,
  Inbox,
  Loader2,
  MoreHorizontal,
  SearchX,
  TriangleAlert,
  X,
} from "lucide-react"
import { cn } from "../utils"
import {
  activateRowFromKeyboard,
  isRowActivationEnabled,
  shouldActivateRowFromPointer,
} from "./resource-table-row-activation"
import {
  type ColumnVisibility,
  resolveHiddenColumns,
  toggleColumnVisibility,
} from "./resource-table-column-visibility"
import { ConfirmDialog } from "./confirm-dialog"
import { Badge } from "./ui/badge"
import { Button } from "./ui/button"
import { FilterInputContext } from "./ui/input-context"
import { RefreshButton } from "./refresh-button"
import { Checkbox } from "./ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu"
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
} from "./ui/pagination"
import { Skeleton } from "./ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./ui/table"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./ui/empty"
import { DataSelect } from "./data-select"
import { useUiT } from "../i18n/index"

// ─────────────────────────────────────────────────────────────────────────────
// 类型
// ─────────────────────────────────────────────────────────────────────────────

export interface ResourceColumn<T> {
  key: string
  title: React.ReactNode
  /** Text for the column picker when the header is a React node. */
  visibilityLabel?: string
  /** Defaults to row[key] when no renderer is supplied. */
  render?: (row: T, index: number) => React.ReactNode
  /**
   * Width in pixels at the default density. The table scales it with --spacing. Required for pinned columns
   * so their sticky offsets can be calculated.
   */
  width?: number
  align?: "left" | "center" | "right"
  /** Clicking the header cycles through ascending, descending and unsorted. */
  sortable?: boolean
  /** Field sent to the backend for remote sorting. Defaults to key. */
  sortKey?: string
  /** Comparator for local sorting. By default the table compares values by type. */
  sortComparator?: (a: T, b: T) => number
  /**
   * Pin the column during horizontal scrolling. Without an explicit width, the column scrolls normally and
   * development builds warn.
   */
  fixed?: "left" | "right"
  /** Allow the user to hide this column. Defaults to true. */
  hideable?: boolean
  /** Hide initially. Users can show the column in the column picker. */
  defaultHidden?: boolean
  /** @deprecated Use onExport. Retained for compatibility with client-side exports. */
  exportValue?: (row: T) => string | number
}

export interface ActiveFilter {
  /** Key passed to onRemoveFilter. */
  key: string
  /** Field label shown on the filter chip. */
  label: string
  /** Display value for the chip. The caller formats multi-value summaries such as "Running +2". */
  display: string
}

export type SortOrder = "asc" | "desc"
export interface SortState {
  key: string
  order: SortOrder
}

export interface BatchAction<T> {
  key: string
  label: string
  icon?: React.ReactNode
  /** Use destructive styling and list the affected items for confirmation before running. */
  danger?: boolean
  /** Require typed confirmation for the batch action. Defaults to false. For multiple items the token is "delete". */
  requireTypeConfirm?: boolean
  /** Return true to include the row, false to skip it, or a string to skip it and display the reason. */
  applicableTo?: (row: T) => boolean | string
  /**
   * Return one result per row. Successful rows leave the selection, failed rows stay selected for retry, and
   * onBatchDone receives the results.
   */
  run: (rows: T[]) => Promise<BatchResult[]> | BatchResult[]
}

export interface BatchResult {
  /** Value of the affected row's rowKey. */
  key: string
  ok: boolean
  /** Failure reason for this row. */
  message?: string
}

export interface RowAction<T> {
  key: string
  label: string
  icon?: React.ReactNode
  danger?: boolean
  onClick: (row: T) => void
  /** Return true to disable the action, or a nonempty string to disable it and provide the tooltip reason. */
  disabled?: (row: T) => boolean | string
}

/** @deprecated Use ResourceTableProps.onExport. This legacy type does not enable an export button. */
export interface ExportConfig<T> {
  /** Legacy client-side export filename. */
  filename?: string
  /** Legacy client-side export scopes. */
  scopes?: ("page" | "all" | "selected")[]
  /** Legacy client-side export callback. */
  onExport?: (rows: T[], scope: "page" | "all" | "selected") => void
}

export interface ResourceExpandable<T> {
  /** Render the expanded content for this row. */
  render: (row: T) => React.ReactNode
  /** Return false to leave the expand-control cell empty for this row. */
  /*
   * 曾有 `panel?: "inset" | "plain"` 两档 —— **2026-09-09 退役**。
   * 它是为了绕开当时那个灰底加的，结果全站长出两种面板。
   * **面板的画法只有一种，页面不参与。**
   */
  rowExpandable?: (row: T) => boolean
  /** Allow one or several expanded rows. Defaults to multiple. */
  mode?: "single" | "multiple"
  /** Row keys expanded on the initial render. */
  defaultExpandedKeys?: string[]
  /** Controlled expanded row keys. Use this with onExpandedChange for expand-all or collapse-all. */
  expandedKeys?: string[]
  onExpandedChange?: (keys: string[]) => void
}

export interface ResourceTableProps<T> {
  data: T[]
  columns: ResourceColumn<T>[]
  /** Field containing a stable, unique row key for rendering, cross-page selection and batch actions. */
  rowKey: keyof T & string

  loading?: boolean
  error?: Error | string | null
  onRetry?: () => void

  // Filters
  /** Scope selector, always first in the filter area. Omit it when the current route already supplies the scope. */
  scopeFilter?: React.ReactNode
  /** Filter controls. Wrap them in FilterField for consistent layout. */
  filters?: React.ReactNode
  /** Applied filters used for chips, the filtered empty state and the Clear All control. */
  activeFilters?: ActiveFilter[]
  onRemoveFilter?: (key: string) => void
  onClearFilters?: () => void
  /**
   * Stacked (default) places filters, active chips and actions in separate rows. Inline puts filters and
   * Clear All on the left and actions on the right. Actions wrap together when space runs out. Inline omits
   * the chip row and hides the filter toggle by default.
   */
  toolbarLayout?: "stacked" | "inline"
  /** Show the filter toggle. Defaults to true for stacked toolbars and false for inline toolbars. */
  filterToggle?: boolean
  /**
   * Auto (default) lets the page scroll. Fill keeps the toolbar, header and pagination visible while rows
   * scroll. Fill requires a parent with bounded height and a flex child that can shrink.
   */
  height?: "auto" | "fill"

  // Sorting
  defaultSort?: SortState
  /** Controlled sort state. Use with onSortChange. */
  sort?: SortState | null
  onSortChange?: (sort: SortState | null) => void

  // Pagination
  /** Set false to display all supplied rows without pagination. */
  pagination?: boolean
  /**
   * Static mode sorts and paginates locally. In remote mode the caller supplies the sorted page and handles
   * change callbacks.
   */
  mode?: "static" | "remote"
  page?: number
  pageSize?: number
  /** Total number of rows across all pages. Required in remote mode. */
  total?: number
  pageSizeOptions?: number[]
  onPageChange?: (page: number) => void
  onPageSizeChange?: (size: number) => void

  // Row expansion
  /**
   * Adds an expansion column and renders the expanded panel as a separate table row.
   * 形态选的是**撑开**（占一行真实的 `<tr>`），不是在行下浮出一个层。
   * 决定性的理由是这张表**横向可滚 + 有固定列**：浮层锚在行上，一横向滚要么
   * 跟着行飘（每帧重算位置）、要么脱锚指向别的行；撑开的行天生活在表格坐标系里，
   * 和它那一行一起动，零同步逻辑。
   *
   * 次要理由：浮层是**盖住**下面的行，丢的上下文和撑开一样多，还得先关掉才能看；
   * 而且浮层只能同时开一个，做不了「这两个服务哪个 KV 缓存更吃紧」的横向对比。
   */
  expandable?: ResourceExpandable<T>

  // Selection and batch actions
  selectable?: boolean
  /** Return false to disable selection for a row. */
  isRowSelectable?: (row: T) => boolean
  batchActions?: BatchAction<T>[]
  /** Called with per-row results after a batch finishes, for example to refresh the list. */
  onBatchDone?: (actionKey: string, results: BatchResult[]) => void

  rowActions?: RowAction<T>[] | ((row: T) => RowAction<T>[])
  /** Unpin data and action columns when the table viewport is narrower than this width in CSS pixels. */
  unpinBelow?: number
  /** Pin the actions column to the right by default. Pass false to disable pinning. */
  actionsFixed?: "right" | false
  /** Align both the actions header and its cells. Defaults to left. */
  actionsAlign?: "left" | "center" | "right"
  /**
   * By default the table measures the widest set of row actions after rendering. An explicit width overrides
   * measurement.
   */
  actionsWidth?: number
  onRowClick?: (row: T) => void
  /** Return false to skip the row in keyboard navigation and disable row activation by mouse or keyboard. */
  isRowActivatable?: (row: T) => boolean

  // Card header
  /**
   * Optional heading inside the card, above the toolbar. Omit it when the page banner already identifies the table.
   *
   * 给「页面上不止这一张表」的场合用：一排图表卡下面跟一张表，没有标题就少了个锚，
   * 而在外面套一层 `SectionCard` 会是**两条边框**（本组件自带卡壳：工具栏与表体共用一个
   * 容器）。所以标题归本组件自己画 —— 排版与 `SectionCard` 的卡头同一套（`text-sm` + 500、
   * 摘要降一档灰），两种容器的卡头才长得一样。
   *
   * **页面只有这一张表时不要传**：那时页头（`PageBanner`）已经说了这一页是什么，
   * 再画一次就是同一件事说两遍。
   */
  title?: React.ReactNode
  /** Icon to the left of the card title. */
  titleIcon?: React.ReactNode
  /** Muted summary next to the card title. */
  titleSummary?: React.ReactNode
  /** Right side of the card header, for contextual controls such as a time range. */
  titleActions?: React.ReactNode

  // Toolbar
  /** Left side of the actions row, typically for creation controls. Supply batch actions through batchActions. */
  toolbarLeft?: React.ReactNode
  /** Right side of the actions row, after the built-in controls. */
  toolbarRight?: React.ReactNode
  showColumnToggle?: boolean
  /**
   * Controlled column visibility by key. Use with onColumnVisibilityChange and persist it with other list
   * state to restore it on return. Missing keys use defaultHidden, and unknown keys are ignored.
   */
  columnVisibility?: ColumnVisibility
  onColumnVisibilityChange?: (visibility: ColumnVisibility) => void
  showRefresh?: boolean
  onRefresh?: () => void
  /** Auto-refresh intervals in seconds. Supplying them enables the interval menu. */
  refreshIntervals?: number[]
  /**
   * Supplying this callback shows the export button. The page owns capability checks, requests, feedback and
   * navigation.
   */
  onExport?: () => void | Promise<void>
  /** Disable the export button and show progress while the task is being created. */
  exporting?: boolean
  /** @deprecated Use onExport. This setting does not enable an export button. */
  exportConfig?: ExportConfig<T>

  // Empty state
  /** Title for an empty dataset. Filtered results use a separate message. */
  emptyTitle?: string
  emptyDescription?: string
  /** Action to offer when the dataset is empty, typically a create button. */
  emptyAction?: React.ReactNode
  emptySize?: "default" | "compact"

  className?: string
}

// ─────────────────────────────────────────────────────────────────────────────
// 内部工具
// ─────────────────────────────────────────────────────────────────────────────

/** Compare numbers numerically and other values with localeCompare. */
function defaultCompare(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0
  if (a == null) return -1
  if (b == null) return 1
  if (typeof a === "number" && typeof b === "number") return a - b
  return String(a).localeCompare(String(b), "zh-Hans-CN")
}

/** Keep the selection cells and the first pinned column's offset at the same width. */
// 50 → 35（LF 2026-09-09）：勾选框本身 16px，50 的格子左右各留 17px，一列勾选框看着像悬空；
// 35 = 16 + 单元格 px-2 两侧 16 + 3px 余量，与首列文字的起点对齐得更紧。所有消费者（colgroup /
// 表头粘性偏移 / 固定列 left 累加）都读这一个常量。
const SELECT_COL_WIDTH = 35

/** The expand cell's width also contributes to the first pinned column's offset. */
const EXPAND_COL_WIDTH = 40

/**
 * Write horizontal scroll state to the container's data attributes so pinned header and body cells can
 * share boundary shadows without rerendering on every scroll event.
 */
function useScrollEdges(ref: React.RefObject<HTMLDivElement | null>, deps: unknown[]) {
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const max = el.scrollWidth - el.clientWidth
      // Allow a one-pixel tolerance for fractional scroll positions at non-default zoom.
      el.dataset.scrollL = String(el.scrollLeft > 1)
      el.dataset.scrollR = String(el.scrollLeft < max - 1)
    }
    update()
    el.addEventListener("scroll", update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener("scroll", update)
      ro.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}

/**
 * With fixed table layout, measure the widest row-action group and include cell padding. An explicit
 * actionsWidth overrides measurement.
 */
function useActionsWidth(
  ref: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
  deps: unknown[],
): number {
  const [width, setWidth] = React.useState(0)
  React.useLayoutEffect(() => {
    if (!enabled) { setWidth(0); return }
    const root = ref.current
    if (!root) return
    const measure = () => {
      const cells = root.querySelectorAll<HTMLElement>('[data-slot="row-actions"]')
      let max = 0
      cells.forEach((el) => { max = Math.max(max, el.scrollWidth) })
      // Include cell padding and clearance from the pinned column divider.
      setWidth(max > 0 ? Math.ceil(max) + 24 : 0)
    }
    measure()
    // Remeasure after icons or translated labels change the natural width.
    const ro = new ResizeObserver(measure)
    root.querySelectorAll('[data-slot="row-actions"]').forEach((el) => ro.observe(el))
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...deps])
  return width
}

/** Convert a width in default-density pixels into spacing units so column widths and sticky offsets scale together. */
const sp = (px: number) => `calc(var(--spacing) * ${px / 4})`

/** Fallback width at default density for a column without an explicit width. */
const DEFAULT_COL_WIDTH = 140

/**
 * Use a readable minimum for flexible columns when calculating table width. Their actual width still
 * shares the remaining space.
 */
const MIN_AUTO_COL_WIDTH = 80

/**
 * Compute sticky offsets by accumulating visible, explicitly sized columns from each edge. Left offsets
 * include the leading selection and expand controls. Unmeasured columns scroll normally.
 */
function computeSticky<T>(
  cols: ResourceColumn<T>[],
  widthOf: (c: ResourceColumn<T>) => number,
  /** 左侧控件区总宽（勾选 + 展开）。左固定列的偏移从它之后开始累加 */
  leadWidth: number,
  actionsWidth: number
): Map<string, { style: React.CSSProperties; edge: "left" | "right" | null }> {
  const out = new Map<string, { style: React.CSSProperties; edge: "left" | "right" | null }>()
  const lefts = cols.filter((c) => c.fixed === "left" && c.width)
  const rights = cols.filter((c) => c.fixed === "right" && c.width)

  let offset = leadWidth
  lefts.forEach((c, i) => {
    out.set(c.key, {
      style: { position: "sticky", left: sp(offset), zIndex: 2 },
      // Draw the boundary shadow only at the outermost left-pinned cell.
      edge: i === lefts.length - 1 ? "left" : null,
    })
    offset += widthOf(c)
  })

  let rOffset = actionsWidth
  ;[...rights].reverse().forEach((c, i) => {
    out.set(c.key, {
      style: { position: "sticky", right: sp(rOffset), zIndex: 2 },
      edge: i === rights.length - 1 ? "right" : null,
    })
    rOffset += widthOf(c)
  })

  return out
}

/** Keep row backgrounds opaque so inherited sticky-cell backgrounds cover the content scrolling underneath. */
/**
 * 展开箭头。
 *
 * ── 命中区大于字形，且静止时不可见 ────────────────────────────────────────
 * 裸 chevron 有三处必丑，这套类逐个治：
 *
 * 1. **重量不匹配** —— 16px 描边字形紧挨着 16px 实心勾选框，笔画重量差一截，
 *    看着像一道杂笔而不是控件。治法是给它一个 28px 的命中区形成"控件"的体量，
 *    但静止时**完全透明**，不在每一行左边永久摆一个方块。
 * 2. **没有命中区** —— 图标本身当热区只有 16px，比 WCAG 的 24px 下限还小，
 *    鼠标过去毫无反应，点起来要瞄。
 * 3. **两级递进的反馈** —— 鼠标进入**这一行**先亮字形（`group-hover/row`），
 *    悬到按钮上才出淡底。进这行就知道"这儿有东西可点"，不必先精确悬到图标上。
 *    淡底用 `foreground/[0.06]` 而不是下划线或明显的选中色 —— 站内既定规范。
 *
 * ── 字形是 14px / stroke 2.5 / 六成色（LF 2026-09-09 定）──────────────────
 * 三个参数各管一件事，都试错过：
 *   **大小 14** —— 16px 在一列 40px 宽的格子里显得空、像飘着的杂笔；12px 又小得
 *                  不像个控件。14 是与正文（`text-sm`）齐平的那一档。
 *   **stroke 2.5** —— lucide 默认 stroke 2 是按 24px 画的，缩到 14px 后线宽只剩
 *                  1.17px，压在半像素上会发虚；提到 2.5 补回去。**尺寸变了别忘了它**。
 *   **色 60%** —— 静止时它只是「这里可以展开」的暗示，不该和数据抢；满色的
 *                  muted-foreground 在一列箭头里显得发硬（LF 实看）。
 *
 * 颜色是**三级递进**，不是两级：静止 60% → 鼠标进这一行回到满色 muted → 悬到按钮上
 * 才是 foreground + 淡底。中间那级是为了让「这一行可展开」在扫行时就看得见。
 */
const EXPAND_BTN = cn(
  "flex size-7 items-center justify-center rounded-md",
  "text-muted-foreground/60 transition-colors",
  "group-hover/row:text-muted-foreground",
  "hover:bg-foreground/[0.06] hover:text-foreground",
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
)

/** Size of the expand chevron in pixels. */
const EXPAND_ICON = "size-3.5 transition-transform duration-150 ease-out"

const ROW_BG = cn(
  "bg-card",
  "hover:bg-muted",
  "data-[selected]:bg-[color-mix(in_oklab,var(--primary)_6%,var(--card))]",
  "data-[selected]:hover:bg-[color-mix(in_oklab,var(--primary)_10%,var(--card))]"
)

/** Sticky cells inherit their opaque background from the row. */
// Sticky cells paint their own bottom border because their background covers the row separator.
const STICKY_CELL = "bg-inherit border-b"

/**
 * 单元格内容的截断层。
 *
 * ⚠️ 截断必须放在**内层 div**，不能放在 `<td>` 上。
 * `truncate` 含 `overflow-hidden`，而固定列的边界阴影是画在 `<td>` 的**伪元素**上、
 * 且用 `translate-x-full` 推到单元格**外侧** —— td 一旦 overflow-hidden，
 * 那个伪元素就被整块裁掉，阴影再也出不来。
 *
 * `truncate` 三件事都是必需的：
 *   - overflow-hidden：fixed 布局下超宽内容会**溢到下一列**（两列的字叠在一起）
 *   - ellipsis：裁掉要有「…」，否则从中间硬切，看不出还有内容
 *   - nowrap：行高应当一致，不该因为某格文字长就把整行撑高
 *
 * 自定义 render 里的多层结构（flex / 两行布局）不吃这一层的 ellipsis，
 * 得由那些组件自己截断 —— ResourceNameCell / ValueText 已经做了。
 *
 * `-mx-1.5 px-1.5`：**只想裁右边**（防止内容溢到下一列），左右两侧的装饰不该被切。
 * 用「负外边距 + 等量内边距」把裁剪盒往左右各撑开 6px，布局位置不变，
 * 只是给向外扩的装饰留出余量。
 *
 * ── 垂直方向的余量已去掉（2026-09-06，LF 要求，所有布局生效）──────────────
 * 原来还有一组 `-my-1.5 py-1.5`，把裁剪盒上下也撑开 6px —— 那让每个单元格内层
 * 高出 12px，行高跟着变大。
 *
 * ⚠️ **代价**：`StatusIndicator` 的光晕是 `ring-[3px]`，扩在圆点盒子外面，
 * 现在上下各有 3px 落在裁剪面外，会被削掉一点（圆点看着略扁）。
 * 真要两头都保住，得让光晕改用伪元素画在内容盒**里面**，那是 StatusIndicator
 * 自己的改动，不在本处。
 */
const CELL_INNER = "truncate -mx-1.5 px-1.5"

/** Add a native title on hover only when the cell's text is actually truncated. */
function overflowTitle(e: React.MouseEvent<HTMLElement>) {
  const el = e.currentTarget
  // Check both horizontal overflow and vertical line clamping, allowing one pixel for rounding.
  const clipped = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
  if (clipped) el.setAttribute("title", el.textContent ?? "")
  else el.removeAttribute("title")
}
/**
 * 固定区的边界阴影 —— 照 AntD 的做法。
 *
 * ── 三个关键点，缺一个都出不来 ────────────────────────────────────────────
 *
 * **① 阴影画在伪元素上，不画在单元格上。**
 *    Tailwind preflight 给 table 设了 `border-collapse: collapse`，而合并边框模型下
 *    **单元格自身的 box-shadow 根本不绘制**（规范如此，三大浏览器一致）——
 *    CSS 不报错、类也正常生成，只是浏览器不画。伪元素是普通盒子，不受这条限制。
 *
 * **② 用 inset 阴影 + 外推的窄条。**
 *    伪元素宽 30px、`translate-x-full` 推到单元格外侧，阴影用 `inset` 画在它内部，
 *    于是形成一条从固定列边缘向外渐弱的渐变带。直接用外阴影会是一圈硬边。
 *
 * **③ 只在那一侧真的滚动过时才显示**（AntD 叫 ping-left / ping-right）。
 *    常驻的话两侧永远都有阴影 —— 明明左边已经到头了还画着阴影，是在骗人。
 *    状态由 `useScrollEdges` 写在滚动容器的 data 属性上，这里用 group-data 取。
 */
const EDGE_BASE =
  "relative after:pointer-events-none after:absolute after:top-0 after:bottom-0 after:w-[30px] after:transition-shadow"
/** Draw the left pinned region's shadow outside its right edge. */
const STICKY_EDGE_LEFT = cn(
  EDGE_BASE,
  "after:right-0 after:translate-x-full",
  "group-data-[scroll-l=true]/scroll:after:shadow-[inset_10px_0_8px_-8px_rgb(0_0_0/0.15)]"
)
/** Draw the right pinned region's shadow outside its left edge. */
const STICKY_EDGE_RIGHT = cn(
  EDGE_BASE,
  "after:left-0 after:-translate-x-full",
  "group-data-[scroll-r=true]/scroll:after:shadow-[inset_-10px_0_8px_-8px_rgb(0_0_0/0.15)]"
)

// 滚动条（LF 2026-09-07）：两轴都 4px（写死像素不跟密度 —— 铺满形态下竖向滚动条也在这一层，
// 8px 在表体右缘像一根棒子）；平时透明，鼠标移进表体才显出来，移到滑块上再深一档。
//
// 颜色走容器上的 CSS 变量 `--sb`，滑块只读变量，**不要**写成 `[&:hover::-webkit-scrollbar-thumb]:bg-*`：
// Chromium 对滚动条伪元素依赖祖先 :hover 的样式不会在鼠标移出时重绘，滑块会一直留到
// 下一次滚动（LF 实测「移出表格滚动条不消失」）。变量变了伪元素就重算，没有这个问题。
const SCROLLBAR =
  "[--sb:transparent] hover:[--sb:color-mix(in_oklab,var(--foreground)_20%,transparent)] " +
  "[&::-webkit-scrollbar]:h-[4px] [&::-webkit-scrollbar]:w-[4px] " +
  "[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-(--sb) " +
  "[&::-webkit-scrollbar-thumb:hover]:bg-foreground/30 [&::-webkit-scrollbar-track]:bg-transparent"

// ─────────────────────────────────────────────────────────────────────────────
// 组件
// ─────────────────────────────────────────────────────────────────────────────

export function ResourceTable<T extends Record<string, any>>({
  data,
  columns,
  rowKey,
  loading = false,
  error = null,
  onRetry,
  scopeFilter,
  filters,
  activeFilters = [],
  onRemoveFilter,
  onClearFilters,
  toolbarLayout = "stacked",
  filterToggle,
  height = "auto",
  defaultSort,
  sort: sortProp,
  onSortChange,
  mode = "static",
  pagination = true,
  page: pageProp,
  pageSize: pageSizeProp,
  total: totalProp,
  pageSizeOptions = [10, 20, 50, 100],
  onPageChange,
  onPageSizeChange,
  expandable,
  selectable = false,
  isRowSelectable,
  batchActions,
  onBatchDone,
  rowActions,
  actionsFixed: preferredActionsFixed = "right",
  unpinBelow = 0,
  actionsAlign = "left",
  actionsWidth,
  onRowClick,
  isRowActivatable,
  title: cardTitle,
  titleIcon,
  titleSummary,
  titleActions,
  toolbarLeft,
  toolbarRight,
  showColumnToggle = true,
  columnVisibility: columnVisibilityProp,
  onColumnVisibilityChange,
  showRefresh = false,
  onRefresh,
  refreshIntervals,
  onExport,
  exporting = false,
  emptyTitle,
  emptyDescription,
  emptyAction,
  emptySize = "default",
  className,
}: ResourceTableProps<T>) {
  const t = useUiT()
  // Only undefined selects the default label. Preserve an explicit null or empty string.
  const emptyTitleText = emptyTitle === undefined ? t("shared.noData") : emptyTitle

  // Filter expansion is local to this mount and is not persisted.
  const [filtersOpen, setFiltersOpen] = React.useState(true)

  // Controlled sort takes precedence over internal state.
  const [sortInner, setSortInner] = React.useState<SortState | null>(defaultSort ?? null)
  const sortControlled = sortProp !== undefined
  const sort = sortControlled ? sortProp : sortInner
  const applySort = (next: SortState | null) => {
    if (!sortControlled) setSortInner(next)
    onSortChange?.(next)
  }
  /** Cycle through ascending, descending and unsorted. */
  const toggleSort = (col: ResourceColumn<T>) => {
    const key = col.sortKey ?? col.key
    if (sort?.key !== key) applySort({ key, order: "asc" })
    else if (sort.order === "asc") applySort({ key, order: "desc" })
    else applySort(null)
  }

  // Controlled pagination takes precedence.
  const [pageInner, setPageInner] = React.useState(1)
  const [sizeInner, setSizeInner] = React.useState(pageSizeOptions[0] ?? 10)
  const page = pageProp ?? pageInner
  const pageSize = pageSizeProp ?? sizeInner
  const setPage = (p: number) => {
    if (pageProp === undefined) setPageInner(p)
    onPageChange?.(p)
  }
  const setSize = (s: number) => {
    if (pageSizeProp === undefined) setSizeInner(s)
    // Return to page one when the page size changes.
    if (pageProp === undefined) setPageInner(1)
    onPageSizeChange?.(s)
    onPageChange?.(1)
  }

  // Sort and paginate locally in static mode.
  const sorted = React.useMemo(() => {
    if (mode === "remote" || !sort) return data
    const col = columns.find((c) => (c.sortKey ?? c.key) === sort.key)
    if (!col) return data
    const cmp = col.sortComparator ?? ((a: T, b: T) => defaultCompare(a[col.key], b[col.key]))
    // Sort a copy to preserve the caller's row order.
    const next = [...data].sort(cmp)
    return sort.order === "asc" ? next : next.reverse()
  }, [data, mode, sort, columns])

  const total = mode === "remote" ? (totalProp ?? 0) : sorted.length
  const pageRows = React.useMemo(() => {
    if (mode === "remote" || !pagination) return sorted
    const start = (page - 1) * pageSize
    return sorted.slice(start, start + pageSize)
  }, [sorted, mode, pagination, page, pageSize])

  // Keep the key and a row snapshot so batch actions include selections from previous pages.
  const [selected, setSelected] = React.useState<Map<string, T>>(new Map())
  const selectedRows = React.useMemo(() => [...selected.values()], [selected])
  const keyOf = React.useCallback((row: T) => String(row[rowKey]), [rowKey])

  const toggleRow = (row: T, checked: boolean) => {
    setSelected((prev) => {
      const next = new Map(prev)
      if (checked) next.set(keyOf(row), row)
      else next.delete(keyOf(row))
      return next
    })
  }
  const selectablePageRows = pageRows.filter((r) => isRowSelectable?.(r) !== false)
  const pageAllSelected =
    selectablePageRows.length > 0 && selectablePageRows.every((r) => selected.has(keyOf(r)))
  const pageSomeSelected = selectablePageRows.some((r) => selected.has(keyOf(r)))
  const toggleAllOnPage = (checked: boolean) => {
    setSelected((prev) => {
      const next = new Map(prev)
      for (const r of selectablePageRows) {
        if (checked) next.set(keyOf(r), r)
        else next.delete(keyOf(r))
      }
      return next
    })
  }

  // Shift-click selects a contiguous range on the current page.
  const lastClickedRef = React.useRef<number | null>(null)
  const handleRowCheck = (row: T, index: number, checked: boolean, shift: boolean) => {
    if (shift && lastClickedRef.current !== null) {
      const [from, to] = [lastClickedRef.current, index].sort((a, b) => a - b)
      setSelected((prev) => {
        const next = new Map(prev)
        for (let i = from; i <= to; i++) {
          const r = pageRows[i]
          if (!r || isRowSelectable?.(r) === false) continue
          if (checked) next.set(keyOf(r), r)
          else next.delete(keyOf(r))
        }
        return next
      })
    } else {
      toggleRow(row, checked)
    }
    lastClickedRef.current = index
  }

  // Controlled visibility takes precedence. Otherwise initialize from defaultHidden when the table mounts.
  const [hiddenInner, setHiddenInner] = React.useState<Set<string>>(
    () => new Set(columns.filter((c) => c.defaultHidden).map((c) => c.key))
  )
  const visibilityControlled = columnVisibilityProp !== undefined
  const hidden = React.useMemo(
    () => (visibilityControlled ? resolveHiddenColumns(columns, columnVisibilityProp) : hiddenInner),
    [visibilityControlled, columns, columnVisibilityProp, hiddenInner]
  )
  const setColumnVisible = (key: string, visible: boolean) => {
    if (!visibilityControlled) {
      setHiddenInner((prev) => {
        const next = new Set(prev)
        if (visible) next.delete(key)
        else next.add(key)
        return next
      })
    }
    if (!onColumnVisibilityChange) return
    const current = visibilityControlled
      ? columnVisibilityProp
      : Object.fromEntries(columns.map((c) => [c.key, !hidden.has(c.key)]))
    onColumnVisibilityChange(toggleColumnVisibility(columns, current, key, visible))
  }
  const visibleColumns = columns.filter((c) => !hidden.has(c.key))

  // Batch action state

  // The actions-column measurement uses the scroll container.
  const scrollRef = React.useRef<HTMLDivElement | null>(null)

  /*
   * Use the measured action width unless actionsWidth is supplied. The colgroup and sticky offsets must use
   * the same width.
   */
  const sampleActions = typeof rowActions === "function" ? [] : (rowActions ?? [])
  const inlineCount = sampleActions.length <= 2 ? sampleActions.length : 1
  const actionsGuess = rowActions ? (inlineCount === 2 ? 132 : inlineCount === 1 ? 108 : 56) : 0
  const measuredActions = useActionsWidth(scrollRef, !!rowActions && actionsWidth === undefined, [
    pageRows.length,
    rowActions,
  ])
  const actionsColWidth = actionsWidth ?? (measuredActions || actionsGuess)


  useScrollEdges(scrollRef, [visibleColumns.length, pageRows.length, selectable, rowActions])

  // Row expansion
  const expandMode = expandable?.mode ?? "multiple"
  const [innerExpanded, setInnerExpanded] = React.useState<string[]>(
    () => expandable?.defaultExpandedKeys ?? []
  )
  const expandedCtl = expandable?.expandedKeys !== undefined
  const expandedKeys = expandedCtl ? expandable!.expandedKeys! : innerExpanded
  const expandedSet = React.useMemo(() => new Set(expandedKeys), [expandedKeys])

  const toggleExpand = React.useCallback(
    (k: string) => {
      const has = expandedSet.has(k)
      const next = has
        ? expandedKeys.filter((x: string) => x !== k)
        : expandMode === "single"
          ? [k]
          : [...expandedKeys, k]
      if (!expandedCtl) setInnerExpanded(next)
      expandable?.onExpandedChange?.(next)
    },
    [expandedSet, expandedKeys, expandMode, expandedCtl, expandable]
  )

  /** Size expanded panels to the visible scroll container, independently of the full table width. */
  // Batch execution
  /** Disable only the action that is running. */
  const [running, setRunning] = React.useState<string | null>(null)
  /** List all affected items when confirming a destructive batch action. */
  const [confirm, setConfirm] = React.useState<{ action: BatchAction<T>; rows: T[] } | null>(null)

  const run = React.useCallback(
    async (action: BatchAction<T>, rows: T[]) => {
      if (rows.length === 0) return
      setRunning(action.key)
      try {
        const results = await action.run(rows)
        // Remove successful rows from the selection and retain failed rows for retry.
        setSelected((prev) => {
          const next = new Map(prev)
          for (const r of results) if (r.ok) next.delete(r.key)
          return next
        })
        onBatchDone?.(action.key, results)
      } finally {
        setRunning(null)
      }
    },
    [onBatchDone]
  )

  /** Track the visible scroll width so expanded panels and empty or error states stay aligned with the viewport. */
  const [viewWidth, setViewWidth] = React.useState(0)
  React.useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewWidth(el.clientWidth))
    ro.observe(el)
    setViewWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])


  const pinColumns = viewWidth === 0 || viewWidth >= unpinBelow
  const actionsFixed = pinColumns && preferredActionsFixed
  const hasLeftFixed = pinColumns && visibleColumns.some((c) => c.fixed === "left" && c.width)

  // Only columns with a declared width can be pinned; the default width covers the unpinned case.
  const widthOf = React.useCallback(
    (c: ResourceColumn<T>) => c.width ?? DEFAULT_COL_WIDTH,
    []
  )
  /** Reserve space for the selection cell, then the expand control, before the first left-pinned data column. */
  const leadWidth =
    (selectable ? SELECT_COL_WIDTH : 0) + (expandable ? EXPAND_COL_WIDTH : 0)

  /**
   * 表格总宽下限 = 声明了 width 的列按声明值计入；未声明的**弹性列**只计
   * 可读下限（MIN_AUTO_COL_WIDTH），不按 140 满额兜底。
   *
   * 3383985c 之后未声明列在 colgroup 里不再写死宽 —— 它们本来就会伸缩吃掉
   * 富余，min-width 再按 140/列 兜底就过于保守：容器 1200、七列全未声明时
   * 50+7×140+132=1162 勉强放下，列再多或密度调高一档就被这个虚构的下限
   * **顶出横向滚动条**，而内容其实根本不需要那么宽。滚动条本身有成本（固定
   * 列阴影、滚轮劫持），不该在内容放得下的时候出现。
   *
   * 语义边界：声明宽 = 硬约束（用户说了要这么宽）；未声明 = 弹性（伸缩是
   * 它的本职），只需要保住「再窄就读不了」的底线。
   */
  const tableMinWidth =
    leadWidth +
    visibleColumns.reduce((n, c) => n + (c.width ?? MIN_AUTO_COL_WIDTH), 0) +
    (rowActions ? actionsColWidth : 0)

  const sticky = React.useMemo(
    () =>
      computeSticky(
        pinColumns ? visibleColumns : [],
        widthOf,
        leadWidth,
        rowActions && actionsFixed === "right" ? actionsColWidth : 0
      ),
    [visibleColumns, widthOf, leadWidth, rowActions, actionsFixed, actionsColWidth, pinColumns]
  )

  // Report pinned columns without a width in development; their sticky offset cannot be calculated.
  React.useEffect(() => {
    if (process.env.NODE_ENV === "production") return
    const bad = visibleColumns.filter((c) => c.fixed && !c.width)
    if (bad.length) {
      console.warn(
        `[ResourceTable] 固定列缺少 width，已降级为普通列：${bad.map((c) => c.key).join(", ")}`
      )
    }
  }, [visibleColumns])

  const hasFilterArea = !!filters || !!scopeFilter
  const hasChips = activeFilters.length > 0
  const inlineToolbar = toolbarLayout === "inline"
  const showFilterToggle = filterToggle ?? !inlineToolbar
  const hasBatchActions = selectable && (batchActions?.length ?? 0) > 0
  /** Render the action row only when it has visible controls. */
  const hasActionRow =
    (inlineToolbar && hasFilterArea) ||
    (inlineToolbar && hasChips && !!onClearFilters) ||
    (!inlineToolbar && hasFilterArea && showFilterToggle) ||
    !!toolbarLeft || !!toolbarRight || showColumnToggle || showRefresh || !!onExport ||
    hasBatchActions
  /** Render the card header divider only when a toolbar section is present. */
  const hasToolbarRow = hasFilterArea || (!inlineToolbar && hasChips) || hasActionRow
  // Place the scope selector and separator first in either toolbar layout.
  const scopeNode = scopeFilter && (
    <>
      {scopeFilter}
      {filters && <span className="h-5 w-px shrink-0 bg-border" aria-hidden />}
    </>
  )
  const fill = height === "fill"

  // ── inline 排布下「操作区掉行了吗」（LF 2026-09-07）──────────────────────────
  // 没掉行：操作区贴在筛选项右边（ml-auto）。掉行：它独占一行，要摊开成「创建 / 批量
  // 靠左、图标钮靠右」—— 和三层叠放的操作行一个样。CSS 判断不了"我是不是掉行了"，
  // 只能量：筛选项占了几行、最后一项右缘到容器右缘还剩多少、操作区自然宽度是多少。
  // ResizeObserver 挂在这一行上；结果稳定（掉行 → w-full 仍掉行；不掉 → ml-auto 仍不掉），
  // 不会来回抖。
  const inlineRowRef = React.useRef<HTMLDivElement>(null)
  const inlineActionsRef = React.useRef<HTMLDivElement>(null)
  const [actionsWrapped, setActionsWrapped] = React.useState(false)
  React.useLayoutEffect(() => {
    if (!inlineToolbar) return
    const row = inlineRowRef.current
    const act = inlineActionsRef.current
    if (!row || !act) return
    const measure = () => {
      const rowRect = row.getBoundingClientRect()
      const items = Array.from(row.children).filter((el) => el !== act) as HTMLElement[]
      if (items.length === 0) { setActionsWrapped(false); return }
      const rects = items.map((el) => el.getBoundingClientRect())
      // 「掉行」= 某一项的顶边落到了第一项的**底边**之下。此前比的是顶边差 1px，而作用域
      // 筛选后面那条 h-5 分隔线在 items-center 下顶边天然比 32px 的控件低 6px —— 于是只要
      // 传了 scopeFilter，操作区就被误判成掉行、永远独占一行（LF 2026-09-09 截图）。
      const firstBottom = rects[0].bottom
      const multiRow = rects.some((r) => r.top >= firstBottom - 1)
      const lastRight = Math.max(...rects.map((r) => r.right))
      // The actions group's natural width includes both child groups and the gap between them.
      const groups = Array.from(act.children) as HTMLElement[]
      const need = groups.reduce((w, g) => w + g.getBoundingClientRect().width, 0) + 8 * Math.max(0, groups.length - 1)
      setActionsWrapped(multiRow || lastRight - rowRect.left + (parseFloat(getComputedStyle(row).columnGap) || 0) + need > rowRect.width)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(row)
    return () => ro.disconnect()
  }, [inlineToolbar, hasActionRow])
  const colSpan =
    visibleColumns.length + (selectable ? 1 : 0) + (expandable ? 1 : 0) + (rowActions ? 1 : 0)

  // With no data, show skeleton rows. During a refresh or page change, keep existing rows visible.
  const isInitialLoading = loading && data.length === 0

  // Delay the refresh indicator by 180 ms so short requests do not flash it.
  const [loadingSettled, setLoadingSettled] = React.useState(false)
  React.useEffect(() => {
    if (!loading) {
      setLoadingSettled(false)
      return
    }
    const id = window.setTimeout(() => setLoadingSettled(true), 180)
    return () => window.clearTimeout(id)
  }, [loading])
  /** Refreshing existing rows uses a different state from the initial load. */
  const refreshing = loadingSettled && data.length > 0

  /*
    「视图控制」组：收起筛选 / 列显隐 / 刷新 / 导出 / toolbarRight。
    抽成常量只是为了让上面那段工具栏 JSX 短一些，落点仍然只有一个 —— 工具栏的操作行。
  */
  const viewControls = (
    <>
            {hasFilterArea && showFilterToggle && (
              // 用 outline 而不是 ghost：它和右边那排图标钮是同一组「视图控制」，
              // 一个有框一个没框会让这排看着不齐
              <Button variant="outline" onClick={() => setFiltersOpen((v) => !v)}>
                {filtersOpen ? t("resourceTable.filters.collapse") : t("resourceTable.filters.expand")}
              </Button>
            )}

            {showColumnToggle && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button variant="outline" size="icon" aria-label={t("resourceTable.columns.toggle")}>
                      <Columns3 className="h-4 w-4" />
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="w-44">
                  {/* GroupLabel requires a parent Group to establish its accessible label. */}
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{t("resourceTable.columns.label")}</DropdownMenuLabel>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  {columns.map((c) => (
                    <DropdownMenuCheckboxItem
                      key={c.key}
                      checked={!hidden.has(c.key)}
                      disabled={c.hideable === false}
                      onCheckedChange={(v) => setColumnVisible(c.key, v)}
                    >
                      {c.visibilityLabel ?? (typeof c.title === "string" ? c.title : c.key)}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/* 刷新 + 自动刷新间隔。这段原本内建在这里，抽成 RefreshButton 后
                监控页等场景可以复用同一个 —— 抄一份过去就是两处各自演化的开始。 */}
            {showRefresh && (
              <RefreshButton
                onRefresh={onRefresh}
                loading={loading}
                intervals={refreshIntervals}
              />
            )}

            {/* The page handles export requests, feedback and navigation to exported results. */}
            {onExport && (
              <Button
                variant="outline"
                size="icon"
                aria-label={t("resourceTable.export")}
                disabled={exporting}
                onClick={() => {
                  void onExport()
                }}
              >
                {exporting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
              </Button>
            )}

            {toolbarRight}
    </>
  )

  return (
    <TooltipProvider>
      {/*
        On board surfaces the toolbar sits directly on the page and only the table body has a background.

        ── 为什么是 `data-surface` 而不是布局名 ──────────────────────────
        本包是通用设计系统，不认识消费方有哪些布局。`board` 说的是一个**外观事实**，
        由宿主在合适的时候打上 —— 宿主换布局名、加删布局，本包一行不用动。
        写成 `data-layout=<某个布局名>` 就是把消费方的布局清单焊进设计系统。
      */}
      <div
        className={cn(
          "overflow-hidden rounded-lg bg-card",
          // 铺满：根容器撑满父级并成为竖向 flex 列；工具栏与分页 shrink-0、表体那层 flex-1 滚
          fill && "flex h-full min-h-0 flex-col",
          // Clip overflow on the outer container so the table body remains the scroll owner.
          "[[data-surface=board]_&]:rounded-none",
          "[[data-surface=board]_&]:border-0",
          "[[data-surface=board]_&]:bg-transparent",
          className
        )}
      >
        {/* ══ 卡头 —— 标题 / 摘要 / 说明性插槽；画在工具栏之上，带贯穿分隔线 ══ */}
        {cardTitle != null && (
          /*
            ⚠️ **这一行与 `SectionCard` 的卡头逐字同款**（见 `section-card.tsx` 的 `<header>`）：
            同一页上表格和图表卡并排，卡头长得不一样就立刻看得出是两个东西 —— 间距 `gap-3`、
            内边距 `px-4 py-3`、标题 `h3 text-sm font-medium`、摘要降一档灰且可截断、
            `-my-1` 让行高由**文字**决定而不是由里面塞了什么控件决定。改这里时对着那个文件改。

            **下面紧跟着工具栏时不画分隔线**：工具栏自己是一条灰带（`bg-surface-toolbar`），
            底色一换就已经是分隔；再画一条线就是隔两次，线与灰带上沿挨在一起，读起来是
            「贴住了」（LF 2026-09-11）。同 `SectionCard` 的 `headerDivider` —— 那个口子存在
            的理由就是这个。工具栏整块都不存在时才画线，否则卡头会和表头糊在一起。
          */
          <header
            className={cn(
              "flex items-center gap-3 px-4 py-3",
              !hasToolbarRow && "border-b border-border/60",
              fill && "shrink-0"
            )}
          >
            {titleIcon && <span className="shrink-0 text-muted-foreground">{titleIcon}</span>}
            <h3 className="shrink-0 text-sm font-medium text-foreground">{cardTitle}</h3>
            {titleSummary != null && (
              <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{titleSummary}</p>
            )}
            {titleActions != null && (
              <div className={cn("-my-1 flex items-center gap-2", titleSummary == null && "ml-auto")}>{titleActions}</div>
            )}
          </header>
        )}

        {/* Show a collapsible filter row in stacked mode. Inline filters belong in the actions row. */}
        {hasFilterArea && !inlineToolbar && (
          <div
            // Keep filter controls mounted while hidden so unsubmitted input survives.
            hidden={!filtersOpen}
            // 筛选行与下面的 chip 行、操作行**同属一个工具栏区块**，内部不画分隔线 ——
            // 三条并排的横线会把它切成「三条窄带」，看着碎。分组靠间距，
            // 只有工具栏与表格之间保留一条线。
            className={cn(
              "[&_*:has(>[data-slot=filter-input])]:w-auto flex flex-wrap items-center gap-x-2.5 gap-y-1.5 bg-surface-toolbar px-4 pt-3 pb-3",
              fill && "shrink-0",
              // 板上：工具栏不是"另一块表面"，就长在板上 —— 去底色、左右边距归零
              "[[data-surface=board]_&]:bg-transparent",
              "[[data-surface=board]_&]:px-0",
              "[[data-surface=board]_&]:pt-0"
            )}
          >
            {scopeNode}
            <FilterInputContext.Provider value>{filters}</FilterInputContext.Provider>
          </div>
        )}

        {/* Keep active filter chips visible when the filter controls are collapsed. */}
        {/* 这是「收起筛选」能成立的前提：收起后筛选仍在生效，若不可见，用户过一会
            回来会困惑「列表怎么只有 3 条」。chip 常驻则始终看得见筛的是什么值。
            没有任何筛选时整行消失，不占位。 */}
        {hasChips && !inlineToolbar && (
          <div className={cn("flex flex-wrap items-center gap-2 bg-surface-toolbar px-4 pb-2.5", fill && "shrink-0")}>
            {activeFilters.map((f) => (
              <span
                key={f.key}
                // rounded-md 而不是裸 rounded：本仓的 borderRadius 没有 DEFAULT 档，
                // 裸 `rounded` 会掉回 Tailwind 内置的 0.25rem —— 那是个**不跟 token**
                // 的写死值，主题改圆角它不动。rounded-md = calc(var(--radius) - 2px)。
                className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs"
              >
                <span className="text-muted-foreground">{t("resourceTable.activeFilter.label", { label: f.label })}</span>
                <span className="text-foreground">{f.display}</span>
                {onRemoveFilter && (
                  <button
                    type="button"
                    aria-label={t("resourceTable.activeFilter.remove", { label: f.label })}
                    onClick={() => onRemoveFilter(f.key)}
                    className="text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
            {/* 不用 link 变体：它的 hover 是下划线，与本仓「可点文本悬停用淡底色」
                的规范冲突（见 ValueText 的 HOVER_BASE）。ghost 正好是底色反馈。 */}
            {onClearFilters && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-xs text-primary"
                onClick={onClearFilters}
              >
                {t("shared.clearAll")}
              </Button>
            )}
          </div>
        )}

        {/* Toolbar actions */}
        {hasActionRow && (
          <div
            ref={inlineRowRef}
            data-slot="resource-table-toolbar"
            className={cn(
              'flex flex-wrap items-center border-b border-border bg-surface-toolbar px-4 pt-3 pb-3',
              fill && 'shrink-0',
              inlineToolbar ? '[&_*:has(>[data-slot=filter-input])]:w-auto gap-x-2.5 gap-y-1.5' : 'gap-2',
              '[[data-surface=board]_&]:border-b-0',
              '[[data-surface=board]_&]:bg-transparent',
              '[[data-surface=board]_&]:px-0',
              '[[data-surface=board]_&]:pt-0'
            )}
          >
          {/* Scope and filter controls precede actions in the inline layout. */}
          {inlineToolbar && scopeNode}
          {inlineToolbar && <FilterInputContext.Provider value>{filters}</FilterInputContext.Provider>}
          {inlineToolbar && hasChips && onClearFilters && (
            <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs text-primary" onClick={onClearFilters}>
              {t("shared.clearAll")}
            </Button>
          )}
          {/* 右侧操作区：创建 + 批量 + 图标钮。
              stacked 下这两层都是 display: contents，直接参与父级 flex（DOM 结构与此前等价）；
              inline 下合成**一个** `ml-auto` 块 —— 筛选项放不下换行时，这整块掉到最后一行仍靠右
              （LF 2026-09-07：两组分开各掉各的会左对齐、错开两行）。 */}
          <div
            ref={inlineActionsRef}
            className={cn(
              !inlineToolbar && 'contents',
              inlineToolbar && !actionsWrapped && 'ml-auto flex items-center gap-2',
              inlineToolbar && actionsWrapped && 'flex w-full flex-wrap items-center justify-end gap-2'
            )}
          >
          <div className={cn(inlineToolbar ? 'flex flex-wrap items-center justify-end gap-2' : 'contents')}>
          {toolbarLeft}

          {/* ══ 批量动作：常驻在创建按钮旁边 ══
              三个选择都是有意的：

              **常驻**而不是勾选后才出现 —— 出现/消失会让工具栏在勾第一行时整体跳一下，
              而且用户在勾之前根本不知道这张表支持哪些批量动作。常驻等于把能力摆明。

              **平铺**而不是收进一个「批量操作」按钮 + 浮层 —— 藏一层等于多两次点击，
              而且勾完行眼睛还在表格上，动作却跑进浮层，勾选和执行被拆成两个场景。

              **紧挨 toolbarLeft** 而不是另起一条操作条 —— 勾完就在同一行点，视线不用移。

              未选中时置灰，数量直接标在按钮上（不另摆「已选 N 项」——
              同一个数字在一屏里出现两次，用户会去想这俩是不是不同的东西）。 */}
          {selectable && batchActions && batchActions.length > 0 && (
            <>
              {/* 竖线把「新建」和「对选中项做什么」分开 —— 两者作用对象不同：
                  一个作用于列表，一个作用于选中项。挨着放但要看得出是两组。 */}
              <span className="mx-1 h-5 w-px bg-border" aria-hidden />
              {batchActions.map((a) => {
                // Count eligible rows and collect the reasons for skipped rows.
                const judged = selectedRows.map((r) => a.applicableTo?.(r) ?? true)
                const okRows = selectedRows.filter((_, i) => judged[i] === true)
                const skipped = selectedRows.length - okRows.length
                // Display the first nonempty reason for a skipped row.
                const reason = judged.find((j) => typeof j === "string") as string | undefined
                const empty = selectedRows.length === 0
                const none = okRows.length === 0
                const btn = (
                  // 默认 size（h-8）：工具栏按钮与同一条线上的 Input / FilterSelect 同高同字号
                  // （PATTERNS §5 尺寸表：按钮 / 输入框 32px）。此前的 `sm` 是三层叠放时代
                  // 「操作行想轻一档」的例外，单行形态把两组放到一条基线上就露馅（LF 2026-09-06）
                  <Button
                    variant="outline"
                    disabled={none || running === a.key}
                    className={cn(a.danger && !none && "text-destructive")}
                    onClick={() =>
                      a.danger ? setConfirm({ action: a, rows: okRows }) : run(a, okRows)
                    }
                  >
                    {running === a.key ? <Loader2 className="animate-spin" /> : a.icon}
                    {a.label}
                    {/* Display the number of eligible rows across all selected pages; skipped rows are excluded. */}
                    {!none && (
                      <Badge variant="secondary" className="ml-1">
                        {okRows.length}
                      </Badge>
                    )}
                  </Button>
                )
                // Wrap disabled buttons in a tooltip trigger so the reason remains accessible.
                if (!none && skipped === 0) return <React.Fragment key={a.key}>{btn}</React.Fragment>
                return (
                  <Tooltip key={a.key}>
                    <TooltipTrigger
                      render={<span className={cn("inline-flex", none && "cursor-not-allowed")} />}
                    >
                      {btn}
                    </TooltipTrigger>
                    <TooltipContent>
                      {empty
                        ? t("resourceTable.batch.selectFirst")
                        : none
                          ? t("resourceTable.batch.noneApplicable", { n: selectedRows.length }) + (reason ? t("resourceTable.batch.reason", { reason }) : "")
                          : t("resourceTable.batch.willSkip", { n: skipped }) + (reason ? t("resourceTable.batch.reason", { reason }) : "")}
                    </TooltipContent>
                  </Tooltip>
                )
              })}
            </>
          )}

          </div>
          <div className={cn('flex items-center gap-2', !inlineToolbar && 'ml-auto')}>
            {viewControls}
          </div>
          </div>
          </div>
        )}

        {/* Refresh indicator for existing data */}
        <div className="relative h-0">
          {refreshing && (
            <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-primary/20">
              <div className="h-full w-1/3 animate-loading-slide bg-primary" />
            </div>
          )}
        </div>

        {/* Table body */}
        {/* Keep existing rows readable during a refresh, disable pointer interaction, and delay the progress indicator to avoid flashing on short requests. */}
        {/* Isolate the table's sticky layers so their z-index cannot overlap portaled popups. */}
        <div className={cn("isolate", fill && "flex min-h-0 flex-1 flex-col")}>
          {/* ── table-layout: fixed + colgroup ────────────────────────────
              固定列的粘性偏移是按**声明宽度**累加算出来的（左固定列的 left =
              它前面各列宽度之和）。而默认的 `table-layout: auto` 下，width 只是
              个建议值 —— 浏览器按内容实际排版，内容宽的列会被撑开。
              一旦实际宽度 > 声明宽度，算出来的偏移就偏小，固定列会钉进前一列
              内部：既盖住前一列的尾巴，滚动时又像在往左漂。

              所以宽度必须是**权威的**：colgroup 声明 + fixed 布局，浏览器严格照办。
              代价是没声明宽度的列拿兜底值，而不是按内容自适应。

              ── 富余宽度只进数据列 ──────────────────────────────────────────
              表格是 w-full（容器多宽它多宽）。若每列都写显式 width，容器宽于声明
              总宽时，fixed 布局会把富余按比例摊进每一列 —— 勾选列 50 → ~95、
              操作列 132 → ~250，内容左锚、右侧大片空白。所以 colgroup 里数据列只在
              声明了 width 时才写死；没声明的列不写，让浏览器把富余分给它。
              容器比 minWidth 还窄时：表格压到 minWidth 出横向滚动，此时未声明列
              在 colgroup 没有宽可拿，fixed 布局按 DEFAULT_COL_WIDTH=140 均分余量
              （widthOf 的兜底只在这条路径上生效）。minWidth 本身只给未声明列计
              MIN_AUTO_COL_WIDTH=80 的可读下限，不再按 140 满额累计 —— 否则列数
              稍多就被虚构下限顶出滚动条（见 tableMinWidth 注释）。 */}
          <Table
            containerRef={scrollRef}
            // The scroll container supplies the left and right overflow flags used by pinned-cell shadows.
            containerClassName={cn(
              "group/scroll",
              // Let short tables shrink so the horizontal scrollbar stays next to the last row.
              fill && "min-h-0 shrink overflow-auto",
              // 不加上外边距：工具栏最后一行本来就带 `pb-3`，再补一段就成了两倍间距。
              // （初版加了 `mt-3`，实测下来工具栏与表格离得太开，LF 反馈）
              //
              // ⚠️ **这里不能加 `overflow-hidden`**（初版加了，为的是裁圆角）—— 它盖掉
              // `Table` 基类的 `overflow-x-auto`，宽表从此横向滚不动（LF 2026-09-06 抓到）。
              // 圆角裁剪不需要它：`overflow-x-auto` 已让另一轴按 auto 计算，圆角照样裁。
              "[[data-surface=board]_&]:rounded-lg",
              "[[data-surface=board]_&]:bg-card",
              "[&_tbody_tr:last-child>td]:border-b-0",
              SCROLLBAR
            )}
            aria-busy={refreshing || undefined}
            style={{ tableLayout: "fixed", minWidth: sp(tableMinWidth) }}
            className={cn(refreshing && "pointer-events-none cursor-wait opacity-60")}
          >
            <colgroup>
              {selectable && <col style={{ width: sp(SELECT_COL_WIDTH) }} />}
              {expandable && <col style={{ width: sp(EXPAND_COL_WIDTH) }} />}
              {visibleColumns.map((c) => (
                <col key={c.key} style={c.width ? { width: sp(c.width) } : undefined} />
              ))}
              {rowActions && <col style={{ width: sp(actionsColWidth) }} />}
            </colgroup>
            {/* In fill mode the sticky header sits above pinned body cells within the table's stacking context. */}
            <TableHeader className={cn(fill && "sticky top-0 z-3")}>
              {/* Sticky header cells inherit the row's opaque background. */}
              <TableRow className="bg-card hover:bg-card">
                {selectable && (
                  <TableHead
                    style={{ width: sp(SELECT_COL_WIDTH), position: "sticky", left: 0, zIndex: 2 }}
                    className={cn(
                      STICKY_CELL,
                      // Draw the shadow only on the last left-pinned cell: a data column, the expand control or the selection
                      // control.
                      !hasLeftFixed && !expandable && STICKY_EDGE_LEFT
                    )}
                  >
                    <Checkbox
                      checked={pageAllSelected}
                      indeterminate={!pageAllSelected && pageSomeSelected}
                      disabled={selectablePageRows.length === 0}
                      onCheckedChange={(v) => toggleAllOnPage(v === true)}
                      aria-label={t("resourceTable.selectPage")}
                    />
                  </TableHead>
                )}
                {expandable && (
                  <TableHead
                    style={{
                      width: sp(EXPAND_COL_WIDTH),
                      position: "sticky",
                      left: sp(selectable ? SELECT_COL_WIDTH : 0),
                      zIndex: 2,
                    }}
                    className={cn(STICKY_CELL, !hasLeftFixed && STICKY_EDGE_LEFT)}
                  >
                    {/*
                      **空着，没有「全部展开」总开关**（LF 2026-09-09 实看否掉）。
                      展开是**逐行**的动作：读者要看的是某一行的内情，一次把整页摊开
                      得到的是一屏没人读的面板 + 一个要再点一次收回去的烂摊子。
                      而那个箭头摆在表头上还有第二重坏处 —— 它和下面每一行的箭头长得
                      一模一样、位置在同一列，读起来像「第一行」而不是「所有行」。
                    */}
                  </TableHead>
                )}
                {visibleColumns.map((c) => {
                  const sKey = c.sortKey ?? c.key
                  const active = sort?.key === sKey
                  const st = sticky.get(c.key)
                  return (
                    <TableHead
                      key={c.key}
                      style={{ ...(c.width ? { width: sp(c.width) } : null), ...st?.style }}
                      // aria-sort announces the current sort order to screen readers.
                      aria-sort={active ? (sort!.order === "asc" ? "ascending" : "descending") : undefined}
                      className={cn(
                        c.align === "right" && "text-right",
                        c.align === "center" && "text-center",
                        st && STICKY_CELL,
                        st?.edge === "left" && STICKY_EDGE_LEFT,
                        st?.edge === "right" && STICKY_EDGE_RIGHT
                      )}
                    >
                      {c.sortable ? (
                        <button
                          type="button"
                          onClick={() => toggleSort(c)}
                          className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                        >
                          {c.title}
                          {/* 未排序：↑↓（LF 2026-09-09 定），与激活态的单箭头同一族，不再用 ⌃⌄ */}
                          {!active && <ArrowUpDown className="h-3.5 w-3.5 opacity-40" />}
                          {active && sort!.order === "asc" && <ArrowUp className="h-3.5 w-3.5" />}
                          {active && sort!.order === "desc" && <ArrowDown className="h-3.5 w-3.5" />}
                        </button>
                      ) : (
                        c.title
                      )}
                    </TableHead>
                  )
                })}
                {rowActions && (
                  <TableHead
                    style={{
                      width: sp(actionsColWidth),
                      ...(actionsFixed === "right"
                        ? { position: "sticky", right: 0, zIndex: 2 }
                        : null),
                    }}
                    className={cn(
                      actionsAlign === "right" && "text-right",
                      actionsAlign === "center" && "text-center",
                      actionsFixed === "right" && cn(STICKY_CELL, STICKY_EDGE_RIGHT)
                    )}
                  >
                    {t("resourceTable.actions")}
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>

            <TableBody>
              {/* Match skeleton cells to visible columns to preserve the layout on initial load. */}
              {isInitialLoading &&
                Array.from({ length: 5 }, (_, i) => (
                  <TableRow key={`sk-${i}`}>
                    {Array.from({ length: colSpan }, (_, j) => (
                      <TableCell key={j}>
                        <Skeleton className="h-4 w-full" />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}

              {/* Use separate states for load failure, an empty dataset and no filter matches. */}
              {!isInitialLoading && error && (
                <TableRow>
                  <TableCell colSpan={colSpan} className={cn("px-0", emptySize === "compact" ? "py-6" : "py-14")}>
                    {/* Anchor the status to the visible scroll width. A cell spanning all columns can be wider than the viewport. */}
                    <div className="sticky left-0" style={{ width: viewWidth ? `${viewWidth}px` : "100%" }}>
                    <Empty className={emptySize === "compact" ? "gap-3 p-0 md:p-0" : undefined}>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <TriangleAlert className="text-destructive" />
                        </EmptyMedia>
                        <EmptyTitle>{t("shared.loadFailed")}</EmptyTitle>
                        <EmptyDescription>
                          {typeof error === "string" ? error : error.message}
                        </EmptyDescription>
                      </EmptyHeader>
                      {onRetry && (
                        <EmptyContent>
                          <Button onClick={onRetry}>{t("shared.retry")}</Button>
                        </EmptyContent>
                      )}
                    </Empty>
                    </div>
                  </TableCell>
                </TableRow>
              )}

              {!isInitialLoading && !error && pageRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={colSpan} className={cn("px-0", emptySize === "compact" ? "py-6" : "py-14")}>
                    {/* Center the empty state within the visible width of the scroll container. */}
                    <div className="sticky left-0" style={{ width: viewWidth ? `${viewWidth}px` : "100%" }}>
                    {hasChips ? (
                      // When filters exclude every row, offer to clear them.
                      <Empty className={emptySize === "compact" ? "gap-3 p-0 md:p-0" : undefined}>
                        <EmptyHeader>
                          <EmptyMedia variant="icon">
                            <SearchX />
                          </EmptyMedia>
                          <EmptyTitle>{t("resourceTable.noMatch.title")}</EmptyTitle>
                          <EmptyDescription>{t("resourceTable.noMatch.description")}</EmptyDescription>
                        </EmptyHeader>
                        {onClearFilters && (
                          <EmptyContent>
                            <Button variant="outline" onClick={onClearFilters}>
                              {t("resourceTable.noMatch.clear")}
                            </Button>
                          </EmptyContent>
                        )}
                      </Empty>
                    ) : (
                      <Empty className={emptySize === "compact" ? "gap-3 p-0 md:p-0" : undefined}>
                        <EmptyHeader>
                          <EmptyMedia variant="icon">
                            <Inbox />
                          </EmptyMedia>
                          <EmptyTitle>{emptyTitleText}</EmptyTitle>
                          {emptyDescription && (
                            <EmptyDescription>{emptyDescription}</EmptyDescription>
                          )}
                        </EmptyHeader>
                        {emptyAction && <EmptyContent>{emptyAction}</EmptyContent>}
                      </Empty>
                    )}
                    </div>
                  </TableCell>
                </TableRow>
              )}

              {!isInitialLoading &&
                !error &&
                pageRows.map((row, i) => {
                  const k = keyOf(row)
                  const isSel = selected.has(k)
                  const canExpand = expandable && expandable.rowExpandable?.(row) !== false
                  const isOpen = expandedSet.has(k)
                  const actions =
                    typeof rowActions === "function" ? rowActions(row) : rowActions
                  const canActivateRow = isRowActivationEnabled(
                    row,
                    onRowClick,
                    isRowActivatable
                  )
                  return (
                    <React.Fragment key={k}>
                    <TableRow
                      data-selected={isSel || undefined}
                      data-expanded={isOpen || undefined}
                      onClick={
                        canActivateRow && onRowClick
                          ? (event) => {
                              if (shouldActivateRowFromPointer(event.target, event.currentTarget)) {
                                onRowClick(row)
                              }
                            }
                          : undefined
                      }
                      onKeyDown={
                        canActivateRow && onRowClick
                          ? (event) => activateRowFromKeyboard(event, row, onRowClick)
                          : undefined
                      }
                      tabIndex={canActivateRow ? 0 : undefined}
                      aria-keyshortcuts={canActivateRow ? "Enter Space" : undefined}
                      className={cn(
                        "group/row",
                        ROW_BG,
                        canActivateRow &&
                          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      )}
                    >
                      {selectable && (
                        <TableCell
                          style={{ position: "sticky", left: 0, zIndex: 2 }}
                          className={cn(
                            STICKY_CELL,
                            !hasLeftFixed && !expandable && STICKY_EDGE_LEFT
                          )}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Checkbox
                            checked={isSel}
                            disabled={isRowSelectable?.(row) === false}
                            onCheckedChange={(v) => handleRowCheck(row, i, v === true, false)}
                            // Handle Shift-click here because onCheckedChange does not receive modifier keys.
                            onClick={(e: React.MouseEvent) => {
                              if (e.shiftKey) {
                                e.preventDefault()
                                handleRowCheck(row, i, !isSel, true)
                              }
                            }}
                            aria-label={t("resourceTable.selectRow", { key: k })}
                          />
                        </TableCell>
                      )}
                      {expandable && (
                        <TableCell
                          style={{
                            position: "sticky",
                            left: sp(selectable ? SELECT_COL_WIDTH : 0),
                            zIndex: 2,
                          }}
                          className={cn(STICKY_CELL, !hasLeftFixed && STICKY_EDGE_LEFT)}
                          // Expanding a row must not trigger the row's navigation action.
                          onClick={(e) => e.stopPropagation()}
                        >
                          {canExpand && (
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              aria-label={isOpen ? t("resourceTable.row.collapse", { key: k }) : t("resourceTable.row.expand", { key: k })}
                              className={EXPAND_BTN}
                              onClick={() => toggleExpand(k)}
                            >
                              <ChevronRight
                                strokeWidth={2.5}
                                className={cn(EXPAND_ICON, isOpen && "rotate-90")}
                              />
                            </button>
                          )}
                        </TableCell>
                      )}
                      {visibleColumns.map((c) => {
                        const st = sticky.get(c.key)
                        return (
                          <TableCell
                            key={c.key}
                            style={st?.style}
                            className={cn(
                              c.align === "right" && "text-right",
                              c.align === "center" && "text-center",
                              st && STICKY_CELL,
                              st?.edge === "left" && STICKY_EDGE_LEFT,
                              st?.edge === "right" && STICKY_EDGE_RIGHT
                            )}
                          >
                            {/*
                              居中把这一层做成 flex 容器，**不是**给直接子元素 mx-auto：
                              后者只对块级子元素有效，页面多包一层 <span>（比如挂 title 放
                              故障原因）就静默失效——inline 元素不吃 mx-auto / w-fit，里面的
                              StatusIndicator（根节点是 flex）照样撑满、内容靠左。
                              `text-center` 也救不了：它只管行内内容，管不到块级 flex 盒子。
                              （LF 2026-09-09 定状态 / 标记列居中；2026-09-15 修包一层就失效）
                            */}
                            <div
                              className={cn(CELL_INNER, c.align === "center" && "flex justify-center [&>*]:min-w-0")}
                              onMouseEnter={overflowTitle}
                            >
                              {c.render ? c.render(row, i) : (row[c.key] as React.ReactNode)}
                            </div>
                          </TableCell>
                        )
                      })}
                      {rowActions && (
                        <TableCell
                          style={
                            actionsFixed === "right"
                              ? { position: "sticky", right: 0, zIndex: 2 }
                              : undefined
                          }
                          className={cn(
                            actionsFixed === "right" && cn(STICKY_CELL, STICKY_EDGE_RIGHT)
                          )}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <RowActionCell row={row} actions={actions ?? []} align={actionsAlign} />
                        </TableCell>
                      )}
                    </TableRow>

                    {/* Unmount collapsed panels so charts stop animating and observing resizes. */}
                    {expandable && isOpen && canExpand && (
                      <TableRow
                        data-expanded=""
                        // Expanded panels do not use the data row's hover state.
                        className={cn(ROW_BG, "hover:bg-inherit")}
                      >
                        <TableCell colSpan={colSpan} className="p-0">
                          {/* Keep expanded content aligned to the visible scroll area as columns move horizontally. */}
                          <div
                            className="sticky left-0"
                            style={{ width: viewWidth ? `${viewWidth}px` : "100%" }}
                          >
                            {/*
                              ── 面板不加任何装饰（LF 2026-09-15 定）────────────────────
                              历经三版：`bg-muted` 灰底 → 左竖线 `border-l-2 border-primary/30`
                              → 现在什么都不加。理由是面板里装的通常是一张**从属表**，它该读成
                              上一行的延续，而不是「一块别的东西」：底色、竖线、左内边距都在
                              反着说，还把子表往右推、与外表的列对不齐。

                                · **四边都不留内边距**：子表用的是同一个 `Table`，单元格自带
                                  px-2 与行高，零内边距下它的行就是外表行的延续 —— 逐列对齐、
                                  行距一致（配额管理那页即按此对齐）。上下留白会把这一组切成
                                  「一行 + 一块附属物」，正是要避免的读法。
                                · 上下都不画线：行自己的下边框已经在那儿，再加就是粗缝。

                              ── 底色：两个 token 拼出**两边都是 2.2%** 的一跳（LF 2026-09-15）──
                              曾经用过 `muted`，被判太重（浅色下离 card 3.0%，在白表格中间
                              横出一条明显的色带）。目标是那一跳的四成左右：看得出「这一段是一组」，
                              又不抢行里的字。

                              但**没有哪个单 token 在两种模式下都给得出这个量**（实测与 card 的差）：

                                surface-section   浅 2.2%  暗 0.1%  ← 暗色下等于没有底色
                                surface-toolbar   浅 1.2%  暗 2.2%
                                muted             浅 3.0%  暗 6.4%
                                surface-page      浅 3.3%  暗 3.5%

                              所以浅色取 section、暗色取 toolbar —— 两边都落在 2.2%，
                              **视觉上是同一跳**。这不是拿 hex 绕 token，是这把尺子在暗色端缺一档
                              （PATTERNS §「层次」对 surface-section 的暗色警告说的就是这件事）。
                              要调深浅别改透明度，在这四个里换。

                              ⚠️ **面板里的卡片要自带描边**：白卡片在这层底色上浮不出来；
                              非表格内容（属性行这类）自己给内边距。
                              **页面不要自己画外壳**（底色 / 边框 / 竖线一律由这里给）。
                            */}
                            <div className="bg-surface-section dark:bg-surface-toolbar">
                              {expandable.render(row)}
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                    </React.Fragment>
                  )
                })}
            </TableBody>
          </Table>
        </div>

        {/* ══ 分页 ══ */}
        {pagination && total > 0 && (
          <div
            data-slot="resource-table-pagination"
            className={cn(
              'flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-4',
              // 铺满：分页钉在底部（根容器是 flex 列，它是最后一个 shrink-0 子项）
              fill && 'shrink-0',
              // 板上没有分隔线，与表体的距离靠留白：上方固定 20px（LF 2026-09-07），
              // 下方不留 —— 页面的 p-4 已经出了底部那一段
              '[[data-surface=board]_&]:pt-5',
              '[[data-surface=board]_&]:pb-0',
              '[[data-surface=board]_&]:px-0'
            )}
          >
            {/* 左：**数据的规模**（一共多少、怎么分块、选了几个）
                右：**导航**（翻到第几页）

                每页条数原来贴在翻页器左边 —— 一个带边框的方块紧挨着无边框的页码，
                读起来像翻页器的一部分，但它其实回答的是「怎么分块」不是「翻到哪」。
                挪到左边与「共 N 条」同组之后，中间那片空白也被填上了。 */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs tabular-nums text-muted-foreground/70">
              <span>{t("resourceTable.pagination.total", { n: total })}</span>
              {/* 分页和每页条数在刷新期间也要禁 —— 它们在表格外面，pointer-events-none
                  管不到。放着不禁的话连点翻页会发出多个请求，回来顺序不定，
                  表格可能显示的是**上一页**的数据（竞态）。 */}
              <DataSelect
                  // min-w-[120px] 是 DataSelect 的默认下限，这里覆写掉：
                  // 「10 条/页」只有五个字符，120px 会让它左边空一大块
                  className="!min-w-0 w-24 py-1 text-xs text-muted-foreground/70 data-[size=default]:h-7 [&_svg]:size-3.5"
                  options={pageSizeOptions.map((s) => ({ value: String(s), label: t("resourceTable.pagination.pageSize", { n: s }) }))}
                  value={String(pageSize)}
                  disabled={refreshing}
                  onValueChange={(v) => setSize(Number(v))}
                />
              {/* 这里不再重复选中状态：选中数量已经标在工具栏的批量动作按钮上。
                  同一个数字在一屏里出现两处，用户会去想"这俩是不是不同的东西"。 */}
            </div>
            <Pager
              page={page}
              pageSize={pageSize}
              total={total}
              disabled={refreshing}
              onChange={setPage}
            />
          </div>
        )}
      </div>

      {/* 危险动作的确认：列出全部将要操作的对象。
          这是原来那个预览抽屉唯一不可替代的部分 —— 跨页勾选之后，
          「我到底选了哪些」在主列表上已经核对不了了（选中的行分散在多页）。 */}
      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={t("resourceTable.batch.confirmTitle", { action: confirm.action.label, n: confirm.rows.length })}
          description={t("resourceTable.batch.confirmDescription")}
          action={confirm.action.label}
          tone="destructive"
          items={confirm.rows.map((r) => keyOf(r))}
          // Batch actions opt in to typed confirmation through requireTypeConfirm.
          confirm={!!confirm.action.requireTypeConfirm}
          loading={running === confirm.action.key}
          onConfirm={async () => {
            const { action, rows } = confirm
            setConfirm(null)
            await run(action, rows)
          }}
        />
      )}
    </TooltipProvider>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// 行操作单元格
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 展示规则：
 *
 *   ≤ 2 个  →  全部内联平铺
 *   > 2 个  →  第一个内联（通常是最高频的「详情」），其余收进 ⋯
 *
 * 为什么不全折进 ⋯：最高频那个动作值得省一次点击。
 * 为什么不全平铺：动作一多，操作列会把表格挤窄，而且各行动作数不一时列宽会跳。
 *
 * 内联按钮用 link 形态而不是 outline —— 一行里并排两三个带框按钮，视觉重量
 * 会盖过数据本身；这一列是次要动作区，不该抢戏。
 */
function RowActionCell<T>({
  row,
  actions,
  align = "left",
}: {
  row: T
  actions: RowAction<T>[]
  align?: "left" | "center" | "right"
}) {
  const t = useUiT()
  // Assign a stable ID prefix per row before early returns so each disabled reason can be referenced
  // accessibly.
  const reasonUid = React.useId().replace(/:/g, "")

  if (actions.length === 0) return null

  const inline = actions.length <= 2 ? actions : actions.slice(0, 1)
  const folded = actions.length <= 2 ? [] : actions.slice(1)

  const renderInline = (a: RowAction<T>) => {
    const d = a.disabled?.(row)
    const btn = (
      <Button
        key={a.key}
        // ghost 而非 link：link 的 hover 是下划线，本仓规范是淡底色
        variant="ghost"
        size="sm"
        disabled={!!d}
        className={cn(
          // 行操作走「辅助」档 xs（12px）+ 字重 500（LF 2026-09-09 定）：比一行 14px 的数据小一号，
          // 字重与 Button 基类一致。
          "h-7 px-1.5 text-xs font-medium",
          // 悬停只让颜色**变浅一点**，不变黑、不铺底（LF 2026-09-09 对着 console-ui 老版定）：
          // ghost 基类的「灰底 + 正文色」在一列全是同一个词的操作列里太重，而且默认主题下
          // 主色本就近黑，「变黑」等于没反馈。压 tailwind-merge 同组覆盖 ghost 的 hover。
          "enabled:hover:bg-transparent",
          a.danger
            ? "text-destructive enabled:hover:text-destructive/70"
            : "text-primary enabled:hover:text-primary/70"
        )}
        onClick={() => a.onClick(row)}
      >
        {a.icon}
        {a.label}
      </Button>
    )
    // Show the reason an action is disabled.
    if (typeof d !== "string") return btn
    return (
      <Tooltip key={a.key}>
        {/* Disabled buttons do not receive pointer events; the wrapper triggers the tooltip. */}
        <TooltipTrigger render={<span className="inline-flex cursor-not-allowed">{btn}</span>} />
        <TooltipContent>{d}</TooltipContent>
      </Tooltip>
    )
  }

  return (
    <div
      // The actions-width measurement locates this element by data-slot.
      data-slot="row-actions"
      className={cn(
        "flex w-max items-center gap-0.5 whitespace-nowrap",
        align === "left" && "justify-start",
        align === "center" && "justify-center",
        align === "right" && "ml-auto justify-end"
      )}
    >
      {inline.map(renderInline)}
      {folded.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="ghost" size="icon-sm" aria-label={t("shared.moreActions")}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="min-w-36">
            {folded.map((a) => {
              const d = a.disabled?.(row)
              const reason = typeof d === "string" && d ? d : undefined
              const reasonId = `${reasonUid}-${a.key}-reason`
              return (
                // 禁用原因**不占一行**：菜单项本来是一行一个动作，多出来的小字会把整个
                // 菜单撑高、也让"能点的"和"不能点的"看起来不是同一类东西。置灰本身已经
                // 说明"现在不能做"，原因走 `title`，悬停可见 —— 这是规范里「置灰必须给
                // 原因」在**菜单内**的落法（菜单项里挂 Tooltip 会和菜单自己的浮层打架，
                // 所以用原生 title）。
                //
                // title 必须挂在**外层 span**：项一旦 disabled 就带
                // data-disabled:pointer-events-none，挂在它自己身上收不到 hover，理由永远
                // 弹不出来；pointer-events 只作用在项本身，外面这层照常接事件。
                // role="none" 是必需的 —— menu 与 menuitem 之间插了一层普通元素，读屏就
                // 数不清「第几项／共几项」。
                <span
                  key={a.key}
                  role="none"
                  title={reason}
                  className={cn("block", d && "cursor-not-allowed")}
                >
                  <DropdownMenuItem
                    disabled={!!d}
                    variant={a.danger ? "destructive" : undefined}
                    // 折进 ⋯ 的动作与平铺的同一档：12px、字重 500（LF 2026-09-09）。
                    // 悬停 / 键盘高亮时文字染主色（console-ui 老版的手感，LF 2026-09-09 指出）：
                    // 默认中性主题下它就是近黑，与底色一起表达「这一项被选中了」；
                    // 彩色主题下变成主色，与侧栏 / 顶栏的选中态同一套。危险项仍保持红。
                    // 行高与左右留白放到 py-1.5 px-2.5 —— 上游的 py-1 px-1.5 是给带图标的
                    // 紧凑菜单定的，纯文字动作项一行 24px 太挤，指针容易滑到相邻项。
                    // 文字直接当子节点、不套 span：基类 `focus:**:text-accent-foreground` 会把
                    // 所有后代元素压回 accent 色，文本节点不受它管。
                    className="px-2.5 py-1.5 text-xs font-medium whitespace-nowrap not-data-[variant=destructive]:focus:text-primary"
                    // title 只服务鼠标：外层 span 带 role="none"，已从无障碍树摘掉，
                    // 它的 title 不会被朗读。读屏那一半靠 aria-describedby 指到下面的
                    // sr-only 文本 —— 否则「置灰必须给原因」只对鼠标用户成立
                    //（freeland#166）。
                    aria-describedby={reason ? reasonId : undefined}
                    onClick={() => a.onClick(row)}
                  >
                    {a.icon}
                    {a.label}
                  </DropdownMenuItem>
                  {/* role="none" keeps the referenced descendants in the accessibility tree. */}
                  {reason && (
                    <span id={reasonId} className="sr-only">
                      {reason}
                    </span>
                  )}
                </span>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// 分页器 —— 基于 shadcn Pagination
// ─────────────────────────────────────────────────────────────────────────────

function Pager({
  page,
  pageSize,
  total,
  disabled,
  onChange,
}: {
  page: number
  pageSize: number
  total: number
  disabled?: boolean
  onChange: (p: number) => void
}) {
  const t = useUiT()
  const last = Math.max(1, Math.ceil(total / pageSize))
  // Show the first and last pages plus the current page and its neighbors, with ellipses across gaps.
  const nums = React.useMemo(() => {
    const out: (number | "…")[] = []
    const push = (n: number) => out.push(n)
    const window = new Set([1, last, page - 1, page, page + 1].filter((n) => n >= 1 && n <= last))
    let prev = 0
    for (const n of [...window].sort((a, b) => a - b)) {
      if (prev && n - prev > 1) out.push("…")
      push(n)
      prev = n
    }
    return out
  }, [page, last])

  return (
    <Pagination className={cn("ml-auto mr-0 w-auto max-w-full tabular-nums", disabled && "pointer-events-none opacity-50")}>
      <PaginationContent className="flex-wrap justify-end gap-1">
        <PaginationItem>
          <PaginationLink
            aria-label={t("shared.prevPage")}
            title={t("shared.prevPage")}
            aria-disabled={disabled || page <= 1}
            className={cn((disabled || page <= 1) && "pointer-events-none opacity-50")}
            onClick={(e) => {
              e.preventDefault()
              if (!disabled && page > 1) onChange(page - 1)
            }}
          >
            <ChevronLeft aria-hidden className="size-4" />
          </PaginationLink>
        </PaginationItem>
        {nums.map((n, i) =>
          n === "…" ? (
            <PaginationItem key={`e-${i}`}>
              <PaginationEllipsis />
            </PaginationItem>
          ) : (
            <PaginationItem key={n}>
              <PaginationLink
                isActive={n === page}
                aria-disabled={disabled}
                onClick={(e) => {
                  e.preventDefault()
                  if (!disabled) onChange(n)
                }}
              >
                {n}
              </PaginationLink>
            </PaginationItem>
          )
        )}
        <PaginationItem>
          <PaginationLink
            aria-label={t("shared.nextPage")}
            title={t("shared.nextPage")}
            aria-disabled={disabled || page >= last}
            className={cn((disabled || page >= last) && "pointer-events-none opacity-50")}
            onClick={(e) => {
              e.preventDefault()
              if (!disabled && page < last) onChange(page + 1)
            }}
          >
            <ChevronRight aria-hidden className="size-4" />
          </PaginationLink>
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  )
}
