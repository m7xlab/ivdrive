"use client";

import { useCallback } from "react";
import { format } from "date-fns";
import { Gauge, TrendingUp } from "lucide-react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import { api } from "@/lib/api";
import { calculateStatisticsLimit } from "@/lib/periodLimit";
import type { TimelineRange } from "./StatisticsShell";
import { useLocale } from "@/lib/locale";
import { Panel, PanelLoading } from "@/components/ui/Panel";
import { SectionCollapsed, SectionFailed } from "./StatSection";
import { CHART_COLORS, chartAxis, chartGrid, chartTooltip, chartValueAxis, lineSeries, seriesMotion } from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { isLiveWindow, usePolledData } from "@/lib/hooks/use-polled-data";
import { buildMileageSeries, forecastHorizonDays, windowCalendarDays, type MileagePoint, type OdometerReading } from "@/lib/mileageForecast";

export interface MileageKMDashboardProps {
  vehicleId: string;
  dateRange: TimelineRange;
}

interface StatisticsRow {
  period: string;
  total_distance_km: number | null;
}

interface MileageData {
  odometer: OdometerReading[];
  statsDaily: StatisticsRow[];
}

export function MileageKMDashboard({ vehicleId, dateRange }: MileageKMDashboardProps) {
  const { formatDistance, distanceLabel, kmToDisplay } = useLocale();
  const reducedMotion = usePrefersReducedMotion();

  const fromISO = dateRange.from.toISOString();
  const toISOVal = dateRange.to.toISOString();

  // The forecast's daily average uses the same window as the odometer readings (v1.1.3: it used
  // to look back a fixed 90 days from now, whatever period was selected).
  const fetchData = useCallback(async (): Promise<MileageData> => {
    const limit = calculateStatisticsLimit("day", fromISO, toISOVal);
    const [list, stats] = await Promise.all([
      api.getOdometer(vehicleId, 10000, fromISO, toISOVal),
      api.getStatistics(vehicleId, "day", limit, fromISO, toISOVal),
    ]);
    return {
      odometer: Array.isArray(list) ? list : [],
      statsDaily: Array.isArray(stats) ? stats : [],
    };
  }, [vehicleId, fromISO, toISOVal]);

  // A refresh swaps the data in place and never unmounts the chart (see usePolledData).
  const { data, loading } = usePolledData(
    `${vehicleId}|${fromISO}|${toISOVal}`,
    fetchData,
    isLiveWindow(toISOVal),
  );

  if (loading) {
    return <PanelLoading label="Loading mileage data..." />;
  }

  const series = buildMileageSeries(
    data?.odometer ?? [],
    (data?.statsDaily ?? []).map((r) => r.total_distance_km),
    forecastHorizonDays(fromISO, toISOVal),
    windowCalendarDays(dateRange.from, dateRange.to),
  );

  if (data == null) {
    return <SectionFailed title="Odometer" />;
  }

  if (series.readings === 0) {
    return <SectionCollapsed title="Odometer" needs="odometer readings in this period" />;
  }

  const horizon = series.horizonDays;
  const forecastCaption =
    series.model === "usage" && series.avgDailyKm != null
      ? `Forecast from average daily distance (${formatDistance(series.avgDailyKm, 1)}/day over the last ${series.statsDays} days); cyan dashed = next ${horizon} days.`
      : series.model === "trend"
        ? `Forecast: linear trend over the last ${series.readings} readings (no daily stats yet); cyan dashed = next ${horizon} days.`
        : null;

  return (
    <div className="space-y-6">
      <Panel title={`Odometer (${distanceLabel})`} icon={Gauge}>
        <div className="h-[320px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={series.points}
              margin={{ top: 8, right: 8, left: 8, bottom: 0 }}
            >
              <CartesianGrid {...chartGrid} />
              {/* A time axis: readings and forecast are placed by date, not one slot per point. */}
              <XAxis
                {...chartAxis}
                dataKey="t"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickFormatter={(v: number) => format(new Date(v), "d MMM")}
              />
              <YAxis
                {...chartValueAxis}
                tickFormatter={(v) => {
                  const display = kmToDisplay(v);
                  return display >= 1000 ? `${(display / 1000).toFixed(0)}k` : `${Math.round(display)}`;
                }}
                domain={["auto", "auto"]}
              />
              <Tooltip
                cursor={chartTooltip.cursor}
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as MileagePoint;
                  const value = p.mileage ?? p.forecast;
                  const isForecast = p.mileage == null && p.forecast != null;
                  return (
                    <div className="rounded-xl bg-iv-charcoal border border-iv-border px-3 py-2 shadow-xl tabular-nums">
                      <p className="text-xs text-iv-muted">{format(new Date(p.t), "d MMM yyyy")}</p>
                      <p className="text-sm font-semibold text-iv-text">
                        {value != null ? formatDistance(value) : "— no data"}
                        {isForecast ? (
                          <span className="ml-2 text-iv-cyan text-xs">(forecast)</span>
                        ) : null}
                      </p>
                    </div>
                  );
                }}
              />
              <Line
                type="monotone"
                dataKey="mileage"
                name="Mileage"
                stroke="var(--iv-green)"
                {...lineSeries}
                dot={{ r: 2.5, strokeWidth: 0, fill: "var(--iv-green)" }}
                connectNulls
                {...seriesMotion(reducedMotion)}
              />
              <Line
                type="monotone"
                dataKey="forecast"
                name="Forecast"
                stroke={CHART_COLORS.driving}
                {...lineSeries}
                strokeDasharray="5 5"
                dot={false}
                connectNulls
                {...seriesMotion(reducedMotion)}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
        {forecastCaption && (
          <p className="text-xs text-iv-muted mt-3 flex items-center gap-1.5 tabular-nums">
            <TrendingUp size={12} aria-hidden="true" />
            {forecastCaption}
          </p>
        )}
      </Panel>
    </div>
  );
}
