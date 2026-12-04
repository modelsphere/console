"use client"

/**
 * Internal data picker used by Select for searchable, multiple, remote, clearable and loading modes. Consumers use Select or compose SelectRoot primitives for a custom control.
 *
 * **底座是 Base UI 的 Combobox 原语**（早前是 Radix Popover + 手搓
 * 键盘/ARIA）。Portal/碰撞定位、↑↓/Home/End/Enter/Esc、combobox ARIA、高亮跟随滚动
 * 全部来自原语。本层保留的是**数据语义**：本地/远程双模（远程时 filter={null}，
 * 过滤权在父方）、滚动分页、全选行（含「仅全选已加载」半选语义）、renderOption、
 * checkAlign、清空。items 传 value 字符串、过滤自算 —— 为了让 filterOption 拿到
 * 完整 option 对象（Base UI 内置过滤只见字符串）。
 *
 * 能力面与旧版兼容：本地/远程搜索双模、滚动分页（onLoadMore/hasMore/loading）、
 * clearable、renderOption、icon/disabled 选项；新增 multiple 多选。
 */

import * as React from "react"
import { useState, useEffect, useRef, useCallback } from "react"
import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox"
import { ChevronDown, Check, X, Search } from "lucide-react"

import { Spinner } from "./spinner"
import { Checkbox } from "./ui/checkbox"
import { cn } from "../utils"
import { SelectEmpty } from "./select-empty"
import { SelectOptionContent } from "./select-option-content"
import { useUiT, useUiLocale, formatList } from "../i18n/index"

// ─── Types ───────────────────────────────────────────────────────────────────

export interface SelectComboboxOption {
  value: string
  label: string
  /** Optional icon rendered on the left of the option (and the selected value). */
  icon?: React.ReactNode
  /**
   * Secondary option text, visible only in the popup. Separate facts with a middle dot; the trigger shows
   * only the label.
   */
  description?: string
  /** Badge beside the option label, shown only in the popup. */
  badge?: React.ReactNode
  /** Disable selecting this option. */
  disabled?: boolean
}

export interface SelectComboboxProps<T extends SelectComboboxOption = SelectComboboxOption> {
  /** id of the trigger, for `<Label htmlFor>`. */
  id?: string
  /** Single-selection value. In multi-select mode use values. */
  value?: string
  onValueChange?: (value: string) => void
  /** Show the selection summary in the trigger and keep the popup open after each selection. */
  multiple?: boolean
  /** Selected values in multi-select mode. */
  values?: string[]
  onValuesChange?: (values: string[]) => void
  /**
   * Replace the trigger while keeping the standard popup. Forward the popup props and ref to a focusable
   * element and provide its focus indicator, clear control and disclosure icon. For sizing or color alone,
   * use width or className.
   */
  renderTrigger?: (state: {
    /** Selected option in single-select mode. */
    selected?: T
    /** All selected options. Contains at most one entry in single-select mode. */
    selectedOptions: T[]
    /** Whether the popup is open. */
    open: boolean
    /** Clear the current selection. */
    clear: () => void
    disabled?: boolean
  }) => React.ReactNode
  /**
   * Show Select All in multi-select mode. Pass true for the default label or a string to override it.
   * Selection applies to visible, loaded options; with more pages available the checkbox stays
   * indeterminate.
   */
  selectAll?: boolean | string
  /** Accepts readonly options, including arrays declared with "as const". */
  options: readonly T[]
  /** Prefix the selected value in the trigger with this label. */
  label?: string
  placeholder?: string
  searchPlaceholder?: string
  className?: string
  /** Options are loading, including subsequent pages of remote results. */
  loading?: boolean
  openWhileLoading?: boolean
  /** More options are available through onLoadMore. */
  hasMore?: boolean
  /** Show the search field. Defaults to true. */
  searchable?: boolean
  disabled?: boolean
  /** Local filter used without onSearch. By default, matches a case-insensitive substring of the label. */
  filterOption?: (input: string, option: T) => boolean
  /** Providing this debounced callback enables remote search. The caller supplies the filtered options. */
  onSearch?: (query: string) => void
  /** Called when scrolling to the bottom if more options are available and no load is in progress. */
  onLoadMore?: () => void
  renderOption?: (option: T, isSelected: boolean) => React.ReactNode
  /**
   * Anchor (default) is at least as wide as the trigger and grows to fit options within the viewport.
   * Content sizes independently of the trigger, from min-w-40 up to 32rem.
   */
  popupWidth?: "anchor" | "content"
  /**
   * Show the clear control by default. Clearing emits an empty string for single selection and an empty
   * array for multiple selection.
   */
  clearable?: boolean
  /** @deprecated Use emptyTitle for the unfiltered empty state. */
  emptyText?: string
  /** Title when no options are available before filtering. */
  emptyTitle?: string
  /** Description of the unfiltered empty state. */
  emptyDescription?: string
  /** Action shown only when the unfiltered list is empty. */
  emptyAction?: React.ReactNode
  /** Title when a search yields no matches. */
  emptyFilteredTitle?: string
  loadingText?: string
  noMoreText?: string
  /** Remote search debounce in milliseconds. Defaults to 300. */
  debounceMs?: number
  /** Called when the popup opens, for example to load options on demand. */
  onOpen?: () => void
  width?: string | number
  /** Position of the selection checkmark. Defaults to left. */
  checkAlign?: "left" | "right"
}

