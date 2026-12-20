"use client";

import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/cn";
import { TabIndicator } from "@/components/ui/TabIndicator";

export type TabDef = { id: string; label: string; icon: LucideIcon };

/**
 * One group of statistics tabs. The selection is a pill that slides between tabs (and across
 * wrapped rows) instead of switching instantly; when the selection moves to the other group,
 * this group's pill fades out and that group's appears in place.
 */
export function TabGroupBar({
  tabs,
  activeTab,
  onSelect,
}: {
  tabs: TabDef[];
  activeTab: string;
  onSelect: (id: string) => void;
}) {
  const activeHere = tabs.some((t) => t.id === activeTab) ? activeTab : null;
  return (
    <div className="relative flex flex-wrap gap-1.5">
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
              "iv-press relative inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium border",
              // The pill draws the selected background; other tabs stay translucent so the
              // pill reads as passing under them while it slides.
              selected
                ? "bg-transparent text-iv-cyan border-transparent"
                : "bg-iv-surface/60 text-iv-muted border-transparent hover:border-iv-border hover:text-iv-text",
            )}
          >
            <t.icon size={14} className="shrink-0" aria-hidden="true" />
            <span>{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}
