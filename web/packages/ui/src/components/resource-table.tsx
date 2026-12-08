"use client"

// Callers fetch and filter rows in both modes and own any URL synchronization.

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

export interface ResourceColumn<T> {
  key: string
  title: React.ReactNode
  /** Text for the column picker when the header is a React node. */
  visibilityLabel?: string
  /** Defaults to row[key]. Custom renderers with nested layouts handle their own text truncation. */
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
  /** Expand temporarily on mouse hover while keeping the toggle button for keyboard and touch users. */
  trigger?: "hover"
  /** Return false to leave the expand-control cell empty for this row. */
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
  /** Render expanded content in a separate row spanning the visible columns. */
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
  /** Use the built-in card heading for an embedded table. A standalone list can use its page banner. */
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

/** Compare numbers numerically and other values with localeCompare. */
function defaultCompare(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0
  if (a == null) return -1
  if (b == null) return 1
  if (typeof a === "number" && typeof b === "number") return a - b
  return String(a).localeCompare(String(b), "zh-Hans-CN")
}

/** Keep the selection cells and the first pinned column's offset at the same width. */
const SELECT_COL_WIDTH = 40

/** The expand cell's width also contributes to the first pinned column's offset. */
const EXPAND_COL_WIDTH = 44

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
      // Include cell padding (px-3 last:pr-4) and clearance from the pinned column divider.
      setWidth(max > 0 ? Math.ceil(max) + 32 : 0)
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
  /** Pinned data columns start after the selection and expansion controls. */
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

const EXPAND_BTN = cn(
  "flex size-7 items-center justify-center rounded-md",
  "text-muted-foreground/60 transition-colors",
  "group-hover/row:text-muted-foreground",
  "hover:bg-foreground/[0.06] hover:text-foreground",
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
)

/** Size of the expand chevron in pixels. */
const EXPAND_ICON = "size-3.5 transition-transform duration-150 ease-out"
const EXPAND_HOVER_DELAY = 500
const EXPAND_HOVER_CLOSE_DELAY = 180
const EXPAND_PANEL_MOTION = "grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-350 ease-[cubic-bezier(0.2,0,0.2,1)] starting:grid-rows-[0fr] starting:opacity-0 motion-reduce:transition-none"

/** Pinned cells inherit the row background, which must stay opaque over scrolling content. */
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
 * Clip content inside the cell so the pinned edge shadow stays visible.
 * Known limitation: the vertical clip can cut off the outer ring of a StatusIndicator.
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
/** Use pseudo-elements for shadows with collapsed borders. Show each shadow only while content is hidden past its edge. */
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

const SCROLLBAR =
  "[--sb:transparent] hover:[--sb:color-mix(in_oklab,var(--foreground)_20%,transparent)] " +
  "[&::-webkit-scrollbar]:h-[4px] [&::-webkit-scrollbar]:w-[4px] " +
  "[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-(--sb) " +
  "[&::-webkit-scrollbar-thumb:hover]:bg-foreground/30 [&::-webkit-scrollbar-track]:bg-transparent"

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
  const hoverExpand = expandable?.trigger === "hover"
  const [innerExpanded, setInnerExpanded] = React.useState<string[]>(
    () => expandable?.defaultExpandedKeys ?? []
  )
  const expandedCtl = expandable?.expandedKeys !== undefined
  const expandedKeys = expandedCtl ? expandable!.expandedKeys! : innerExpanded
  const expandedSet = React.useMemo(() => new Set(expandedKeys), [expandedKeys])
  const [hoveredRow, setHoveredRow] = React.useState<string | null>(null)
  const [focusedPanel, setFocusedPanel] = React.useState<string | null>(null)
  const temporaryExpansion = hoverExpand ? focusedPanel ?? hoveredRow : null
  const hoverTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hoverCloseTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clearHoverTimer = React.useCallback(() => {
    clearTimeout(hoverTimer.current)
    hoverTimer.current = undefined
  }, [])
  const clearHoverCloseTimer = React.useCallback(() => {
    clearTimeout(hoverCloseTimer.current)
    hoverCloseTimer.current = undefined
  }, [])
  React.useEffect(() => () => {
    clearHoverTimer()
    clearHoverCloseTimer()
  }, [clearHoverTimer, clearHoverCloseTimer, hoverExpand])
  const rowExpandable = expandable?.rowExpandable
  React.useEffect(() => {
    if (hoveredRow === null && focusedPanel === null) return
    const visible = (key: string) => hoverExpand && !error && pageRows.some((row) =>
      keyOf(row) === key && rowExpandable?.(row) !== false,
    )
    if (hoveredRow !== null && !visible(hoveredRow)) setHoveredRow(null)
    if (focusedPanel !== null && !visible(focusedPanel)) setFocusedPanel(null)
  }, [error, focusedPanel, hoverExpand, hoveredRow, keyOf, pageRows, rowExpandable])

