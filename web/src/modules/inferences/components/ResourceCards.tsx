import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Badge, cn } from "@modelsphere/ui";

const VENDOR_STYLE: Record<string, string> = {
  NVIDIA: "border-emerald-200 bg-emerald-50 text-emerald-700",
  Ascend: "border-rose-200 bg-rose-50 text-rose-700",
  AMD: "border-red-200 bg-red-50 text-red-700",
  Cambricon: "border-sky-200 bg-sky-50 text-sky-700",
  Hygon: "border-indigo-200 bg-indigo-50 text-indigo-700",
  "Moore Threads": "border-amber-200 bg-amber-50 text-amber-700",
  MetaX: "border-violet-200 bg-violet-50 text-violet-700",
};

export function VendorBadge({ vendor, className }: { vendor: string; className?: string }) {
  const tone = VENDOR_STYLE[vendor] ?? "border-border bg-muted/60 text-muted-foreground";
  return (
    <Badge variant="outline" className={cn("h-5 shrink-0 px-1.5 text-[11px] font-medium", tone, className)}>
      {vendor}
    </Badge>
  );
}

/**
 * BOSS compute-core style per-card slot strip (`━━━━━━ 整卡 8`).
 * Renders filled segments for allocated cards and muted segments for free cards.
 */
export function CardSlotStrip({
  total,
  used,
  known,
  label,
}: {
  total: number;
  used?: number;
  known: boolean;
  label: string;
}) {
  const visible = Math.min(total, 16);
  const usedCount = known && used !== undefined ? Math.min(used, total) : 0;
  const filledVisible = total > 16 ? Math.round((usedCount / total) * visible) : usedCount;
  const segWidth = visible > 8 ? "w-1.5" : "w-3";

  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center gap-0.5" aria-hidden="true">
        {Array.from({ length: visible }, (_, idx) => {
          const isUsed = known && idx < filledVisible;
          return (
            <span
              key={idx}
              className={cn(
                "h-1.5 rounded-full transition-colors",
                segWidth,
                isUsed ? "bg-primary" : "bg-border",
              )}
            />
          );
        })}
      </div>
      <Badge variant="outline" className="h-5 shrink-0 px-1.5 font-normal text-muted-foreground">
        {label}
      </Badge>
    </div>
  );
}

/** BOSS dual-line resource allocation bar (top label + pct, bottom bar + secondary value). */
export function MetricBar({
  primary,
  percent,
  secondary,
  warn,
  className,
}: {
  primary: string;
  percent: number | null;
  secondary?: string;
  warn?: boolean;
  className?: string;
}) {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate font-medium tabular-nums text-foreground">{primary}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {percent === null ? "-" : `${clamped}%`}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
          {percent !== null && (
            <div
              className={cn("h-full rounded-full", warn || clamped >= 90 ? "bg-warning" : "bg-primary")}
              style={{ width: `${clamped}%` }}
            />
          )}
        </div>
        {secondary && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{secondary}</span>}
      </div>
    </div>
  );
}

export function CopyTextButton({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        copy();
      }}
      title={label ?? value}
      aria-label={label ?? value}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:text-foreground"
    >
      {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
    </button>
  );
}
