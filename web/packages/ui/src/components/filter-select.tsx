"use client"

import * as React from "react"
import { CirclePlus, SquarePlus, X } from "lucide-react"
import { cn } from "../utils"
import { Badge } from "./ui/badge"
import { SelectCombobox, type SelectComboboxOption, type SelectComboboxProps } from "./select-combobox"
import { useUiT } from "../i18n/index"

export type FilterSelectOption = SelectComboboxOption

const FilterTrigger = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(
  ({ children, className, ...props }, ref) => (
    <span className={cn("relative inline-flex", className)}>
      <button {...props} ref={ref} className="absolute inset-0 rounded-[inherit] outline-hidden" />
      <span className="pointer-events-none relative inline-flex items-center gap-1.5">{children}</span>
    </span>
  )
)
FilterTrigger.displayName = "FilterTrigger"

export interface FilterSelectProps {
  title: string
  options: FilterSelectOption[]
  renderOption?: SelectComboboxProps["renderOption"]
  renderValue?: (option: FilterSelectOption) => React.ReactNode
  value?: string
  onValueChange?: (value: string) => void
  multiple?: boolean
  values?: string[]
  onValuesChange?: (values: string[]) => void
  maxDisplay?: number
  searchable?: boolean
  selectAll?: boolean | string
  clearable?: boolean
  hasMore?: boolean
  onLoadMore?: SelectComboboxProps["onLoadMore"]
  onSearch?: SelectComboboxProps["onSearch"]
  loading?: boolean
  openWhileLoading?: boolean
  disabled?: boolean
  className?: string
}

export function FilterSelect({
  title,
  options,
  renderOption,
  renderValue,
  value,
  onValueChange,
  multiple,
  values,
  onValuesChange,
  maxDisplay = 1,
  searchable,
  selectAll,
  clearable = true,
  hasMore,
  onLoadMore,
  onSearch,
  loading,
  openWhileLoading,
  disabled,
  className,
}: FilterSelectProps) {
  const t = useUiT()
  const hasSelection = multiple ? !!values?.length : value != null && value !== ""
  const showAll = clearable && !hasSelection
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  return (
    <SelectCombobox
      options={options}
      renderOption={renderOption}
      value={value}
      onValueChange={onValueChange}
      multiple={multiple}
      values={values}
      onValuesChange={onValuesChange}
      searchable={searchable ?? false}
      searchPlaceholder={title}
      selectAll={multiple ? (selectAll ?? true) : undefined}
      disabled={disabled}
      clearable={clearable}
      hasMore={hasMore}
      onLoadMore={onLoadMore}
      onSearch={onSearch}
      loading={loading}
      openWhileLoading={openWhileLoading}
      popupWidth="content"
      renderTrigger={({ selectedOptions, clear, disabled: isDisabled }) => (
        <FilterTrigger
          ref={triggerRef}
          aria-label={[title, ...(selectedOptions.length ? selectedOptions.map(option => option.label) : showAll ? [t("filterSelect.all")] : [])].join(": ")}
          type="button"
          disabled={isDisabled}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-md border border-dashed border-input bg-background px-3 text-sm font-normal whitespace-nowrap",
            "focus:outline-hidden focus-within:border-ring",
            isDisabled
              ? "cursor-not-allowed opacity-50"
              : "cursor-pointer not-focus-within:hover:border-ring/40",
            className
          )}
        >
          {multiple ? (
            <SquarePlus className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <CirclePlus className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="font-normal text-muted-foreground">
            {title}
          </span>
          {(selectedOptions.length > 0 || showAll) && (
            <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
          )}
          {selectedOptions.length === 0 && showAll && (
            <span className="font-normal text-foreground/80">{t("filterSelect.all")}</span>
          )}
          {selectedOptions.length > 0 && (
            <>
              {selectedOptions.slice(0, maxDisplay).map((o) => renderValue && !multiple ? (
                <React.Fragment key={o.value}>{renderValue(o)}</React.Fragment>
              ) : (
                <Badge
                  key={o.value}
                  variant="secondary"
                  className="gap-1 rounded-sm px-1.5"
                >
                  {renderValue ? renderValue(o) : o.label}
                  {clearable && multiple && onValuesChange && (
                    <button
                      type="button"
                      disabled={isDisabled}
                      aria-label={t("shared.remove", { label: o.label })}
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation()
                        onValuesChange((values ?? []).filter((v) => v !== o.value))
                        triggerRef.current?.focus()
                      }}
                      className="pointer-events-auto -mr-0.5 flex size-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted-foreground/15 hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </Badge>
              ))}
              {selectedOptions.length > maxDisplay && (
                <Badge variant="secondary" className="rounded-sm px-1.5">
                  +{selectedOptions.length - maxDisplay}
                </Badge>
              )}
              {clearable && (!multiple || selectedOptions.length > maxDisplay) && (
              <button
                type="button"
                disabled={isDisabled}
                aria-label={t("filterSelect.clear", { title })}
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  clear()
                  triggerRef.current?.focus()
                }}
                className="pointer-events-auto -mr-1 ml-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
              )}
            </>
          )}
        </FilterTrigger>
      )}
    />
  )
}
