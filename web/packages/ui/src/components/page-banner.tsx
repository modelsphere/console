"use client"
/**
 * Optional icon, title, description and actions at the top of a page.
 *
 * Flush uses only a bottom border. Card adds a border, padding and the configured corner radius.
 * - Plain is the default. Auto follows the host banner style.
 * Auto reads data-page-banner-style from the host through CSS, including during server rendering.
 *
 * The host hides the page header with data-page-banner="off".
 * Plain banners keep actions available when the page header is hidden.
 *
 * When collapsible is enabled, hover or focus reveals the description toggle.
 */
import * as React from "react"
import { ChevronLeft, ChevronsDown, ChevronsUp } from "lucide-react"
import { cn } from "../utils"
import { useUiT } from "../i18n/index"
import { Button } from "./ui/button"

export type PageBannerVariant = "auto" | "flush" | "card" | "plain"

export interface PageBannerProviderProps {
  parentTitle?: React.ReactNode
  currentTitle?: string
  /** Matched visible menu, including its resource detail routes. */
  menuTitle?: string
  children: React.ReactNode
}

const PageBannerContext = React.createContext<Omit<PageBannerProviderProps, "children">>({})

export function PageBannerProvider({ parentTitle, currentTitle, menuTitle, children }: PageBannerProviderProps) {
  const value = React.useMemo(() => ({ parentTitle: parentTitle ?? null, currentTitle, menuTitle }), [parentTitle, currentTitle, menuTitle])
  return <PageBannerContext.Provider value={value}>{children}</PageBannerContext.Provider>
}

/** Internal shared consumer; the host owns menu matching and translation. */
export function usePageMenuTitle(): string | undefined {
  return React.useContext(PageBannerContext).menuTitle
}

export interface PageBannerProps {
  /** Show the description toggle when a description is present. */
  collapsible?: boolean
  /** Fallback when the host does not supply a navigation title. */
  title: React.ReactNode
  /** Appended to the resolved title. */
  titleSuffix?: React.ReactNode
  parentTitle?: React.ReactNode
  /** When enabled, the navigation title takes precedence over title. */
  inheritNavigation?: boolean
  /** Optional description that can be collapsed independently of the title. */
  description?: React.ReactNode
  /** Icon to the left of the title. The caller sets its size. */
  icon?: React.ReactNode
  /** Providing a callback displays the back button. */
  onBack?: () => void
  /** Actions shown on the right. */
  actions?: React.ReactNode
  variant?: PageBannerVariant
  className?: string
}

/* Tailwind scans complete class names. Keep each variant a literal so its CSS is generated. */
/** The raised wrapper leaves bottom spacing to the content area. */
const WRAP_CARD = "bg-surface-page px-4 pt-4"
const WRAP_AUTO =
  "[[data-page-banner-style=classic]_&]:bg-surface-page " +
  "[[data-page-banner-style=classic]_&]:px-4 " +
  "[[data-page-banner-style=classic]_&]:pt-4"
/** Flush uses a bottom border. Raised cards use a full border and the configured radius. */
const INNER_FLUSH = "border-b border-border"
const INNER_CARD = "rounded-lg border border-border"
/** Board layouts use the surrounding surface as the header boundary. */
const BOARD_NO_UNDERLINE = "[[data-surface=board]_&]:border-b-0"

const INNER_AUTO =
  "border-b border-border " +
  "[[data-page-banner-style=classic]_&]:rounded-lg " +
  "[[data-page-banner-style=classic]_&]:border"