  function movesWithinExpansion(event: React.PointerEvent<HTMLTableRowElement>, key: string, fromPanel: boolean) {
    const { currentTarget, relatedTarget } = event
    if (!(relatedTarget instanceof Node)) return false
    const paired = fromPanel ? currentTarget.previousElementSibling : currentTarget.nextElementSibling
    return paired?.getAttribute("data-hover-expansion") === key && paired.contains(relatedTarget)
  }

  function enterHoverExpansion(event: React.PointerEvent<HTMLTableRowElement>, key: string, fromPanel = false) {
    if (event.pointerType !== "mouse") return
    clearHoverCloseTimer()
    if (movesWithinExpansion(event, key, fromPanel)) return
    clearHoverTimer()
    const row = event.currentTarget
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = undefined
      if (row.isConnected) setHoveredRow(key)
    }, EXPAND_HOVER_DELAY)
  }

  function leaveHoverExpansion(event: React.PointerEvent<HTMLTableRowElement>, key: string, fromPanel = false) {
    if (event.pointerType !== "mouse" || movesWithinExpansion(event, key, fromPanel)) return
    clearHoverTimer()
    clearHoverCloseTimer()
    hoverCloseTimer.current = setTimeout(() => {
      hoverCloseTimer.current = undefined
      setHoveredRow((current) => current === key ? null : current)
    }, EXPAND_HOVER_CLOSE_DELAY)
  }

  const toggleExpand = React.useCallback(
    (k: string, open: boolean) => {
      const next = !open
        ? expandedKeys.filter((x: string) => x !== k)
        : expandMode === "single"
          ? [k]
          : [...expandedKeys, k]
      if (!expandedCtl) setInnerExpanded(next)
      expandable?.onExpandedChange?.(next)
    },
    [expandedKeys, expandMode, expandedCtl, expandable]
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

  /** Use declared column widths and reserve a readable minimum for each flexible column. */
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
      // A wrapped item starts below the first item’s bottom edge, even when controls have different heights.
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

  const viewControls = (
    <>
            {hasFilterArea && showFilterToggle && (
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
      {/* On board surfaces, the toolbar sits on the page and only the table body has its own background. */}
      <div
        data-slot="resource-table"
        className={cn(
          "overflow-hidden rounded-lg bg-card",
          fill && "flex h-full min-h-0 flex-col",
          // Clip overflow on the outer container so the table body remains the scroll owner.
          "[[data-surface=board]_&]:rounded-none",
          "[[data-surface=board]_&]:border-0",
          "[[data-surface=board]_&]:bg-transparent",
          className
        )}
      >
        {cardTitle != null && (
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
            className={cn(
              "[&_*:has(>[data-slot=filter-input])]:w-auto flex flex-wrap items-center gap-x-2.5 gap-y-1.5 bg-surface-toolbar px-4 pt-3 pb-3",
              fill && "shrink-0",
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
        {/* Active filters stay visible when the filter controls collapse. */}
        {hasChips && !inlineToolbar && (
          <div className={cn("flex flex-wrap items-center gap-2 bg-surface-toolbar px-4 pb-2.5", fill && "shrink-0")}>
            {activeFilters.map((f) => (
              <span
                key={f.key}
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

          {/* Keep batch actions discoverable before any rows are selected. */}
          {selectable && batchActions && batchActions.length > 0 && (
            <>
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
          {/* The colgroup keeps rendered widths aligned with the offsets of pinned columns. */}
          <Table
            containerRef={scrollRef}
            // The scroll container supplies the left and right overflow flags used by pinned-cell shadows.
            containerClassName={cn(
              "group/scroll",
              // Let short tables shrink so the horizontal scrollbar stays next to the last row.
              fill && "min-h-0 shrink overflow-auto",
              // Keep horizontal scrolling enabled when rounding the board surface.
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
                      "px-1.5 first:pl-3",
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
                    className={cn("px-1.5 first:pl-3", STICKY_CELL, !hasLeftFixed && STICKY_EDGE_LEFT)}
                  >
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
                  <TableCell colSpan={colSpan} className={cn("px-0", emptySize === "compact" ? "py-6" : "py-14", "first:pl-0 last:pr-0")}>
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
                  <TableCell colSpan={colSpan} className={cn("px-0", emptySize === "compact" ? "py-6" : "py-14", "first:pl-0 last:pr-0")}>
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
                  const canHoverExpand = canExpand && hoverExpand
                  const isOpen = canHoverExpand && expandMode === "single" && temporaryExpansion !== null
                    ? temporaryExpansion === k
                    : expandedSet.has(k) || Boolean(canHoverExpand && (hoveredRow === k || focusedPanel === k))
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
                      data-hover-expansion={canHoverExpand ? k : undefined}
                      onPointerEnter={canHoverExpand ? (event) => enterHoverExpansion(event, k) : undefined}
                      onPointerLeave={canHoverExpand ? (event) => leaveHoverExpansion(event, k) : undefined}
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
                            "px-1.5 first:pl-3",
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
                          className={cn("px-1.5 first:pl-3", STICKY_CELL, !hasLeftFixed && STICKY_EDGE_LEFT)}
                          // Expanding a row must not trigger the row's navigation action.
                          onClick={(e) => e.stopPropagation()}
                        >
                          {canExpand && (
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              aria-label={isOpen ? t("resourceTable.row.collapse", { key: k }) : t("resourceTable.row.expand", { key: k })}
                              className={EXPAND_BTN}
                              onClick={() => {
                                if (canHoverExpand) {
                                  clearHoverTimer()
                                  clearHoverCloseTimer()
                                  if (expandMode === "single" || hoveredRow === k) setHoveredRow(null)
                                  if (expandMode === "single" || focusedPanel === k) setFocusedPanel(null)
                                }
                                if (!isOpen || expandedSet.has(k)) toggleExpand(k, !isOpen)
                              }}
                            >
                              <ChevronRight
                                strokeWidth={2.5}
                                className={cn(EXPAND_ICON, isOpen && "rotate-90", canHoverExpand && "duration-350 motion-reduce:transition-none")}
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
                        data-hover-expansion={canHoverExpand ? k : undefined}
                        onPointerEnter={canHoverExpand ? (event) => enterHoverExpansion(event, k, true) : undefined}
                        onPointerLeave={canHoverExpand ? (event) => leaveHoverExpansion(event, k, true) : undefined}
                        onFocus={canHoverExpand ? () => setFocusedPanel(k) : undefined}
                        onBlur={canHoverExpand ? (event) => {
                          if (!event.currentTarget.contains(event.relatedTarget)) {
                            setFocusedPanel((current) => current === k ? null : current)
                          }
                        } : undefined}
                        // Expanded panels do not use the data row's hover state.
                        className={cn(ROW_BG, "hover:bg-inherit")}
                      >
                        <TableCell colSpan={colSpan} className="p-0 first:pl-0 last:pr-0">
                          {/* Keep expanded content aligned to the visible scroll area as columns move horizontally. */}
                          <div
                            className="sticky left-0"
                            style={{ width: viewWidth ? `${viewWidth}px` : "100%" }}
                          >
                            {/* Expanded content supplies its own padding so a nested table can align with the parent columns. */}
                            <div className={cn("bg-surface-section dark:bg-surface-toolbar", canHoverExpand && EXPAND_PANEL_MOTION)}>
                              {canHoverExpand ? (
                                <div className="min-h-0 overflow-hidden">{expandable.render(row)}</div>
                              ) : expandable.render(row)}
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

        {pagination && total > 0 && (
          <div
            data-slot="resource-table-pagination"
            className={cn(
              'flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-4',
              fill && 'shrink-0',
              '[[data-surface=board]_&]:pt-5',
              '[[data-surface=board]_&]:pb-0',
              '[[data-surface=board]_&]:px-0'
            )}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs tabular-nums text-muted-foreground/70">
              <span>{t("resourceTable.pagination.total", { n: total })}</span>
              <DataSelect
                  className="!min-w-0 w-24 py-1 text-xs text-muted-foreground/70 data-[size=default]:h-7 [&_svg]:size-3.5"
                  options={pageSizeOptions.map((s) => ({ value: String(s), label: t("resourceTable.pagination.pageSize", { n: s }) }))}
                  value={String(pageSize)}
                  disabled={refreshing}
                  onValueChange={(v) => setSize(Number(v))}
                />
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

      {/* Show the full selection for confirmation, including items selected on other pages. */}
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

/** Show up to two actions inline. For longer lists, show the first action and put the rest in the menu. */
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
        variant="ghost"
        size="sm"
        disabled={!!d}
        className={cn(
          "h-7 px-1.5 text-xs font-medium",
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
        align === "left" && "-ml-1.5 justify-start",
        align === "center" && "justify-center",
        align === "right" && "-mr-1.5 ml-auto justify-end"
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
              // Disabled menu items ignore pointer events. The presentational wrapper exposes the hover reason.
              return (
                <span
                  key={a.key}
                  role="none"
                  title={reason}
                  className={cn("block", d && "cursor-not-allowed")}
                >
                  <DropdownMenuItem
                    disabled={!!d}
                    variant={a.danger ? "destructive" : undefined}
                    className="px-2.5 py-1.5 text-xs font-medium whitespace-nowrap not-data-[variant=destructive]:focus:text-primary"
                    // Expose disabled reasons to screen readers through aria-describedby.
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
