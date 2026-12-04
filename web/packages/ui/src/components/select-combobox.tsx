"use client"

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
  icon?: React.ReactNode
  description?: string
  badge?: React.ReactNode
  disabled?: boolean
}

export interface SelectComboboxProps<T extends SelectComboboxOption = SelectComboboxOption> {
  id?: string
  value?: string
  onValueChange?: (value: string) => void
  multiple?: boolean
  values?: string[]
  onValuesChange?: (values: string[]) => void
  /** Custom triggers must forward the popup props and ref to a focusable element. */
  renderTrigger?: (state: {
    selected?: T
    selectedOptions: T[]
    open: boolean
    clear: () => void
    disabled?: boolean
  }) => React.ReactNode
  selectAll?: boolean | string
  options: readonly T[]
  label?: string
  placeholder?: string
  searchPlaceholder?: string
  className?: string
  loading?: boolean
  openWhileLoading?: boolean
  hasMore?: boolean
  searchable?: boolean
  disabled?: boolean
  filterOption?: (input: string, option: T) => boolean
  /** Enables debounced remote search. Supply the filtered options in response. */
  onSearch?: (query: string) => void
  onLoadMore?: () => void
  renderOption?: (option: T, isSelected: boolean) => React.ReactNode
  popupWidth?: "anchor" | "content"
  /** Clearing emits an empty string in single-select mode and an empty array in multi-select mode. */
  clearable?: boolean
  /** @deprecated Use emptyTitle. */
  emptyText?: string
  emptyTitle?: string
  emptyDescription?: string
  emptyAction?: React.ReactNode
  emptyFilteredTitle?: string
  loadingText?: string
  noMoreText?: string
  debounceMs?: number
  onOpen?: () => void
  width?: string | number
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
  const placeholderResolved = placeholder === undefined ? t("shared.selectPlaceholder") : placeholder
  const searchPlaceholderResolved = searchPlaceholder === undefined ? t("shared.searchPlaceholder") : searchPlaceholder
  const emptyFilteredTitleResolved = emptyFilteredTitle === undefined ? t("selectCombobox.noMatch") : emptyFilteredTitle
  const loadingTextResolved = loadingText === undefined ? t("shared.loading") : loadingText
  const noMoreTextResolved = noMoreText === undefined ? t("selectCombobox.noMore") : noMoreText
  const [open, setOpen] = useState(false)
  const [kbdNav, setKbdNav] = useState(false)
  useEffect(() => { if (!open) setKbdNav(false) }, [open])
  const [query, setQuery] = useState("")
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const isRemote = !!onSearch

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

  const initialLoading = loading && options.length === 0
  const triggerDisabled = disabled || (initialLoading && !openWhileLoading)

  return (
    <ComboboxPrimitive.Root
      open={open}
      onOpenChange={handleOpenChange}
      multiple={multiple as never  }
      items={displayed.map((o) => o.value)}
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
              title={!initialLoading && typeof triggerText === "string" ? triggerText : undefined}
            >
              {!multiple && selectedOption?.icon && (
                <span className="inline-flex shrink-0">{selectedOption.icon}</span>
              )}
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
                      option.disabled && "pointer-events-none opacity-50"
                    )}
                  >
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
