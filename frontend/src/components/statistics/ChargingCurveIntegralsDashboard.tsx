"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { Zap, Clock, BatteryWarning, BarChart3, Battery, Hourglass, Percent } from "lucide-react";
import { Panel, PanelLoading } from "@/components/ui/Panel";
import { StatCard, StatGrid } from "@/components/ui/StatCard";
import {
  axisLabel,
  BAR_RADIUS,
  CHART_COLORS,
  chartAxis,
  chartBarTooltip,
  chartGrid,
  chartLegend,
  chartMargin,
  chartTooltip,
  chartValueAxis,
  lineSeries,
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { formatSmartDuration } from "@/lib/format";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  LineChart,
  Line,
} from "recharts";

interface BracketData {
  label: string;
  energy_kwh: number;
  minutes: number;
  samples: number;
}

interface CurvePoint {
  soc_pct: number;
  avg_power_kw: number;
  max_power_kw: number;
  samples: number;
}

interface CCIResponse {
  curve: CurvePoint[];
  brackets: BracketData[];
  wasted_minutes_80_100: number;
  total_energy_kwh: number;
  total_minutes: number;
  wasted_pct: number;
}

export function ChargingCurveIntegralsDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange?: { from: Date; to: Date } }) {
  const [data, setData] = useState<CCIResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const reducedMotion = usePrefersReducedMotion();
  const fromISO = dateRange?.from?.toISOString();
  const toISO = dateRange?.to?.toISOString();

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const opts = fromISO && toISO ? { fromDate: fromISO, toDate: toISO } : undefined;
        const res = await api.getChargingCurveIntegralsV2(vehicleId, opts);
        setData(res);
      } catch (err) {
        console.error("Failed to fetch charging curve integrals", err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [vehicleId, fromISO, toISO]);

  if (loading) {
    return <PanelLoading className="mt-6" />;
  }

  if (!data || data.curve.length === 0) {
    return (
      <Panel title="Charging Curve Integrals" icon={Zap} iconClassName="text-iv-muted" className="mt-6">
        <p className="text-sm text-iv-muted">No charging curve data available.</p>
      </Panel>
    );
  }

  const chartData = data.brackets.map((b) => ({
    name: b.label,
    "Energy (kWh)": b.energy_kwh,
    "Time (min)": b.minutes,
  }));

  const wastedMinutes = data.wasted_minutes_80_100;
  const wastedPct = data.wasted_pct;
  const powerName = (name: string) => (name === "avg_power_kw" ? "Avg Power (kW)" : "Max Power (kW)");

  return (
    <div className="space-y-6 mt-6">
      {/* Summary cards */}
      <StatGrid cols={4}>
        <StatCard label="Total Energy" icon={Battery} tone="charging" accent="text-iv-cyan" value={parseFloat(data.total_energy_kwh.toFixed(2))} unit="kWh" />
        <StatCard label="Total Time" icon={Clock} tone="driving" accent="text-iv-text" value={formatSmartDuration(data.total_minutes)} />
        <StatCard label="Wasted (80-100%)" icon={Hourglass} tone="danger" accent="text-iv-red" value={formatSmartDuration(wastedMinutes)} />
        <StatCard label="Wasted %" icon={Percent} tone="warning" accent="text-iv-yellow" value={`${Math.min(100, wastedPct)}%`} />
      </StatGrid>

      {/* kW vs SoC% Line Chart */}
      <Panel title="Charging Power vs SoC" icon={BatteryWarning} iconClassName="text-iv-cyan">
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data.curve} margin={chartMargin({ yLabel: true, xLabel: true })}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="soc_pct" {...chartAxis} label={axisLabel("SoC %", "x")} />
              <YAxis {...chartValueAxis} label={axisLabel("Power (kW)", "y")} />
              <Tooltip
                {...chartTooltip}
                formatter={(value: number, name: string) => [value.toFixed(2), powerName(name)]}
                labelFormatter={(label) => `SoC: ${label}%`}
              />
              <Legend {...chartLegend} formatter={(value: string) => powerName(value)} />
              <Line type="monotone" dataKey="avg_power_kw" stroke={CHART_COLORS.driving} {...lineSeries} {...seriesMotion(reducedMotion)} name="avg_power_kw" />
              <Line type="monotone" dataKey="max_power_kw" stroke={CHART_COLORS.charging} {...lineSeries} strokeDasharray="5 5" {...seriesMotion(reducedMotion)} name="max_power_kw" />
            </LineChart>
          </ResponsiveContainer>
        </div>
        {/* Wasted time callout */}
        {wastedMinutes > 0 && (
          <div className="mt-4 bg-iv-danger/10 border border-iv-danger/30 rounded-xl p-4 flex items-center gap-3">
            <Clock className="h-5 w-5 text-iv-red flex-shrink-0" aria-hidden="true" />
            <p className="text-sm text-iv-text tabular-nums">
              <span className="font-semibold text-iv-red">{formatSmartDuration(wastedMinutes)} wasted on last 20%</span>
              <span className="text-iv-muted ml-2">(≈{Math.min(100, wastedPct)}% of total charging time)</span>
            </p>
          </div>
        )}
      </Panel>

      {/* Bar chart: energy and time per bracket */}
      <Panel title="Energy & Time by SoC Bracket" icon={BarChart3} iconClassName="text-iv-cyan">
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={chartMargin({ yLabel: true, rightAxis: true })}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="name" {...chartAxis} />
              <YAxis yAxisId="left" {...chartValueAxis} label={axisLabel("kWh", "y")} />
              <YAxis yAxisId="right" orientation="right" {...chartValueAxis} label={axisLabel("min", "y-right")} />
              <Tooltip {...chartBarTooltip} />
              <Legend {...chartLegend} />
              <Bar yAxisId="left" dataKey="Energy (kWh)" fill={CHART_COLORS.driving} radius={BAR_RADIUS} {...seriesMotion(reducedMotion)} />
              <Bar yAxisId="right" dataKey="Time (min)" fill={CHART_COLORS.accent} radius={BAR_RADIUS} {...seriesMotion(reducedMotion)} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Panel>
    </div>
  );
}
