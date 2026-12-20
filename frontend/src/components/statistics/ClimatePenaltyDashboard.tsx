"use client";

import { useState, useEffect } from "react";
import { statisticsApi } from "@/lib/api/statistics";
import { Flame, Snowflake, Thermometer, LineChart as LineChartIcon } from "lucide-react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";

import { Panel, PanelLoading } from "@/components/ui/Panel";
import { SectionCollapsed, SectionFailed } from "./StatSection";
import { StatCard, StatGrid } from "@/components/ui/StatCard";
import {
  axisLabel,
  CHART_COLORS,
  chartAxis,
  chartGrid,
  chartLegend,
  chartMargin,
  chartTooltip,
  chartValueAxis,
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";

/* Heating is warm (orange), cooling is cold (cyan): CHART_COLORS.heating / .cooling, fixed on every page. */

interface ByTempState {
  avg_kwh_100km: number | null;
  trip_count: number;
}
interface ByTempRow {
  temperature: number;
  states: Record<string, ByTempState>;
}
interface ClimatePenaltyResponse {
  vehicle_id: string;
  baseline_kwh_100km: number | null;
  heating_avg_kwh_100km: number | null;
  cooling_avg_kwh_100km: number | null;
  heating_penalty_kwh_100km: number | null;
  cooling_penalty_kwh_100km: number | null;
  trips_heating: number;
  trips_cooling: number;
  trips_off: number;
  min_trips_threshold: number;
  by_temperature: ByTempRow[];
  summary: string;
}

import { useLocale } from "@/lib/locale";
import { cToF } from "@/lib/units";

export function ClimatePenaltyDashboard({
  vehicleId,
  dateRange,
}: {
  vehicleId: string;
  dateRange?: { from: Date; to: Date };
}) {
  const { formatConsumption, consumptionLabel, kwhPer100ToDisplay, usesFahrenheit } = useLocale();
  const [data, setData] = useState<ClimatePenaltyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const motion = seriesMotion(usePrefersReducedMotion());
  const fromISO = dateRange?.from?.toISOString();
  const toISO = dateRange?.to?.toISOString();

  useEffect(() => {
    const fetchClimate = async () => {
      try {
        setLoading(true);
        const opts = fromISO && toISO ? { fromDate: fromISO, toDate: toISO } : undefined;
        const res = await statisticsApi.getClimatePenalty(vehicleId, opts);
        setData(res);
      } catch (err) {
        console.error("Failed to fetch climate penalty data", err);
      } finally {
        setLoading(false);
      }
    };
    fetchClimate();
  }, [vehicleId, fromISO, toISO]);

  if (loading) {
    return <PanelLoading />;
  }

  // The request failed (data never arrived): say so instead of claiming the period lacks data.
  if (!data) {
    return <SectionFailed title="Climate penalty" />;
  }

  if (data.trips_heating + data.trips_cooling + data.trips_off === 0) {
    return <SectionCollapsed title="Climate penalty" needs="trips with a recorded climate state and outside temperature in this period" />;
  }

  const fmt = (v: number | null | undefined) =>
    v === null || v === undefined ? "—" : formatConsumption(v);

  // Chart: consumption vs temperature, separate lines per state
  const chartData = data.by_temperature.map((row) => ({
    temperature: usesFahrenheit ? Math.round(cToF(row.temperature)) : row.temperature,
    HEATING: row.states.HEATING?.avg_kwh_100km != null ? kwhPer100ToDisplay(row.states.HEATING.avg_kwh_100km) : null,
    COOLING: row.states.COOLING?.avg_kwh_100km != null ? kwhPer100ToDisplay(row.states.COOLING.avg_kwh_100km) : null,
    OFF: row.states.OFF?.avg_kwh_100km != null ? kwhPer100ToDisplay(row.states.OFF.avg_kwh_100km) : null,
  }));

  const totalTrips = data.trips_heating + data.trips_cooling + data.trips_off;
  const dataSufficient = data.trips_heating >= data.min_trips_threshold || data.trips_cooling >= data.min_trips_threshold;

  return (
    <div className="space-y-6">
      {/* Summary */}
      <Panel title="Climate Penalty Breakdown" icon={Thermometer}>
        <p className="text-sm text-iv-text leading-relaxed">{data.summary}</p>
        <p className="mt-1 text-xs text-iv-muted tabular-nums">
          {totalTrips} trips analyzed: {data.trips_heating} heating, {data.trips_cooling} cooling, {data.trips_off} climate off.{" "}
          Min {data.min_trips_threshold} HVAC-active trips required for a reliable penalty number.
        </p>
      </Panel>

      {/* KPI cards */}
      <StatGrid cols={3}>
        <StatCard
          icon={Flame}
          label="Heating Penalty"
          value={fmt(data.heating_penalty_kwh_100km)}
          context={
            data.heating_penalty_kwh_100km === null
              ? `${data.trips_heating} heating trip${data.trips_heating === 1 ? "" : "s"} (need ≥${data.min_trips_threshold})`
              : `vs ${fmt(data.baseline_kwh_100km)} baseline`
          }
          tone="heating"
          accent={data.heating_penalty_kwh_100km && data.heating_penalty_kwh_100km > 0 ? "text-[#f97316]" : "text-iv-text"}
        />
        <StatCard
          icon={Snowflake}
          label="Cooling Penalty"
          value={fmt(data.cooling_penalty_kwh_100km)}
          context={
            data.cooling_penalty_kwh_100km === null
              ? `${data.trips_cooling} cooling trip${data.trips_cooling === 1 ? "" : "s"} (need ≥${data.min_trips_threshold})`
              : `vs ${fmt(data.baseline_kwh_100km)} baseline`
          }
          tone="cooling"
          accent={data.cooling_penalty_kwh_100km && data.cooling_penalty_kwh_100km > 0 ? "text-[#00D4FF]" : "text-iv-text"}
        />
        <StatCard
          icon={Thermometer}
          label="Baseline (Climate Off)"
          value={fmt(data.baseline_kwh_100km)}
          context={`${data.trips_off} trips — no HVAC active`}
          tone="neutral"
        />
      </StatGrid>

      {/* Chart */}
      {chartData.length > 0 ? (
        <Panel title="Consumption by Outside Temperature & HVAC State" icon={LineChartIcon}>
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={chartMargin({ yLabel: true, xLabel: true })}>
                <CartesianGrid {...chartGrid} />
                <XAxis
                  dataKey="temperature"
                  {...chartAxis}
                  label={axisLabel(usesFahrenheit ? "Outside °F" : "Outside °C", "x")}
                />
                <YAxis {...chartValueAxis} label={axisLabel(consumptionLabel, "y")} />
                <Tooltip {...chartTooltip} />
                <Legend {...chartLegend} />
                <Line
                  type="monotone"
                  dataKey="HEATING"
                  stroke={CHART_COLORS.heating}
                  strokeWidth={2.5}
                  dot={{ r: 3 }}
                  connectNulls
                  name="Heating active"
                  {...motion}
                />
                <Line
                  type="monotone"
                  dataKey="COOLING"
                  stroke={CHART_COLORS.cooling}
                  strokeWidth={2.5}
                  dot={{ r: 3 }}
                  connectNulls
                  name="Cooling active"
                  {...motion}
                />
                <Line
                  type="monotone"
                  dataKey="OFF"
                  stroke={CHART_COLORS.charging}
                  strokeWidth={2}
                  dot={{ r: 2 }}
                  strokeDasharray="4 4"
                  connectNulls
                  name="Climate off (baseline)"
                  {...motion}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          {!dataSufficient && (
            <p className="text-xs text-iv-muted italic mt-3">
              Penalty numbers suppressed when sample size is small — more trips with active climate will give a reliable number.
            </p>
          )}
        </Panel>
      ) : (
        <SectionCollapsed title="Consumption by outside temperature" needs="trips with an outside temperature reading in this period" />
      )}
    </div>
  );
}
