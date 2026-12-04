"use client";

import * as React from "react";
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";

import { cn } from "../utils";
import { SCROLL_SHADOW_CLS } from "../hooks/use-scroll-shadow";

export type PanelTabsVariant =
  | "underline"
  | "line"
  | "sheet"
  | "pill"
  | "solid"
  | "ghost";

export const PanelTabsVariantContext = React.createContext<PanelTabsVariant>("ghost");

export interface PanelTabsItem {
  value: string;
  label: string;
  count?: number;
  disabled?: boolean;
}

export type PanelTabsShell = "auto" | "flush" | "card"

export interface PanelTabsProps {
  items: PanelTabsItem[];
  variant?: PanelTabsVariant
  shell?: PanelTabsShell;
  className?: string;
}

const RULE =
  "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-border";

const SHELL_CARD =
  "rounded-lg border border-border bg-card px-3 py-1.5 top-2 [&_[data-slot=panel-tabs]]:after:hidden";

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
  sheet: cn(
    "-mb-0.5 rounded-t-lg rounded-b-none border border-b-2 border-transparent px-3.5 py-2.5 text-muted-foreground",
    "not-data-active:hover:text-primary",
    "data-active:border-border data-active:border-b-card data-active:bg-card",
    "data-active:font-medium data-active:text-primary",
  ),
  pill: cn(
    "rounded-full px-3.5 py-1.5 text-muted-foreground",
    "not-data-active:hover:text-primary",
    "data-active:font-medium data-active:text-primary",
  ),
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
  line: "bottom-2.5 h-0.5 rounded-full bg-primary",
  sheet: null,
  pill: "top-[var(--active-tab-top)] h-[var(--active-tab-height)] rounded-full bg-primary/10",
  solid:
    "top-[var(--active-tab-top)] h-[var(--active-tab-height)] rounded-md bg-primary",
  ghost: "bottom-0 h-0.5 rounded-full bg-primary",
};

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
