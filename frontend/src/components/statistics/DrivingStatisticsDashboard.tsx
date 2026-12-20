"use client";

import { useCallback, useState, type ReactNode } from "react";
import { format, parseISO } from "date-fns";
import { Route, Zap, BatteryCharging, Timer, History, CalendarDays, BarChart3 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "@/lib/api";
import type { TimelineRange } from "./StatisticsShell";
import { calculateStatisticsLimit } from "@/lib/periodLimit";
import { useLocale } from "@/lib/locale";
import { Panel, PanelBadge, PanelLoading } from "@/components/ui/Panel";
import { SectionCollapsed, SectionFailed } from "./StatSection";
import { StatCard, StatGrid } from "@/components/ui/StatCard";
import type { StatTone } from "@/lib/statStyle";
import { cn } from "@/lib/cn";
import {
  axisLabel,
  BAR_RADIUS,
  CHART_COLORS,
  chartAxis,
  chartBarTooltip,
  chartGrid,
  chartMargin,
  chartValueAxis,
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { isLiveWindow, usePolledData } from "@/lib/hooks/use-polled-data";
import { drivingChartRows, hasMetricData, type DrivingBar, type DrivingMetric } from "@/lib/drivingDaily";
import { energyCoverageText } from "@/lib/energyCoverage";

export interface DrivingStatisticsDashboardProps {
  vehicleId: string;
  dateRange: TimelineRange;
  period?: "day" | "week" | "month" | "year";
  /** Drawn after the daily chart and before the history table (the Driving page puts the odometer here). */
  odometer?: ReactNode;
}

interface StatisticsRow {
  period: string;
  drives_count: number;
  total_distance_km: number;
  time_driven_seconds: number;
  median_distance_km: number | null;
  charging_sessions_count: number;
  total_energy_kwh: number;
  /** null when the period's trips carry no kWh figure. */
  total_kwh_consumed: number | null;
  /** Drives whose energy is known; fewer than drives_count means the sum is partial. */
  energy_drives_count?: number;
  time_charging_seconds: number;
}

function formatDuration(seconds: number): string {
  if (seconds <= 0 || !Number.isFinite(seconds)) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${Math.round(seconds)}s`;
}

function formatPeriodLabel(iso: string, period: string): string {
  try {
    const d = parseISO(iso.replace("Z", "+00:00"));
    switch (period) {
      case "year":
        return format(d, "yyyy");
      case "month":
        return format(d, "MMM yyyy");
      case "week":
        return `Week ${format(d, "I, MMM d")}`;
      default:
        return format(d, "MMMM d, yyyy");
    }
  } catch {
    return iso;
  }
}

function formatKwh(kwh: number | null | undefined): string | null {
  return kwh != null && Number.isFinite(kwh) ? `${kwh.toFixed(2)} kWh` : null;
}

const METRICS: Array<{ id: DrivingMetric; label: string }> = [
  { id: "distance", label: "Distance" },
  { id: "energy", label: "Energy used" },
];

function DailyDrivingChart({ bars, period }: { bars: DrivingBar[]; period: string }) {
  const { formatDistance, kmToDisplay, distanceLabel } = useLocale();
  const reducedMotion = usePrefersReducedMotion();
  const [metric, setMetric] = useState<DrivingMetric>("distance");

  const data = bars.map((b) => ({
    t: b.t,
    drives: b.drives,
    value: metric === "distance" ? (b.distanceKm != null ? kmToDisplay(b.distanceKm) : null) : b.energyKwh,
    raw: b,
  }));
  const hasData = hasMetricData(bars, metric);
  const tickFormat = period === "month" ? "MMM yy" : period === "year" ? "yyyy" : "d MMM";
  const title = period === "day" ? "Per day" : `Per ${period}`;

  return (
    <Panel
      title={title}
      icon={BarChart3}
      meta={
        <div role="group" aria-label="Chart metric" className="inline-flex rounded-full border border-iv-border p-0.5">
          {METRICS.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={metric === m.id}
              onClick={() => setMetric(m.id)}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors motion-reduce:transition-none",
                metric === m.id ? "bg-iv-cyan/15 text-iv-cyan" : "text-iv-muted hover:text-iv-text",
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      }
    >
      {hasData ? (
        <div className="h-[240px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={chartMargin({ yLabel: true })}>
              <CartesianGrid {...chartGrid} />
              <XAxis {...chartAxis} dataKey="t" tickFormatter={(v: number) => format(new Date(v), tickFormat)} />
              <YAxis
                {...chartValueAxis}
                label={axisLabel(metric === "distance" ? distanceLabel : "kWh", "y")}
                allowDecimals={metric === "energy"}
              />
              <Tooltip
                {...chartBarTooltip}
                labelFormatter={(v: number) => format(new Date(v), period === "day" ? "EEE d MMM yyyy" : tickFormat)}
                formatter={(_value: number, _name: string, item: { payload?: (typeof data)[number] }) => {
                  const b = item.payload?.raw;
                  const label = metric === "distance" ? "Distance" : "Energy used";
                  if (!b) return ["— no data", label];
                  if (b.drives == null) return ["No trips recorded", label];
                  const v = metric === "distance" ? (b.distanceKm != null ? formatDistance(b.distanceKm, 1) : null) : formatKwh(b.energyKwh);
                  return [`${v ?? "— no data"} · ${b.drives} drive${b.drives === 1 ? "" : "s"}`, label];
                }}
              />
              <Bar
                dataKey="value"
                name={metric === "distance" ? "Distance" : "Energy used"}
                fill={CHART_COLORS.driving}
                radius={BAR_RADIUS}
                maxBarSize={36}
                {...seriesMotion(reducedMotion)}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="py-8 text-center text-sm text-iv-muted">
          {metric === "energy" ? "— no data: these trips carry no energy figure." : "— no data"}
        </p>
      )}
    </Panel>
  );
}

export function DrivingStatisticsDashboard({
  vehicleId,
  dateRange,
  period = "day",
  odometer,
}: DrivingStatisticsDashboardProps) {
  const { formatDistance } = useLocale();

  const fromISO = dateRange.from.toISOString();
  const toISO = dateRange.to.toISOString();

  const fetchData = useCallback(async (): Promise<StatisticsRow[]> => {
    // v1.1.3: the limit scales with the selected window and period, so a long window does not
    // collapse to the most recent 30 buckets. Backend caps at 365.
    const limit = calculateStatisticsLimit(period, fromISO, toISO);
    const list = await api.getStatistics(vehicleId, period, limit, fromISO, toISO);
    return Array.isArray(list) ? list : [];
  }, [vehicleId, period, fromISO, toISO]);

  // A refresh swaps the rows in place; it never unmounts the chart (see usePolledData).
  const { data, loading } = usePolledData(`${vehicleId}|${period}|${fromISO}|${toISO}`, fetchData, isLiveWindow(toISO));
  const rows = data ?? [];

  const latestData = !loading && rows.length > 0 ? rows[0] : null;
  const historicalData = latestData && rows.length > 1 ? rows.slice(1) : [];
  const bars = latestData
    ? drivingChartRows(rows, period === "day" ? { from: dateRange.from, to: dateRange.to } : undefined)
    : [];
  const latestStats = latestData ? [
    {
      label: "Distance",
      value: formatDistance(latestData.total_distance_km, 1),
      subValue: `${latestData.drives_count} drives`,
      icon: Route,
      tone: "driving" as StatTone,
    },
    {
      label: "Energy Used",
      value: formatKwh(latestData.total_kwh_consumed),
      subValue: energyCoverageText(latestData) ?? `${formatDuration(latestData.time_driven_seconds)} driven`,
      icon: Zap,
      tone: "driving" as StatTone,
    },
    {
      label: "Energy Charged",
      value: `${latestData.total_energy_kwh.toFixed(2)} kWh`,
      subValue: `${latestData.charging_sessions_count} charges`,
      icon: BatteryCharging,
      tone: "charging" as StatTone,
    },
    {
      label: "Time Charging",
      value: formatDuration(latestData.time_charging_seconds),
      subValue: null,
      icon: Timer,
      tone: "charging" as StatTone,
    },
  ] : [];

  // One layout for every state, so the odometer keeps its place (and stays mounted, fetching in
  // parallel) while the statistics load, fail or come back empty (review of #284).
  return (
    <div className="space-y-6">
      {loading ? (
        <PanelLoading />
      ) : !latestData ? (
        data == null ? (
          <SectionFailed title="Driving summary" />
        ) : (
          <SectionCollapsed title="Driving summary" needs="at least one drive in this period" />
        )
      ) : (
        <Panel
          title={formatPeriodLabel(latestData.period, period)}
          icon={CalendarDays}
          meta={<PanelBadge>Latest</PanelBadge>}
        >
          <StatGrid cols={4}>
            {latestStats.map((stat) => (
              <StatCard
                key={stat.label}
                label={stat.label}
                icon={stat.icon}
                tone={stat.tone}
                accent="text-iv-text"
                value={stat.value}
                context={stat.subValue}
              />
            ))}
          </StatGrid>
        </Panel>
      )}

      {bars.length > 1 ? <DailyDrivingChart bars={bars} period={period} /> : null}

      {odometer}

      {historicalData.length > 0 ? (
        <Panel title="Historical Data" icon={History} padding="default">
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-[32rem] text-sm">
              <thead>
                <tr className="text-left">
                  <th scope="col" className="iv-stat-label text-iv-muted px-2 pb-2 font-semibold">Period</th>
                  <th scope="col" className="iv-stat-label text-iv-muted px-2 pb-2 font-semibold text-right">Distance</th>
                  <th scope="col" className="iv-stat-label text-iv-muted px-2 pb-2 font-semibold text-right">Energy Used</th>
                  <th scope="col" className="iv-stat-label text-iv-muted px-2 pb-2 font-semibold text-right">Time Driven</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {historicalData.map((item) => (
                  <tr key={item.period} className="border-t border-iv-border/60">
                    <td className="px-2 py-2.5 font-medium text-iv-text whitespace-nowrap">{formatPeriodLabel(item.period, period)}</td>
                    <td className="px-2 py-2.5 text-right text-iv-text">{formatDistance(item.total_distance_km, 1)}</td>
                    <td className="px-2 py-2.5 text-right text-iv-text">
                      {formatKwh(item.total_kwh_consumed) ?? <span className="text-iv-muted">— no data</span>}
                      {energyCoverageText(item) && <span className="block text-[10px] text-iv-muted">{energyCoverageText(item)}</span>}
                    </td>
                    <td className="px-2 py-2.5 text-right text-iv-text">{formatDuration(item.time_driven_seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
