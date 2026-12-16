"use client";

import { useEffect, useState, useCallback } from "react";
import { format, addDays } from "date-fns";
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
import { Panel, PanelEmpty, PanelLoading } from "@/components/ui/Panel";
import { CHART_COLORS, chartAxis, chartGrid, chartTooltip, chartValueAxis, lineSeries, seriesMotion } from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";

export interface MileageKMDashboardProps {
  vehicleId: string;
  dateRange: TimelineRange;
}

interface OdometerItem {
  captured_at: string;
  mileage_in_km: number;
}

interface StatisticsRow {
  period: string;
  drives_count: number;
  total_distance_km: number;
  time_driven_seconds: number;
  median_distance_km: number | null;
  charging_sessions_count: number;
  total_energy_kwh: number;
  time_charging_seconds: number;
}

function toISO(d: Date) {
  return d.toISOString();
}

/** Simple linear regression: returns [slope, intercept] for y = slope * x + intercept (x in ms). */
function linearRegression(
  points: { x: number; y: number }[]
): { slope: number; intercept: number } | null {
  if (points.length < 2) return null;
  const n = points.length;
  let sumX = 0,
    sumY = 0,
    sumXY = 0,
    sumXX = 0;
  for (const p of points) {
    sumX += p.x;
    sumY += p.y;
    sumXY += p.x * p.y;
    sumXX += p.x * p.x;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { slope, intercept };
}

const FORECAST_DAYS = 90;

export function MileageKMDashboard({ vehicleId, dateRange }: MileageKMDashboardProps) {
  const { formatDistance, distanceLabel, kmToDisplay } = useLocale();
  const reducedMotion = usePrefersReducedMotion();
  const [odometer, setOdometer] = useState<OdometerItem[]>([]);
  const [statsDaily, setStatsDaily] = useState<StatisticsRow[]>([]);
  const [loading, setLoading] = useState(true);

  const fromISO = toISO(dateRange.from);
  const toISOVal = toISO(dateRange.to);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      // v1.1.3 fix/statistics-period-limit-from-daterange: previously the stats
      // call used a fixed STATS_LOOKBACK_DAYS (90) window from `now`, completely
      // ignoring the user's selected dateRange. The forecast (avgDailyKm) then
      // used only the last 90 days even when the user was viewing a year of
      // odometer data, biasing the projection. Pass the user's actual dateRange
      // for both the limit and the window. If the user's window is shorter than
      // STATS_LOOKBACK_DAYS, the forecast will use whatever is available — the
      // user can pick a longer range for a more stable projection.
      const statsFrom = fromISO;
      const statsTo = toISOVal;
      const limit = calculateStatisticsLimit("day", statsFrom, statsTo);
      const [list, stats] = await Promise.all([
        api.getOdometer(vehicleId, 10000, fromISO, toISOVal),
        api.getStatistics(vehicleId, "day", limit, statsFrom, statsTo),
      ]);
      setOdometer(list ?? []);
      setStatsDaily(Array.isArray(stats) ? stats : []);
    } catch {
      setOdometer([]);
      setStatsDaily([]);
    } finally {
      setLoading(false);
    }
  }, [vehicleId, fromISO, toISOVal]);

  useEffect(() => {
    fetchData();
    const isLive = !toISOVal || new Date(toISOVal) >= new Date();
    if (!isLive) return;

    const interval = setInterval(fetchData, 60000);
    return () => clearInterval(interval);
  }, [fetchData, toISOVal]);

  if (loading) {
    return <PanelLoading label="Loading mileage data..." />;
  }

  if (odometer.length === 0) {
    return <PanelEmpty icon={Gauge}>No odometer data for this period.</PanelEmpty>;
  }

  const sorted = odometer.toSorted(
    (a, b) => new Date(a.captured_at).getTime() - new Date(b.captured_at).getTime()
  );
  const lastOdometerKm = sorted[sorted.length - 1].mileage_in_km;
  const lastOdometerTime = new Date(sorted[sorted.length - 1].captured_at);

  const actualData = sorted.map((o) => ({
    time: o.captured_at,
    label: format(new Date(o.captured_at), "d MMM yyyy"),
    mileage: o.mileage_in_km,
    forecast: null as number | null,
  }));

  const points = sorted.map((o) => ({
    x: new Date(o.captured_at).getTime(),
    y: o.mileage_in_km,
  }));
  const regression = linearRegression(points);

  // Usage-based forecast: average daily distance from Driving Statistics (per day)
  const totalKmOverPeriod =
    statsDaily.length > 0
      ? statsDaily.reduce((sum, r) => sum + r.total_distance_km, 0)
      : 0;
  const avgDailyKm =
    statsDaily.length > 0 ? totalKmOverPeriod / statsDaily.length : 0;
  const daysWithDistance = statsDaily.filter((r) => r.total_distance_km > 0);
  const useUsageModel = avgDailyKm > 0 && daysWithDistance.length >= 3;

  const forecastPoints: Array<{ time: string; label: string; mileage: number | null; forecast: number | null }> = [];
  if (useUsageModel) {
    forecastPoints.push({
      time: lastOdometerTime.toISOString(),
      label: format(lastOdometerTime, "d MMM yyyy"),
      mileage: null,
      forecast: Math.round(lastOdometerKm),
    });
    for (let i = 1; i <= FORECAST_DAYS; i += 7) {
      const t = addDays(lastOdometerTime, i);
      const predicted = lastOdometerKm + avgDailyKm * i;
      forecastPoints.push({
        time: t.toISOString(),
        label: format(t, "d MMM yyyy"),
        mileage: null,
        forecast: Math.round(predicted),
      });
    }
  } else if (regression) {
    const lastPoint = points[points.length - 1];
    const endTime = new Date(lastPoint.x);
    const connectValue = Math.round(regression.slope * lastPoint.x + regression.intercept);
    forecastPoints.push({
      time: endTime.toISOString(),
      label: format(endTime, "d MMM yyyy"),
      mileage: null,
      forecast: connectValue,
    });
    for (let i = 1; i <= FORECAST_DAYS; i += 7) {
      const t = addDays(endTime, i);
      const tMs = t.getTime();
      const predicted = regression.slope * tMs + regression.intercept;
      forecastPoints.push({
        time: t.toISOString(),
        label: format(t, "d MMM yyyy"),
        mileage: null,
        forecast: Math.round(predicted),
      });
    }
  }

  const combinedData = [
    ...actualData,
    ...forecastPoints,
  ].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

  const forecastCaption = useUsageModel
    ? `Forecast from average daily distance (${formatDistance(avgDailyKm, 1)}/day over the last ${statsDaily.length} days); cyan dashed = next ${FORECAST_DAYS} days.`
    : regression
      ? `Forecast: linear trend over the last ${points.length} readings (no daily stats yet); cyan dashed = next ${FORECAST_DAYS} days.`
      : null;

  return (
    <div className="space-y-6">
      <Panel title={`Mileage (${distanceLabel})`} icon={Gauge}>
        <div className="h-[320px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={combinedData}
              margin={{ top: 8, right: 8, left: 8, bottom: 0 }}
            >
              <CartesianGrid {...chartGrid} />
              <XAxis
                dataKey="time"
                tickFormatter={(v) => format(new Date(v), "d MMM")}
                {...chartAxis}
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
                  const p = payload[0].payload;
                  const value = p.mileage ?? p.forecast;
                  const isForecast = p.mileage == null && p.forecast != null;
                  return (
                    <div className="rounded-xl bg-iv-charcoal border border-iv-border px-3 py-2 shadow-xl tabular-nums">
                      <p className="text-xs text-iv-muted">{p.label}</p>
                      <p className="text-sm font-semibold text-iv-text">
                        {value != null ? formatDistance(value) : "—"}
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
