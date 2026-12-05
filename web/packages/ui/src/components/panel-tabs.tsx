"use client";

import * as React from "react";
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";

import { cn } from "../utils";
import { SCROLL_SHADOW_CLS } from "../hooks/use-scroll-shadow";

// Use PanelTabs to switch views of one resource and PageTabs to change the resource scope.

export type PanelTabsVariant =
  /** Underline with the active indicator on the full-width divider. */
  | "underline"
  /** Underline with a gap between the active indicator and the divider. */
  | "line"
  /** Active tab joins the content by covering the divider with its bottom border. */
  | "sheet"
  /** Pill with a sliding tinted background. */
  | "pill"
  /** Solid active tab inside a card-like tab bar. */
  | "solid"
  /** Text and a rounded indicator, without a container or divider. */
  | "ghost";

export const PanelTabsVariantContext = React.createContext<PanelTabsVariant>("ghost");

export interface PanelTabsItem {
  /** Matches the value of its TabsContent. */
  value: string;
  /** Plain-text label. */
  label: string;
  /** Optional count shown as secondary text. */
  count?: number;
  disabled?: boolean;
}

/** Controls the container independently of the tab variant. Auto follows the page tab shell preference. */
export type PanelTabsShell = "auto" | "flush" | "card"

export interface PanelTabsProps {
  items: PanelTabsItem[];
  /** Tab appearance. Defaults to the host's PanelTabsVariantContext, or ghost without a provider. */
  variant?: PanelTabsVariant
  /** Tab bar container. Defaults to auto, which follows the host's tab style preference. */
  shell?: PanelTabsShell;
  className?: string;
}

const RULE =
  "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-border";

const SHELL_CARD =
  "rounded-lg border border-border bg-card px-3 py-1.5 top-2 [&_[data-slot=panel-tabs]]:after:hidden";

/** Follow the tab style preference: flush by default, raised for classic. */
const SHELL_AUTO =
  " [[data-page-tabs-style=classic]_&]:rounded-lg" +
  " [[data-page-tabs-style=classic]_&]:border" +
  " [[data-page-tabs-style=classic]_&]:border-border" +
  " [[data-page-tabs-style=classic]_&]:bg-card" +
  " [[data-page-tabs-style=classic]_&]:px-3" +
  " [[data-page-tabs-style=classic]_&]:py-1.5" +
  " [[data-page-tabs-style=classic]_&]:top-2" +
  " [[data-page-tabs-style=classic]_&]:[&_[data-slot=panel-tabs]]:after:hidden";

const LIST: Record<PanelTabsVariant, string> = {
  underline: cn("relative w-full gap-6 px-0.5", RULE),
  // Reserve space between the active indicator and the divider.
  line: cn("relative w-full gap-6 px-0.5 pb-2.5", RULE),
  sheet: cn("relative w-full items-end gap-1 px-0.5", RULE),
  pill: cn("relative w-full gap-1 px-0.5 pb-2.5", RULE),
  solid: "relative w-full gap-1 rounded-lg border border-border bg-card p-1.5",
  ghost: "relative w-full gap-6 px-0.5",
};

const TAB: Record<PanelTabsVariant, string> = {
  underline: cn(
    "rounded-sm px-0.5 py-2.5 text-muted-foreground",
    "not-data-active:hover:text-primary",
    "data-active:font-medium data-active:text-primary",
  ),
  line: cn(
    "rounded-sm px-0.5 pt-2.5 pb-2 text-muted-foreground",
    "not-data-active:hover:text-primary",
    "data-active:font-medium data-active:text-primary",
  ),
  // Cover the divider with the active tab's card-colored bottom border.
  sheet: cn(
    "-mb-0.5 rounded-t-lg rounded-b-none border border-b-2 border-transparent px-3.5 py-2.5 text-muted-foreground",
    "not-data-active:hover:text-primary",
    "data-active:border-border data-active:border-b-card data-active:bg-card",
    "data-active:font-medium data-active:text-primary",
  ),
  // The sliding indicator draws the pill background.
  pill: cn(
    "rounded-full px-3.5 py-1.5 text-muted-foreground",
    "not-data-active:hover:text-primary",
    "data-active:font-medium data-active:text-primary",
  ),
  // Let the indicator draw the solid background so it can slide between tabs.
  solid: cn(
    "rounded-md px-3 py-1.5 text-muted-foreground",
    "not-data-active:hover:text-primary",
    "data-active:font-medium data-active:text-primary-foreground",
  ),
  ghost: cn(
    "rounded-sm px-0.5 py-2 text-muted-foreground",
    "not-data-active:hover:text-primary",
    "data-active:font-medium data-active:text-primary",
  ),
};

