"use client";

import type { ReactNode } from "react";
import { Info } from "lucide-react";

import { NO_DATA } from "@/lib/kpi";

interface KpiCardProps {
  title: string;
  icon?: ReactNode;
  /** Large faded icon in the top-right corner, like the Charging Mix / HVAC cards. */
  bgIcon?: ReactNode;
  /** Already formatted; null means the backend could not compute it and the card says so. */
  value: string | null;
  unit?: string;
  /** One line of context, e.g. "based on 110 trips". */
  context?: string | null;
  /** "How this is calculated", shown as a tooltip on the info icon. */
  how: string;
  /** Tailwind text colour for the value, e.g. "text-iv-cyan". */
  accent?: string;
}

/**
 * One small KPI tile for the vehicle page's period panel. A null value renders as "—  no data";
 * it never shows a number for a figure the backend did not compute.
 */
export function KpiCard({ title, icon, bgIcon, value, unit, context, how, accent = "text-iv-text" }: KpiCardProps) {
  const hasData = value !== null;
  return (
    <div className="glass p-4 rounded-2xl border border-iv-border relative overflow-hidden group" data-testid="kpi-card">
      {bgIcon && (
        <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition-opacity pointer-events-none" aria-hidden="true">
          {bgIcon}
        </div>
      )}
      <div className="flex items-start justify-between gap-2 relative">
        <h3 className="text-[11px] font-bold text-iv-muted uppercase tracking-wider flex items-center gap-1.5">
          {icon}
          {title}
        </h3>
        <span
          className="text-iv-muted/70 hover:text-iv-text cursor-help shrink-0"
          title={how}
          aria-label={`How ${title} is calculated: ${how}`}
          role="img"
        >
          <Info size={14} />
        </span>
      </div>
      <div className="flex items-baseline gap-1.5 mt-2">
        {hasData ? (
          <>
            <span className={`text-2xl font-bold ${accent}`}>{value}</span>
            {unit && <span className="text-xs text-iv-muted">{unit}</span>}
          </>
        ) : (
          <>
            <span className="text-2xl font-bold text-iv-muted">{NO_DATA}</span>
            <span className="text-xs text-iv-muted">no data</span>
          </>
        )}
      </div>
      {context && <div className="mt-2 text-[10px] text-iv-muted leading-snug">{context}</div>}
    </div>
  );
}
