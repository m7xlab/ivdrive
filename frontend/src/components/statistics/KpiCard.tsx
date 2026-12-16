"use client";

import type { ReactElement } from "react";

import { StatCard } from "@/components/ui/StatCard";

interface KpiCardProps {
  title: string;
  icon?: ReactElement;
  /** Large faded icon in the top-right corner, like the Charging Mix / HVAC cards. */
  bgIcon?: ReactElement;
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
 * One small KPI tile for the vehicle page's period panel, drawn by the shared StatCard. A null
 * value renders as "—  no data"; it never shows a number for a figure the backend did not compute.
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
      accent={accent}
      size="sm"
      data-testid="kpi-card"
    />
  );
}