// ─── Component ───────────────────────────────────────────────────────────────

export function SelectCombobox<T extends SelectComboboxOption = SelectComboboxOption>({
  id,
  value = "",
  onValueChange,
  multiple = false,
  values = [],
  selectAll,
  onValuesChange,
  options,
  label,
  placeholder,
  searchPlaceholder,
  className,
  renderTrigger,
  loading = false,
  openWhileLoading,
  hasMore = false,
  searchable = true,
  disabled = false,
  filterOption,
  onSearch,
  onLoadMore,
  renderOption,
  popupWidth = "anchor",
  clearable = true,
  emptyText,
  emptyTitle,
  emptyDescription,
  emptyAction,
  emptyFilteredTitle,
  loadingText,
  noMoreText,
  debounceMs = 300,
  onOpen,
  width,
  checkAlign = "right",
}: SelectComboboxProps<T>) {
  const t = useUiT()
  const lng = useUiLocale()
  // Only undefined selects the default message. Preserve an explicit empty string or null.
  const placeholderResolved = placeholder === undefined ? t("shared.selectPlaceholder") : placeholder
  const searchPlaceholderResolved = searchPlaceholder === undefined ? t("shared.searchPlaceholder") : searchPlaceholder
  const emptyFilteredTitleResolved = emptyFilteredTitle === undefined ? t("selectCombobox.noMatch") : emptyFilteredTitle
  const loadingTextResolved = loadingText === undefined ? t("shared.loading") : loadingText
  const noMoreTextResolved = noMoreText === undefined ? t("selectCombobox.noMore") : noMoreText
  const [open, setOpen] = useState(false)
  /*
   * Keyboard navigation enables the highlighted option background. Pointer movement switches back to hover
   * styling so reopening the popup does not leave a pointer highlight on the selected item.
   */
  const [kbdNav, setKbdNav] = useState(false)
  useEffect(() => { if (!open) setKbdNav(false) }, [open])
  const [query, setQuery] = useState("")
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const isRemote = !!onSearch

  // Debounced remote search
  useEffect(() => {
    if (!open || !isRemote) return
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    debounceTimer.current = setTimeout(() => {
      if (open) onSearch!(query.trim())
    }, debounceMs)
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, open])

  // Filter locally unless the caller supplies remote search results.
  const displayed = React.useMemo(() => {
    if (!searchable || isRemote || !query.trim()) return options
    const q = query.trim()
    const f =
      filterOption ??
      ((input: string, opt: T) => opt.label.toLowerCase().includes(input.toLowerCase()))
    return options.filter((opt) => f(q, opt))
  }, [options, searchable, isRemote, query, filterOption])

  const byValue = React.useMemo(() => {
    const m = new Map<string, T>()
    for (const o of options) m.set(o.value, o)
    return m
  }, [options])

  // Load the next page on scroll.
  const handleScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (!onLoadMore || !hasMore || loading) return
      const { scrollTop, scrollHeight, clientHeight } = e.currentTarget
      if (scrollHeight - scrollTop <= clientHeight + 5) onLoadMore()
    },
    [hasMore, loading, onLoadMore]
  )

  const isSelected = useCallback(
    (v: string) => (multiple ? values.includes(v) : value === v),
    [multiple, values, value]
  )

  // Select All applies to visible, enabled options in multi-select mode.
  const selectableValues = React.useMemo(
    () => displayed.filter((o) => !o.disabled).map((o) => o.value),
    [displayed]
  )
  const selectedVisibleCount = selectableValues.filter((v) => values.includes(v)).length
  const allVisibleSelected =
    selectableValues.length > 0 && selectedVisibleCount === selectableValues.length

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      onValuesChange?.(values.filter((v) => !selectableValues.includes(v)))
    } else {
      onValuesChange?.(Array.from(new Set([...values, ...selectableValues])))
    }
  }

  const clear = (e?: React.MouseEvent) => {
    // The built-in clear button stops click propagation; custom triggers may invoke clear without an event.
    e?.stopPropagation()
    if (multiple) onValuesChange?.([])
    else onValueChange?.("")
  }

  const handleOpenChange = (next: boolean) => {
    if (disabled) return
    setOpen(next)
    if (next) onOpen?.()
    else setQuery("")
  }

  // Trigger label
  const selectedOption = byValue.get(value)
  const triggerText = multiple
    ? values.length === 0
      ? placeholderResolved
      : values.length <= 2
        ? formatList(values.map((v) => byValue.get(v)?.label ?? v), lng)
        : t("shared.selectedCount", { n: values.length })
    : selectedOption?.label || value || placeholderResolved
  const hasSelection = multiple ? values.length > 0 : !!value
  const showClear = clearable && hasSelection && !disabled

  /*
   * Unless openWhileLoading is enabled, block opening while the first page loads. Keep an open popup usable
   * during pagination, and allow opening an empty result after loading completes.
   */
  const initialLoading = loading && options.length === 0
  const triggerDisabled = disabled || (initialLoading && !openWhileLoading)

  return (
    <ComboboxPrimitive.Root
      open={open}
      onOpenChange={handleOpenChange}
      multiple={multiple as never /* Base UI 的 Multiple 泛型与联合受控值不好合一，值由下方受控分支给 */}
      items={displayed.map((o) => o.value)}
      // The displayed list is already filtered; turn off the primitive's filter.
      filter={null}
      value={(multiple ? values : value || null) as never}
      onValueChange={(v: unknown) => {
        if (multiple) onValuesChange?.((v as string[]) ?? [])
        else {
          onValueChange?.((v as string | null) ?? "")
          setOpen(false)
        }
      }}
      inputValue={query}
      onInputValueChange={(q: string) => setQuery(q)}
      disabled={disabled}
    >
      <ComboboxPrimitive.Trigger
        id={id}
        disabled={triggerDisabled}
        render={
          renderTrigger ? (
            // Custom triggers must forward the primitive's props and ref to a focusable element.
            (renderTrigger({
              selected: selectedOption,
              selectedOptions: options.filter((o) =>
                multiple ? (values ?? []).includes(o.value) : o.value === value
              ),
              open,
              clear,
              disabled: triggerDisabled,
            }) as React.ReactElement)
          ) : (
          <button
            type="button"
            className={cn(
              // 与 ui/select 的 SelectTrigger、ui/input 的 Input 保持**同一高度**。
              //
              // 原值是 h-10，注释还写着「同一尺寸基准」—— 那是 Radix 时代的事实。
              // 切 Base UI 后 shadcn 把 Input 和 SelectTrigger 都降到了 h-8，
              // 这边没跟，于是 DataSelect 的两个引擎高度差了一档：同一排筛选里，
              // 纯枚举的下拉 32px、带 clearable/搜索的下拉 40px，参差不齐。
              //
              // 门面的意义就是**对外只有一个 DataSelect**，用户不该因为传了个
              // clearable 就看到高度跳变。所以这里对齐到 h-8，两个引擎口径统一。
              // 底色与其余表单控件完全一致：亮色 `bg-background`、暗色 `dark:bg-input/30`
              // （见 PATTERNS 的 surface token 表末条）。此前只有 `bg-background`，
              // 暗色下那是接近纯黑的画布色 —— 运行日志工具栏里 Pod 选择器比旁边的
              // 搜索框深一截就是它（2026-09-03 LF 截图指出，与 QuantityInput 同一个毛病）。
              "flex h-8 w-full min-w-[120px] items-center justify-between gap-1 rounded-md border border-input bg-background px-3 text-sm ring-offset-background dark:bg-input/30",
              "focus:outline-hidden focus-within:border-ring",
              triggerDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer not-focus-within:hover:border-ring/40",
              className
            )}
            style={width ? { width } : undefined}
            /*
              加载中把「在等什么」说出来。禁用的 button 仍然会弹原生 title
              （这里没有 `pointer-events-none`，所以 hover 收得到）。
              不用 Tooltip：那是给"要解释的语义"的，这里只是一个转瞬即逝的状态，
              挂一个受控浮层组件不划算，而且它在禁用元素上要额外包一层才收得到事件。
            */
            title={initialLoading ? t("selectCombobox.loadingData") : undefined}
          >
            <span
              className={cn(
                "flex flex-1 items-center gap-1.5 truncate text-left",
                !hasSelection && "text-muted-foreground"
              )}
              // While loading, let the outer tooltip describe the pending request.
              title={!initialLoading && typeof triggerText === "string" ? triggerText : undefined}
            >
              {!multiple && selectedOption?.icon && (
                <span className="inline-flex shrink-0">{selectedOption.icon}</span>
              )}
              {/* Prefix only selected values with the field label. An empty trigger uses its placeholder. */}
              {label && hasSelection ? (
                <span className="shrink-0 text-muted-foreground">{label}:</span>
              ) : null}
              <span className="truncate">{triggerText}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {showClear && (
                <X
                  className="h-3.5 w-3.5 text-muted-foreground hover:text-foreground"
                  onClick={clear}
                  aria-label={t("shared.clear")}
                />
              )}
              {/*
                候选还在路上时**框里就要看得出来** —— 只在浮层里写「加载中…」，
                用户得先点开才知道在等什么，而多数人看到一个空下拉会直接以为没有数据。
                箭头换成转圈：位置不动、不占额外宽度。首次加载期间触发器同时禁用
                （见上方 `initialLoading`）。
              */}
              {loading ? (
                <Spinner size="sm" className="text-muted-foreground" aria-label={t("selectCombobox.loadingOptions")} />
              ) : (
                <ChevronDown
                  className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")}
                />
              )}
            </span>
          </button>
          )
        }
      />

      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner align="start" sideOffset={4} className="isolate z-50">
          <ComboboxPrimitive.Popup
            onKeyDown={(e: React.KeyboardEvent) => {
              if (["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"].includes(e.key)) setKbdNav(true)
            }}
            onPointerMove={() => setKbdNav((v) => (v ? false : v))}
            /*
             * Anchor mode grows from the trigger width to fit the longest option within the available viewport.
             * Content mode sizes independently of the trigger and constrains long labels.
             */
            //
            // 动画与 `SelectContent` **逐字对齐**：同一个 `DataSelect` 门面，
            // 加不加 searchable 走的引擎不同，弹层却不该一个有淡入缩放、一个"啪"地出现
            // —— 用户看到的是同一个下拉，两种出场方式只会读成"卡了一下"。
            className={cn(
              "w-max origin-(--transform-origin) rounded-md border border-border bg-popover text-popover-foreground shadow-md outline-hidden",
              popupWidth === "content" ? "min-w-40 max-w-[32rem]" : "min-w-(--anchor-width) max-w-(--available-width)",
              "duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2",
              "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95",
              "data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
            )}
          >
            {searchable && (
              <div className="flex items-center gap-2 border-b border-border px-3">
                <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                <ComboboxPrimitive.Input
                  placeholder={searchPlaceholderResolved}
                  className="h-8 w-full bg-transparent text-sm outline-hidden placeholder:text-muted-foreground"
                />
              </div>
            )}

            {multiple && selectAll && displayed.length > 0 && (
              // Keep Select All outside the scroll area. Its checkbox distinguishes full, partial and loaded-only
              // selections.
              <div
                role="checkbox"
                aria-checked={
                  allVisibleSelected && !hasMore
                    ? true
                    : selectedVisibleCount > 0
                      ? "mixed"
                      : false
                }
                onClick={toggleSelectAll}
                // 悬停底色与选项行同一档（LF 2026-09-14）：同一张弹层里两种深浅的灰会被读成两类控件
                className="flex cursor-pointer items-center gap-2 border-b border-border px-3 py-1.5 text-sm hover:bg-accent"
              >
                <Checkbox
                  aria-hidden
                  tabIndex={-1}
                  className="pointer-events-none"
                  checked={allVisibleSelected && !hasMore}
                  indeterminate={
                    !(allVisibleSelected && !hasMore) && selectedVisibleCount > 0
                  }
                />
                <span className="flex-1">
                  {typeof selectAll === "string" ? selectAll : t("shared.selectAll")}
                </span>
                {hasMore && (
                  <span className="text-xs text-muted-foreground/70">{t("selectCombobox.selectAllLoadedOnly")}</span>
                )}
              </div>
            )}

            <ComboboxPrimitive.List
              // gap-0.5：行与行之间留一线（LF 2026-09-14）。行有圆角和悬停底色，
              // 贴在一起时两块底色连成一条，读不出「这是几行」。
              className="flex max-h-60 flex-col gap-0.5 overflow-y-auto p-1 empty:hidden"
              onScroll={handleScroll}
            >
              {(v: string) => {
                const option = byValue.get(v)
                if (!option) return null
                const selected = isSelected(v)
                return (
                  <ComboboxPrimitive.Item
                    key={v}
                    value={v}
                    disabled={option.disabled}
                    /*
                      与 `SelectItem`（ui/select.tsx 文件头第 4 条）逐字同一套：
                      悬停 / 键盘高亮给底色，选中给**主色文字 + 主色对钩、不给底色**。
                      底色是「现在指着谁」，选中是「选了谁」—— 两件事抢同一个通道，
                      就会出现「鼠标划过别行之后，选中那行变淡」（LF 2026-09-14）。
                      多选另说：选中状态由行首的复选框表达，与「全选」那行同款。
                    */
                    className={cn(
                      "flex cursor-pointer items-start gap-2 rounded-sm px-2 py-1.5 text-sm",
                      // 字色一概不动（LF 2026-09-14 定死）：这一层只剩正常与禁用两个含义。
                      // 选中由对钩 / 复选框表达。
                      //
                      // 底色分两路（见 kbdNav 的注释）：鼠标走 `hover`，**每一行都吃、
                      // 包括选中行**；键盘走 `data-highlighted`，且只在键盘真的在走时才画。
                      "hover:bg-accent",
                      kbdNav && "data-highlighted:bg-accent",
                      // Disabled options suppress pointer interaction and keyboard highlight styling.
                      option.disabled && "pointer-events-none opacity-50"
                    )}
                  >
                    {/* Reserve the leading checkmark slot even for unselected options so labels align. */}
                    {multiple ? (
                      <Checkbox
                        aria-hidden
                        tabIndex={-1}
                        className="pointer-events-none self-center"
                        checked={selected}
                      />
                    ) : checkAlign === "left" ? (
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center self-center">
                        {selected && <Check className="h-4 w-4" />}
                      </span>
                    ) : null}
                    <span className="flex min-w-0 flex-1">
                      {renderOption ? (
                        renderOption(option, selected)
                      ) : (
                        // Render option content consistently in searchable and non-searchable selects.
                        <SelectOptionContent
                          label={option.label}
                          icon={option.icon}
                          badge={option.badge}
                          description={option.description}
                        />
                      )}
                    </span>
                    {!multiple && checkAlign === "right" && selected && (
                      <Check className="h-4 w-4 shrink-0 self-center" />
                    )}
                  </ComboboxPrimitive.Item>
                )
              }}
            </ComboboxPrimitive.List>

            {displayed.length === 0 && (
              loading ? (
                <div className="px-2 py-6 text-center text-sm text-muted-foreground">{loadingTextResolved}</div>
              ) : (
                <SelectEmpty
                  // Distinguish an empty dataset from a search with no matches.
                  filtered={!!query.trim()}
                  title={query.trim() ? emptyFilteredTitleResolved : (emptyTitle ?? emptyText)}
                  description={emptyDescription}
                  action={emptyAction}
                  onDismiss={() => setOpen(false)}
                />
              )
            )}
            {displayed.length > 0 && loading && (
              <div className="px-2 py-1.5 text-center text-sm text-muted-foreground">
                {loadingTextResolved}
              </div>
            )}
            {displayed.length > 1 && isRemote && !hasMore && !query.trim() && (
              <div className="px-2 py-1.5 text-center text-sm text-muted-foreground/60">
                {noMoreTextResolved}
              </div>
            )}
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  )
}
