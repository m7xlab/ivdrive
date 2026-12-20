"use client";

import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/cn";

interface PanelProps {
  /** Section title. Omit for an untitled surface (e.g. a chart that carries its own header). */
  title?: ReactNode;
  /** Small lucide icon before the title, tinted with `iconClassName`. */
  icon?: LucideIcon;
  iconClassName?: string;
  /** One line under the title. */
  subtitle?: ReactNode;
  /** Right side of the header: a badge, a toggle, "Latest", a count. */
  meta?: ReactNode;
  /** Draw `icon` again, large and faded, in the top-right corner (the KPI card look). */
  bgIcon?: boolean;
  /** "default" is 24 px inside; "compact" is 16 px for dense grids. */
  padding?: "default" | "compact" | "none";
  className?: string;
  /** Heading level for the title; sections inside a page are h3 by default. */
  as?: "h2" | "h3" | "h4";
  children?: ReactNode;
  "data-testid"?: string;
}

const PAD = { default: "p-5 sm:p-6", compact: "p-4", none: "" } as const;

/**
 * The one section surface on the statistics pages: frosted glass, 16 px radius, hairline border,
 * a title row with an optional lucide icon and right-hand meta. With `prefers-reduced-transparency`
 * the glass turns solid (globals.css). It fades and rises 6 px into place once when it mounts
 * (`iv-enter`); a data refresh updates it in place and does not replay that.
 */
export function Panel({
  title,
  icon: Icon,
  iconClassName = "text-iv-cyan",
  subtitle,
  meta,
  bgIcon = false,
  padding = "default",
  className,
  as: Heading = "h3",
  children,
  "data-testid": testId,
}: PanelProps) {
  const hasHeader = title != null || meta != null;
  return (
    <section
      className={cn("glass iv-enter rounded-2xl relative overflow-hidden group", PAD[padding], className)}
      data-testid={testId}
    >
      {bgIcon && Icon && (
        <div className="absolute -top-2 -right-2 p-4 pointer-events-none iv-bg-icon text-iv-text" aria-hidden="true">
          <Icon size={96} strokeWidth={1.25} />
        </div>
      )}
      {hasHeader && (
        <header className="relative flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            {title != null && (
              <Heading className="iv-panel-title text-[15px] font-semibold text-iv-text flex items-center gap-2 leading-snug">
                {Icon && <Icon size={16} className={cn("shrink-0", iconClassName)} aria-hidden="true" />}
                <span className="truncate">{title}</span>
              </Heading>
            )}
            {subtitle != null && <p className="mt-1 text-xs text-iv-muted leading-relaxed">{subtitle}</p>}
          </div>
          {meta != null && <div className="shrink-0 flex items-center gap-2 text-xs text-iv-muted">{meta}</div>}
        </header>
      )}
      <div className="relative">{children}</div>
    </section>
  );
}

/**
 * Loading state in the panel material, the same height everywhere: a skeleton of the panel
 * that is coming (title, a few lines, a chart block) instead of a bare spinner, so the page
 * keeps its shape and the data lands where the eye already is. The sheen stops under reduced
 * motion. Pass `variant="spinner"` for small inline waits.
 */
export function PanelLoading({
  className,
  label = "Loading",
  variant = "skeleton",
}: {
  className?: string;
  label?: string;
  variant?: "skeleton" | "spinner";
}) {
  if (variant === "spinner") {
    return (
      <div
        className={cn("glass rounded-2xl flex items-center justify-center min-h-[12rem]", className)}
        role="status"
        aria-label={label}
      >
        <Loader2 className="h-6 w-6 animate-spin motion-reduce:animate-none text-iv-muted" aria-hidden="true" />
      </div>
    );
  }
  return (
    <div
      className={cn("glass rounded-2xl min-h-[12rem] p-5 sm:p-6 flex flex-col gap-3", className)}
      role="status"
      aria-label={label}
      aria-busy="true"
      data-testid="panel-skeleton"
    >
      <div className="iv-skeleton h-4 w-40 max-w-[60%] rounded-md" aria-hidden="true" />
      <div className="iv-skeleton h-3 w-64 max-w-[80%] rounded-md" aria-hidden="true" />
      <div className="iv-skeleton mt-2 flex-1 min-h-[6rem] w-full rounded-xl" aria-hidden="true" />
    </div>
  );
}

/** Empty / no-data state in the panel material. */
export function PanelEmpty({
  children,
  icon: Icon,
  className,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <div className={cn("glass rounded-2xl p-8 flex flex-col items-center justify-center gap-2 text-center", className)}>
      {Icon && <Icon size={20} className="text-iv-muted" aria-hidden="true" />}
      <div className="text-sm text-iv-muted max-w-prose">{children}</div>
    </div>
  );
}

/** Small pill used as Panel meta ("Latest", "Online", a count). */
export function PanelBadge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warning" | "danger" | "info" }) {
  const TONE = {
    neutral: "border-iv-border text-iv-muted",
    good: "border-iv-green/30 bg-iv-green/10 text-iv-green",
    warning: "border-iv-warning/30 bg-iv-warning/10 text-iv-warning",
    danger: "border-iv-danger/30 bg-iv-danger/10 text-iv-danger",
    info: "border-iv-cyan/30 bg-iv-cyan/10 text-iv-cyan",
  } as const;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums", TONE[tone])}>
      {children}
    </span>
  );
}

/** Labelled divider between groups of panels (replaces ad-hoc pills and emoji headings). */
export function SectionHeading({ icon: Icon, children, meta }: { icon?: LucideIcon; children: ReactNode; meta?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 pt-2">
      <h2 className="iv-stat-label text-iv-muted flex items-center gap-2">
        {Icon && <Icon size={14} aria-hidden="true" />}
        {children}
      </h2>
      {meta != null && <div className="text-xs text-iv-muted">{meta}</div>}
    </div>
  );
}
