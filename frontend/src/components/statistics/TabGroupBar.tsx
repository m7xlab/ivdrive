"use client";

import { useId, type CSSProperties } from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/cn";
import { TabIndicator } from "@/components/ui/TabIndicator";

export type TabDef = { id: string; label: string; icon: LucideIcon };

/**
 * Columns of a group on a phone: six tabs go three by two, four go two by two, so no row is left
 * with one stray tab. From `sm` up the tabs flow in one wrapping row and grow to fill it.
 */
export function phoneColumnsClass(count: number): string {
  return count % 3 === 0 ? "grid-cols-3" : "grid-cols-2";
}

/**
 * One group of statistics tabs. The selection is a pill that slides between tabs (and across
 * wrapped rows) instead of switching instantly; when the selection moves to the other group,
 * this group's pill fades out and that group's appears in place.
 *
 * With a `label` the group renders as a labelled segment (the label above its tabs), so the
 * statistics menu can sit its groups side by side.
 */
export function TabGroupBar({
  tabs,
  activeTab,
  onSelect,
  label,
  hint,
  className,
  style,
}: {
  tabs: TabDef[];
  activeTab: string;
  onSelect: (id: string) => void;
  label?: string;
  hint?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const labelId = useId();
  const activeHere = tabs.some((t) => t.id === activeTab) ? activeTab : null;
  const bar = (
    <div className={cn("relative grid gap-1.5 sm:flex sm:flex-wrap", phoneColumnsClass(tabs.length))}>
      <TabIndicator activeKey={activeHere} className="rounded-lg border border-iv-cyan/35 bg-iv-cyan/12" />
      {tabs.map((t) => {
        const selected = activeTab === t.id;
        return (
          <button
            type="button"
            key={t.id}
            data-tab-key={t.id}
            onClick={() => onSelect(t.id)}
            aria-current={selected ? "page" : undefined}
            className={cn(
              "iv-press relative inline-flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-[13px] font-medium border sm:flex-auto sm:px-3",
              // The pill draws the selected background; other tabs stay translucent so the
              // pill reads as passing under them while it slides.
              selected
                ? "bg-transparent text-iv-cyan border-transparent"
                : "bg-iv-surface/60 text-iv-muted border-transparent hover:border-iv-border hover:text-iv-text",
            )}
          >
            <t.icon size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
  if (!label) return bar;
  return (
    <div role="group" aria-labelledby={labelId} data-tab-group={label} className={cn("min-w-0", className)} style={style}>
      <p id={labelId} title={hint} className="iv-stat-label mb-2 px-0.5 text-iv-muted">
        {label}
      </p>
      {bar}
    </div>
  );
}
