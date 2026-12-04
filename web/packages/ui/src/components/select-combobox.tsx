"use client"

/** Internal picker for searchable, remote and multiple selections. Use DataSelect or FilterSelect in pages. */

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
      multiple={multiple as never /* The controlled value below follows the single- or multi-select branch. */}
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
              "flex h-8 w-full min-w-[120px] items-center justify-between gap-1 rounded-md border border-input bg-background px-3 text-sm ring-offset-background dark:bg-input/30",
              "focus:outline-hidden focus-within:border-ring",
              triggerDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer not-focus-within:hover:border-ring/40",
              className
            )}
            style={width ? { width } : undefined}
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
                    className={cn(
                      "flex cursor-pointer items-start gap-2 rounded-sm px-2 py-1.5 text-sm",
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