const INDICATOR: Record<PanelTabsVariant, string | null> = {
  underline: "bottom-0 h-0.5 rounded-full bg-primary",
  // Align the indicator with the label by matching the list's bottom padding.
  line: "bottom-2.5 h-0.5 rounded-full bg-primary",
  sheet: null,
  pill: "top-[var(--active-tab-top)] h-[var(--active-tab-height)] rounded-full bg-primary/10",
  solid:
    "top-[var(--active-tab-top)] h-[var(--active-tab-height)] rounded-md bg-primary",
  ghost: "bottom-0 h-0.5 rounded-full bg-primary",
};

/** Compare the bar with its nearest scroll container so the shadow appears only after the page header scrolls away. */
function useStuck(ref: React.RefObject<HTMLElement | null>) {
  const [stuck, setStuck] = React.useState(false);

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let scroller: HTMLElement | null = el.parentElement;
    while (
      scroller &&
      !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
    ) {
      scroller = scroller.parentElement;
    }

    const check = () => {
      const top = scroller ? scroller.getBoundingClientRect().top : 0;
      // React skips the update when the sticky state is unchanged.
      setStuck(el.getBoundingClientRect().top <= top + 0.5);
    };
    check();

    const target: HTMLElement | Window = scroller ?? window;
    target.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    return () => {
      target.removeEventListener("scroll", check);
      window.removeEventListener("resize", check);
    };
  }, [ref]);

  return stuck;
}

/** Place below the detail header, inside the same Tabs root as its TabsContent panels. */
export function PanelTabs({
  items,
  variant: requestedVariant,
  shell = "auto",
  className,
}: PanelTabsProps) {
  const defaultVariant = React.useContext(PanelTabsVariantContext);
  const variant = requestedVariant ?? defaultVariant;
  const indicator = INDICATOR[variant];
  const ref = React.useRef<HTMLDivElement>(null);
  const stuck = useStuck(ref);

  return (
    <div
      ref={ref}
      data-slot="panel-tabs-sticky"
      className={cn(
        // Use an opaque background because content scrolls underneath the tab bar.
        "sticky top-0 z-20 bg-surface-page transition-shadow duration-200",
        shell === "card" && SHELL_CARD,
        shell === "auto" && SHELL_AUTO,
        stuck && SCROLL_SHADOW_CLS,
      )}
    >
      <TabsPrimitive.List
        data-slot="panel-tabs"
        data-variant={variant}
        className={cn(
          // Scroll tabs horizontally without wrapping or shrinking on narrow screens.
          "relative flex shrink-0 items-center overflow-x-auto text-sm",
          "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          LIST[variant],
          className,
        )}
      >
        {items.map((it) => (
          <TabsPrimitive.Tab
            key={it.value}
            value={it.value}
            disabled={it.disabled}
            className={cn(
              "group relative z-10 inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap",
              "transition-colors duration-150 outline-none",
              "focus-visible:ring-[3px] focus-visible:ring-ring/50",
              "disabled:pointer-events-none disabled:opacity-50",
              TAB[variant],
            )}
          >
            {it.label}
            {it.count !== undefined && (
              <span
                className={cn(
                  "text-xs tabular-nums text-muted-foreground/70",
                  variant === "solid"
                    ? "group-data-active:text-primary-foreground/70"
                    : "group-data-active:text-primary/60",
                )}
              >
                {it.count}
              </span>
            )}
          </TabsPrimitive.Tab>
        ))}

        {indicator && (
          <TabsPrimitive.Indicator
            renderBeforeHydration
            className={cn(
              // Keep the active indicator above the full-width divider.
            "absolute z-[1] left-[var(--active-tab-left)] w-[var(--active-tab-width)]",
              "transition-[left,width,top,height] duration-300 ease-out",
              indicator,
            )}
          />
        )}
      </TabsPrimitive.List>
    </div>
  );
}
