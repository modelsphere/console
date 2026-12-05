"use client"

import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"

import { cn } from "../../utils"
import { FilterInputContext } from "./input-context"

function OldInput({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground not-focus-within:not-aria-invalid:hover:border-ring/40 focus-within:border-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50",
        className
      )}
      {...props}
    />
  )
}


export type InputProps = React.ComponentProps<"input"> & {
  /** Text and search inputs expand on focus by default inside table filters. Set false to disable. */
  expandable?: boolean
}

function Input({ className, expandable, type, onKeyDown, ...props }: InputProps) {
  const inFilters = React.useContext(FilterInputContext)
  const expands = (expandable ?? inFilters) && (!type || type === "text" || type === "search")
  if (!expands) return <OldInput type={type} className={className} onKeyDown={onKeyDown} {...props} />

  return (
    <OldInput
      {...props}
      type={type}
      data-slot="filter-input"
      aria-label={props["aria-label"] ?? props.placeholder}
      className={cn(
        className,
        "w-40 max-w-full shrink-0 font-normal text-foreground/80 transition-[width,box-shadow] duration-200 ease-out focus:w-60 focus:shadow-md focus:ring-2 focus:ring-ring/10 motion-reduce:transition-none",
      )}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if ((event.key === "Enter" || event.key === "Escape") && !event.nativeEvent.isComposing && !event.defaultPrevented) event.currentTarget.blur()
      }}
    />
  )
}

export { Input, OldInput }
