"use client";

import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Info } from "lucide-react";

import { InfoTip } from "@/components/ui/InfoTip";
import { cn } from "@/lib/cn";
import { useCountUp } from "@/lib/hooks/use-count-up";
import { NO_DATA } from "@/lib/kpi";
import { hasStatValue, STAT_UNIT_SIZE, STAT_VALUE_SIZE, toneStyle, type StatSize, type StatTone } from "@/lib/statStyle";

type IconInput = LucideIcon | ReactElement;

export interface StatCardProps {
  label: ReactNode;
  /** A lucide icon component (preferred) or a ready element. */
  icon?: IconInput;
  /**
   * Large faded icon in the top-right corner. `true` (default) repeats `icon` when it is a
   * component; pass an element to draw something else, or `false` for none.
   */
  bgIcon?: boolean | ReactElement;
  /** Already formatted. null/undefined/"—" render as "— no data"; never a made-up number. */
  value: ReactNode | null | undefined;
  unit?: ReactNode;
  /** One quiet line under the value, e.g. "based on 110 trips". */
  context?: ReactNode;
  /** "How this is calculated", shown on an info icon. */
  how?: string;
  /**
   * Where the info icon sits. "top" (default) is a hover title next to the label; "bottom" is a
   * button in the bottom-right corner that opens a popover (tap, click or keyboard), clear of the
   * faded corner icon.
   */
  infoPlacement?: "top" | "bottom";
  tone?: StatTone;
  /** Tailwind text class for the value; defaults to plain text so colour is used sparingly. */
  accent?: string;
  size?: StatSize;
  /** Extra content under the context line (a progress bar, a sparkline). */
  children?: ReactNode;
  className?: string;
  /**
   * Count a plain numeric value up from zero the first time it appears (never on a refresh).
   * Skipped under reduced motion and for anything that is not one number. Default on.
   */
  countUp?: boolean;
  "data-testid"?: string;
}

function renderIcon(icon: IconInput | undefined, size: number, className: string, strokeWidth?: number) {
  if (!icon) return null;
  if (isValidElement(icon)) return icon;
  const C = icon as LucideIcon;
  return <C size={size} className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
}

/**
 * The one stat tile: glass surface, small-caps label with a tinted icon, a large tabular figure
 * with tight tracking, its unit on the baseline, and a quiet context line. The big faded corner
 * icon gives each tile its identity without competing with the number.
 */
export function StatCard({
  label,
  icon,
  bgIcon = true,
  value,
  unit,
  context,
  how,
  infoPlacement = "top",
  tone = "neutral",
  accent,
  size = "md",
  children,
  className,
  countUp = true,
  "data-testid": testId = "stat-card",
}: StatCardProps) {
  const t = toneStyle(tone);
  const hasData = hasStatValue(value);
  const plain = typeof value === "string" ? value : typeof value === "number" ? String(value) : null;
  const { text: countText, counting } = useCountUp(hasData ? plain : null, countUp);
  const corner =
    bgIcon === false
      ? null
      : bgIcon === true
        ? icon && !isValidElement(icon)
          ? renderIcon(icon, 72, "", 1.25)
          : null
        : bgIcon;
  const labelText = typeof label === "string" ? label : undefined;
  // The bottom info button sits in the corner; the text rows keep clear of it.
  const clearInfo = how && infoPlacement === "bottom" ? "pr-7" : null;

  return (
    <div className={cn("glass rounded-2xl p-4 sm:p-5 relative overflow-hidden group flex flex-col", className)} data-testid={testId}>
      {t.tint && <div className={cn("absolute inset-0 rounded-2xl pointer-events-none", t.tint)} aria-hidden="true" />}
      {corner && (
        <div className={cn("absolute -top-1 -right-1 p-3 pointer-events-none iv-bg-icon", t.text === "text-iv-text" ? "text-iv-muted" : t.text)} aria-hidden="true">
          {corner}
        </div>
      )}
      <div className="flex items-start justify-between gap-2 relative">
        <h3 className="iv-stat-label text-iv-muted flex items-center gap-1.5 min-w-0">
          {renderIcon(icon, 14, cn("shrink-0", t.text === "text-iv-text" ? "text-iv-muted" : t.text))}
          <span className="truncate">{label}</span>
        </h3>
        {how && infoPlacement === "top" && (
          <span
            className="text-iv-muted/70 hover:text-iv-text cursor-help shrink-0 transition-colors motion-reduce:transition-none"
            title={how}
            aria-label={labelText ? `How ${labelText} is calculated: ${how}` : how}
            role="img"
          >
            <Info size={14} />
          </span>
        )}
      </div>
      <div className={cn("flex items-baseline gap-1.5 mt-3 relative min-w-0", clearInfo)}>
        {hasData ? (
          <>
            <span className={cn("iv-stat-value font-semibold", STAT_VALUE_SIZE[size], accent ?? t.text)}>
              {counting ? (
                // The final figure, invisible, holds the width so the unit never shifts while counting;
                // the moving digits are hidden from screen readers, which get the final value.
                <span className="inline-grid" data-testid="stat-count-up">
                  <span className="invisible col-start-1 row-start-1">{value}</span>
                  <span className="col-start-1 row-start-1" aria-hidden="true">{countText}</span>
                  <span className="sr-only">{value}</span>
                </span>
              ) : (
                value
              )}
            </span>
            {unit != null && unit !== "" && (
              <span className={cn("text-iv-muted font-medium tabular-nums", STAT_UNIT_SIZE[size])}>{unit}</span>
            )}
          </>
        ) : (
          <>
            <span className={cn("iv-stat-value font-semibold text-iv-muted", STAT_VALUE_SIZE[size])}>{NO_DATA}</span>
            <span className="text-xs text-iv-muted">no data</span>
          </>
        )}
      </div>
      {context != null && context !== "" && (
        <div className={cn("mt-1.5 text-xs text-iv-muted leading-snug tabular-nums relative", clearInfo)}>{context}</div>
      )}
      {children != null && <div className={cn("mt-3 relative", clearInfo)}>{children}</div>}
      {how && infoPlacement === "bottom" && (
        <InfoTip label={labelText} text={how} className="absolute bottom-2 right-2" />
      )}
    </div>
  );
}

/**
 * Responsive grid for StatCards; every row's cards share a height. The cards arrive one after
 * another, 40 ms apart, once when the grid mounts (`iv-stagger`; a cross-fade under reduced motion).
 */
export function StatGrid({ children, cols = 4, className }: { children: ReactNode; cols?: 2 | 3 | 4 | 5; className?: string }) {
  const COLS = {
    2: "grid-cols-1 sm:grid-cols-2",
    3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
    4: "grid-cols-2 lg:grid-cols-4",
    5: "grid-cols-2 md:grid-cols-3 xl:grid-cols-5",
  } as const;
  return <div className={cn("iv-stagger grid gap-3 sm:gap-4 auto-rows-fr", COLS[cols], className)}>{children}</div>;
}

/** A compact label/value pair for lists and tables inside a Panel. */
export function StatInline({
  label,
  value,
  unit,
  accent = "text-iv-text",
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  accent?: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <div className="iv-stat-label text-iv-muted">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className={cn("iv-stat-value text-base font-semibold", accent)}>{value}</span>
        {unit != null && unit !== "" && <span className="text-xs text-iv-muted">{unit}</span>}
      </div>
    </div>
  );
}
