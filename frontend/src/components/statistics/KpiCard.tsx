"use client";

import type { ReactElement } from "react";

import { StatCard } from "@/components/ui/StatCard";

interface KpiCardProps {
  title: string;
  icon?: ReactElement;
  /** Large faded icon in the top-right corner, like the detail cards below the KPIs. */
  bgIcon?: ReactElement;
  /** Already formatted; null means the backend could not compute it and the card says so. */
  value: string | null;
  unit?: string;
  /** One line of context, e.g. "based on 110 trips". */
  context?: string | null;
  /** "How this is calculated", shown in a popover from the info button in the bottom-right corner. */
  how: string;
  /** Tailwind text colour for the value, e.g. "text-iv-cyan". */
  accent?: string;
}

/**
 * One small KPI tile for the vehicle page's period panel, drawn by the shared StatCard. The page
 * does not render a KPI without a value (`hasKpiValue`); a null that still reaches the card shows
 * "—  no data", never a made-up number.
 */
export function KpiCard({ title, icon, bgIcon, value, unit, context, how, accent = "text-iv-text" }: KpiCardProps) {
  return (
    <StatCard
      label={title}
      icon={icon}
      bgIcon={bgIcon ?? false}
      value={value}
      unit={unit}
      context={context}
      how={how}
      infoPlacement="bottom"
      accent={accent}
      size="sm"
      data-testid="kpi-card"
    />
  );
}
