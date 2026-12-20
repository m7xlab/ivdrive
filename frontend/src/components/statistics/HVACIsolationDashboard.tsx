"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { Gauge, ThermometerSnowflake } from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";

import { Panel, PanelLoading } from "@/components/ui/Panel";
import { SectionCollapsed, SectionFailed } from "./StatSection";
import {
  axisLabel,
  BAR_RADIUS,
  CHART_COLORS,
  chartAxis,
  chartBarTooltip,
  chartGrid,
  chartLegend,
  chartMargin,
  chartValueAxis,
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";

interface HVACMetric {
  speed_profile: string;
  avg_speed_desc: string;
  cold_trips: number;
  optimal_trips: number;
  optimal_kwh_100km: number;
  cold_kwh_100km: number;
  hvac_cost_kwh_100km: number;
  message: string;
}

interface HVACResponse {
  metrics: HVACMetric[];
  summary: string;
}

import { useLocale } from "@/lib/locale";
import { cToF, usesFahrenheit } from "@/lib/units";

export function HVACIsolationDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange?: { from: Date; to: Date } }) {
  const { formatConsumption, consumptionLabel, kwhPer100ToDisplay, unitSystem } = useLocale();
  const [data, setData] = useState<HVACResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const motion = seriesMotion(usePrefersReducedMotion());
  const fromISO = dateRange?.from?.toISOString();
  const toISO = dateRange?.to?.toISOString();

  useEffect(() => {
    const fetchHVAC = async () => {
      try {
        setLoading(true);
        const opts = fromISO && toISO ? { fromDate: fromISO, toDate: toISO } : undefined;
        const res = await api.getHVACIsolation(vehicleId, opts);
        setData(res);
      } catch (err) {
        console.error("Failed to fetch HVAC isolation data", err);
      } finally {
        setLoading(false);
      }
    };
    fetchHVAC();
  }, [vehicleId, fromISO, toISO]);

  if (loading) {
    return <PanelLoading />;
  }

  // The request failed (data never arrived): say so instead of claiming the period lacks data.
  if (!data) {
    return <SectionFailed title="HVAC isolation" />;
  }

  if (data.metrics.length === 0) {
    return <SectionCollapsed title="HVAC isolation" needs="trips in both cold and mild weather at similar speeds in this period" />;
  }

  // Format data for Recharts
  const optKey = usesFahrenheit(unitSystem)
    ? `Optimal (${Math.round(cToF(15))}-${Math.round(cToF(25))}°F)`
    : "Optimal (15-25°C)";
  const chartData = data.metrics.map((m) => ({
    name: `${m.speed_profile.charAt(0).toUpperCase() + m.speed_profile.slice(1)} (${m.avg_speed_desc})`,
    [optKey]: kwhPer100ToDisplay(m.optimal_kwh_100km),
    "HVAC Cost": kwhPer100ToDisplay(m.hvac_cost_kwh_100km),
  }));

  return (
    <div className="space-y-6">
      <Panel title="HVAC & Auxiliary Power Isolation" icon={ThermometerSnowflake} subtitle={data.summary}>
        <div className="h-80 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={chartMargin({ yLabel: true })}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="name" {...chartAxis} />
              <YAxis {...chartValueAxis} label={axisLabel(consumptionLabel, "y")} />
              <Tooltip {...chartBarTooltip} />
              <Legend {...chartLegend} />
              <Bar dataKey={optKey} stackId="a" fill={CHART_COLORS.charging} {...motion} />
              <Bar dataKey="HVAC Cost" stackId="a" fill={CHART_COLORS.heating} radius={BAR_RADIUS} {...motion} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Panel>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        {data.metrics.map((m) => (
          <Panel
            key={m.speed_profile}
            padding="compact"
            title={<span className="capitalize">{m.speed_profile} ({m.avg_speed_desc})</span>}
            icon={Gauge}
            className="flex flex-col"
          >
            <dl className="flex flex-col gap-2 text-sm">
              <div className="flex justify-between items-baseline gap-3">
                <dt className="text-iv-muted">Optimal Consumption:</dt>
                <dd className="font-medium text-iv-text tabular-nums">{formatConsumption(m.optimal_kwh_100km)}</dd>
              </div>
              <div className="flex justify-between items-baseline gap-3">
                <dt className="text-iv-muted">Cold Consumption:</dt>
                <dd className="font-medium text-iv-text tabular-nums">{formatConsumption(m.cold_kwh_100km)}</dd>
              </div>
              <div className="flex justify-between items-baseline gap-3 border-t border-iv-border pt-3 mt-1">
                <dt className="iv-stat-label text-iv-muted">HVAC Penalty:</dt>
                <dd className="iv-stat-value text-xl font-semibold text-[#f97316]">
                  +{formatConsumption(m.hvac_cost_kwh_100km)}
                </dd>
              </div>
            </dl>
            <div className="mt-4 pt-4 border-t border-iv-border/50">
              <p className="text-xs text-iv-muted italic mb-2">&ldquo;{m.message}&rdquo;</p>
              <p className="iv-stat-label text-[10px] text-iv-muted/70 tabular-nums">
                Sample Size: {m.cold_trips} Cold / {m.optimal_trips} Optimal Trips
              </p>
            </div>
          </Panel>
        ))}
      </div>
    </div>
  );
}
