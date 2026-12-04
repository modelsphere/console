"use client"

// Filter chip for resource lists. Selected values appear beside the filter title.
//
// ══════════════════════════════════════════════════════════════════════════════
// ── 它和 DataSelect 的分工（判据机械，别凭手感选）────────────────────────
//
//   `DataSelect`    值是**必须填的**、或者这一栏总要显示当前值 → 固定宽度的下拉框
//                   典型：表单字段、"每页条数"、视图切换
//
//   FilterSelect shows all items when a clearable filter has no selection.
//                   典型：列表页的筛选条件
//
// 一句话：**下拉框在问"你选哪个"，chip 在说"要不要加个条件"**。
//
// ── 为什么值得单独一个组件 ────────────────────────────────────────────────
// 筛选区常有五六个条件，用固定宽度的下拉框排一行的话：
//
//   · 每个都占 176px（`w-44`），五个就是 880px，一行放不下要换行
//   · 未选中时它们长得和选中的一模一样，扫一眼看不出**当前筛了什么**
//
// The trigger grows to fit the selected values.
// 选中后右侧多出值，一眼就能数出加了几个条件。**虚线**是这一族的记号 ——
// 它表达"这里还可以加东西"，与实线的确定态区分开（同 shadcn 的 faceted filter）。
//
// ── 引擎是复用的 ─────────────────────────────────────────────────────────
// 面板（搜索 / 勾选 / 计数 / 全选）**完全走 `SelectCombobox`**，只经 `renderTrigger`
// 换掉触发器。自己实现一遍那份面板，等于把同一套交互复制成两份，迟早漂移。

import * as React from "react"
import { CirclePlus, SquarePlus, X } from "lucide-react"
import { cn } from "../utils"
import { Badge } from "./ui/badge"
import { SelectCombobox, type SelectComboboxOption, type SelectComboboxProps } from "./select-combobox"
import { useUiT } from "../i18n/index"

export type FilterSelectOption = SelectComboboxOption

// Forward popup props and the ref to the trigger; keep clear buttons outside it.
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
  /** Filter dimension displayed on the chip and used in the search placeholder. */
  title: string
  options: FilterSelectOption[]
  /** The option label still supplies search text and the accessible name. */
  renderOption?: SelectComboboxProps["renderOption"]
  renderValue?: (option: FilterSelectOption) => React.ReactNode
  /** Single-selection value. Use values for multiple selections. */
  value?: string
  onValueChange?: (value: string) => void
  /** Enable multiple selections. */
  multiple?: boolean
  values?: string[]
  onValuesChange?: (values: string[]) => void
  /**
   * Maximum number of selected values shown individually. Defaults to one; additional values appear as +N.
   *
   * 多选下每个平铺的项自带 ×，可以单独摘掉；「+N」只是计数，展开的细节交给点开面板看。
   * 此前超过上限时整个折成「N 项」——连第一个选了什么都看不见，扫一眼读不出筛的是什么。
   */
  maxDisplay?: number
  /**
   * Show a search field inside the popup. Defaults to false.
   *
   * 筛选维度的候选集通常就那么几项（状态 5 个、环境 2 个），加个搜索框反而多一行、
   * 多一次「要不要在这打字」的判断。选项确实多（集群、工作空间这类几十上百）时才传 true。
   */
  searchable?: boolean
  /**
   * Show Select All for multiple selections (enabled by default). Single-select ignores this option.
   *
   * 多选筛选常见的意图是「先全选，再排除一两个」—— 没有全选就得逐个点，
   * 五项以上很难受。作用域是当前可见列表（配 `searchable` 时即搜索结果）。
   */
  selectAll?: boolean | string
  /** Clearable filters show “All” when empty. Defaults to true. */
  clearable?: boolean
  hasMore?: boolean
  onLoadMore?: SelectComboboxProps["onLoadMore"]
  /** Return matching options and retain selected options so their labels remain available. */
  onSearch?: SelectComboboxProps["onSearch"]
  loading?: boolean
  openWhileLoading?: boolean
  disabled?: boolean
  className?: string
}

/**
 * @example
 * ```tsx
 * <FilterSelect
 *   title="状态"
 *   multiple
 *   options={STATUSES.map(s => ({ value: s, label: s }))}
 *   values={query.status}
 *   onValuesChange={(v) => setQuery({ ...query, status: v })}
 * />
 * ```
 */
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
      // FilterSelect disables search by default, overriding the combobox default.
      searchable={searchable ?? false}
      searchPlaceholder={title}
      // Select All defaults on for multiple selection. Single-select ignores it.
      selectAll={multiple ? (selectAll ?? true) : undefined}
      disabled={disabled}
      clearable={clearable}
      hasMore={hasMore}
      onLoadMore={onLoadMore}
      onSearch={onSearch}
      loading={loading}
      openWhileLoading={openWhileLoading}
      // Size the popup to its options independently of the trigger chip.
      popupWidth="content"
      renderTrigger={({ selectedOptions, clear, disabled: isDisabled }) => (
        <FilterTrigger
          ref={triggerRef}
          aria-label={[title, ...(selectedOptions.length ? selectedOptions.map(option => option.label) : showAll ? [t("filterSelect.all")] : [])].join(": ")}
          type="button"
          disabled={isDisabled}
          className={cn(
            // 虚线是这一族的记号：**表达"这里还可以加东西"**，与实线的确定态分开。
            // 高度对齐 `h-8` —— 筛选区里它和 Input / DataSelect 并排。
            "inline-flex h-8 items-center gap-1.5 rounded-md border border-dashed border-input bg-background px-3 text-sm font-normal whitespace-nowrap",
            "focus:outline-hidden focus-within:border-ring",
            isDisabled
              ? "cursor-not-allowed opacity-50"
              : "cursor-pointer not-focus-within:hover:border-ring/40",
            className
          )}
        >
          {/*
            ── 图标分两档：圆 = 单选，方 = 多选 ──────────────────────────────
            两者都是「加一个筛选条件」，真正的差别是**能加几个**。用圆 / 方区分是
            因为它**沿用了表单里已有的语言**：`RadioGroup` 是圆点、`Checkbox` 是方框。
            用户不用学新记号 —— 看到方的就知道这一条能多选。

            用同一个图标的话，"这个筛选能不能选多个"要点开面板才知道
            （面板里圆点 / 勾选框是分开的，但那已经晚了一步）。
          */}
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
              {/* Show up to maxDisplay values. Each visible value can be removed independently in multi-select mode. */}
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
              {/*
                清除全部。**单选必须有它** —— 单选点同项只会关掉面板，选中的值没有出口
                （LF 实测卡在这）。多选下平铺的项各自带 ×，这个只在有「+N」折叠时出现
                （折叠掉的那些没有别的出口）。
              */}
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
