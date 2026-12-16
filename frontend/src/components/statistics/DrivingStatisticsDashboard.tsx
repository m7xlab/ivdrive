"use client";

import { useEffect, useState, useCallback } from "react";
import { format, parseISO } from "date-fns";
import { Route, Zap, BatteryCharging, Timer, History, CalendarDays } from "lucide-react";
import { api } from "@/lib/api";
import type { TimelineRange } from "./StatisticsShell";
import { calculateStatisticsLimit } from "@/lib/periodLimit";
import { useLocale } from "@/lib/locale";
import { Panel, PanelBadge, PanelEmpty, PanelLoading } from "@/components/ui/Panel";
import { StatCard, StatGrid } from "@/components/ui/StatCard";
import type { StatTone } from "@/lib/statStyle";

export interface DrivingStatisticsDashboardProps {
  vehicleId: string;
  dateRange: TimelineRange;
  period?: "day" | "week" | "month" | "year";
}

interface StatisticsRow {
  period: string;
  drives_count: number;
  total_distance_km: number;
  time_driven_seconds: number;
  median_distance_km: number | null;
  charging_sessions_count: number;
  total_energy_kwh: number;
  total_kwh_consumed: number;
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

export function DrivingStatisticsDashboard({
  vehicleId,
  dateRange,
  period = "day",
}: DrivingStatisticsDashboardProps) {
  const { formatDistance } = useLocale();
  const [rows, setRows] = useState<StatisticsRow[]>([]);
  const [loading, setLoading] = useState(true);

  const fromISO = dateRange.from.toISOString();
  const toISO = dateRange.to.toISOString();

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      // v1.1.3 fix/statistics-period-limit-from-daterange: scale the API
      // limit to the user's selected dateRange + period so long windows
      // (e.g. "Last 1 year", period=day) don't silently collapse to the
      // most-recent 30 day-buckets. Backend caps at 365.
      const limit = calculateStatisticsLimit(period, fromISO, toISO);
      const list = await api.getStatistics(vehicleId, period, limit, fromISO, toISO);
      setRows(list ?? []);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [vehicleId, period, fromISO, toISO]);

  useEffect(() => {
    fetchData();
    const isLive = !toISO || new Date(toISO) >= new Date();
    if (!isLive) return;

    const interval = setInterval(fetchData, 60000);
    return () => clearInterval(interval);
  }, [fetchData, toISO]);

  const latestData = rows.length > 0 ? rows[0] : null;
  const historicalData = rows.length > 1 ? rows.slice(1) : [];

  if (loading) {
    return <PanelLoading />;
  }

  if (!latestData) {
    return <PanelEmpty icon={CalendarDays}>No data for the selected period.</PanelEmpty>;
  }

  const latestStats = [
    {
      label: "Distance",
      value: formatDistance(latestData.total_distance_km, 1),
      subValue: `${latestData.drives_count} drives`,
      icon: Route,
      tone: "driving" as StatTone,
    },
    {
      label: "Energy Used",
      value: `${latestData.total_kwh_consumed.toFixed(2)} kWh`,
      subValue: `${formatDuration(latestData.time_driven_seconds)} driven`,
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
  ];

  return (
    <div className="space-y-6">
      {/* Latest period */}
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

      {/* Historical Data */}
      {historicalData.length > 0 && (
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
                    <td className="px-2 py-2.5 text-right text-iv-text">{item.total_kwh_consumed.toFixed(2)} kWh</td>
                    <td className="px-2 py-2.5 text-right text-iv-text">{formatDuration(item.time_driven_seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}