export function PageBanner({
  title,
  titleSuffix,
  parentTitle,
  inheritNavigation = true,
  collapsible = true,
  description,
  icon,
  onBack,
  actions,
  variant = "plain",
  className,
}: PageBannerProps) {
  const t = useUiT()
  const navigation = React.useContext(PageBannerContext)
  const parent = parentTitle ?? null
  const currentTitle = (inheritNavigation && navigation.currentTitle) || title
  const [collapsed, setCollapsed] = React.useState(false)
  const showDescription = !!description && !collapsed
  const plain = variant === "plain"
  const keepActions = plain && !!actions
  return (
    <div
      data-slot="page-banner"
      data-variant={variant}
      className={cn(
        "group/page-banner shrink-0",
        !keepActions && "[[data-page-banner=off]_&]:hidden",
        variant === "card" && WRAP_CARD,
        variant === "auto" && WRAP_AUTO,
        className
      )}
    >
      <div
        className={cn(
          "relative",
          plain ? "bg-transparent px-6 pt-6 pb-2" : "bg-card px-4 pb-6 pt-7 md:px-8",
          variant === "flush" && INNER_FLUSH,
        BOARD_NO_UNDERLINE,
          variant === "card" && INNER_CARD,
          variant === "auto" && INNER_AUTO
        )}
      >
      <div data-slot="page-banner-row" className={cn("flex items-start", plain ? "flex-wrap gap-x-6 gap-y-3" : "gap-3", !!description && "pe-7")}>
        {onBack && (
          <Button
            variant="ghost"
            size="icon"
            className={cn("-ml-2 size-7 shrink-0 self-center text-muted-foreground", keepActions && "[[data-page-banner=off]_&]:hidden")}
            onClick={onBack}
            aria-label={t("shared.back")}
          >
            <ChevronLeft className="size-4" />
          </Button>
        )}
        {/* Hide the icon when the host disables page banner icons. */}
        {icon && (
          <span className={cn("shrink-0 self-center text-foreground [[data-page-banner-icon=off]_&]:hidden", keepActions && "[[data-page-banner=off]_&]:hidden")}>
            {icon}
          </span>
        )}
        <div data-slot="page-banner-copy" className={cn("min-w-0 flex-1", plain && "basis-64", keepActions && "[[data-page-banner=off]_&]:hidden")}>
          <h1 className={cn("flex flex-wrap items-baseline gap-x-2 font-medium text-foreground", plain ? "text-lg leading-7" : "text-page-title leading-tight")}>
            {parent && <>
              <span data-slot="page-banner-parent" className="text-sm font-normal text-muted-foreground">{parent}</span>
              <span data-slot="page-banner-separator" className="text-sm font-normal text-muted-foreground" aria-hidden="true">/</span>
            </>}
            <span className={cn("font-medium text-foreground", plain ? "text-lg" : "text-page-title")} aria-current="page">{currentTitle}</span>
            {titleSuffix && <span data-slot="page-banner-title-suffix" className="text-sm font-normal text-muted-foreground">{titleSuffix}</span>}
          </h1>
          {showDescription && (
            /* The host can hide descriptions across all pages. */
            <p data-slot="page-banner-description" className={cn("text-muted-foreground [[data-page-banner-desc=off]_&]:hidden", plain ? "mt-2 text-xs leading-normal" : "mt-2 text-interface leading-relaxed")}>
              {description}
            </p>
          )}
        </div>
        {actions && <div data-slot="page-banner-actions" className={cn("flex items-center gap-2 self-center", plain ? "ml-auto min-w-0 max-w-full [&>div]:min-w-0 [&>div]:max-w-full" : "shrink-0")}>{actions}</div>}
      </div>
      {collapsible && !!description && (
        <Button
          data-slot="page-banner-toggle"
          variant="ghost"
          size="icon"
          className={cn(
            "absolute top-0 right-0 size-7 text-muted-foreground/60 hover:text-foreground",
            "opacity-0 transition-opacity group-hover/page-banner:opacity-100 group-focus-within/page-banner:opacity-100",
            // Hide the toggle when descriptions are disabled globally.
            "[[data-page-banner-desc=off]_&]:hidden",
            keepActions && "[[data-page-banner=off]_&]:hidden",
            "rounded-none rounded-tr-lg rounded-bl-md"
          )}
          onClick={() => setCollapsed((v) => !v)}
          aria-label={collapsed ? t("pageBanner.expandDescription") : t("pageBanner.collapseDescription")}
        >
          {collapsed ? <ChevronsDown className="size-3.5" /> : <ChevronsUp className="size-3.5" />}
        </Button>
      )}
      </div>
    </div>
  )
}
