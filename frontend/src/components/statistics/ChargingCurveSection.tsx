"use client";

import { useEffect, useState } from "react";
import { Zap, Gauge, Clock, Hourglass, BatteryWarning } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "@/lib/api";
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
import { curveAvgKw, curvePeakKw } from "@/lib/chargingCurve";
import { SectionCollapsed, isSectionEmpty } from "./StatSection";

interface CurvePoint {
  soc_pct: number;
  avg_power_kw: number;
  max_power_kw: number;
  samples: number;
}

interface BracketData {
  label: string;
  energy_kwh: number;
  minutes: number;
  samples: number;
}

interface ChargingCurveResponse {
  curve: CurvePoint[];
  brackets: BracketData[];
  wasted_minutes_80_100: number;
  total_energy_kwh: number;
  total_minutes: number;
  wasted_pct: number;
}

export const CHARGING_CURVE_NEEDS = "a DC session with power samples in this period";

const powerName = (name: string) => (name === "avg_power_kw" ? "Avg Power (kW)" : "Max Power (kW)");

/**
 * The charging curve of the period in one section: headline figures, power against SoC with the
 * time spent from 80 to 100 %, and energy and time per SoC bracket. It replaces the separate
 * Charging Curve and Curve Integrals pages, which fetched the same endpoint and drew the same curve.
 */
export function ChargingCurveSection({ vehicleId, dateRange }: { vehicleId: string; dateRange: { from: Date; to: Date } }) {
  const [data, setData] = useState<ChargingCurveResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const fromISO = dateRange.from.toISOString();
  const toISO = dateRange.to.toISOString();

  useEffect(() => {
    let cancelled = false;
    const fetchData = async () => {
      setLoading(true);
      try {
        const res = await api.getChargingCurveIntegralsV2(vehicleId, { fromDate: fromISO, toDate: toISO });
        if (!cancelled) {
          setData(res);
          setFailed(false);
        }
      } catch (err) {
        console.error("Failed to fetch charging curve", err);
        if (!cancelled) {
          setData(null);
          setFailed(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchData();
    return () => {
      cancelled = true;
    };
  }, [vehicleId, fromISO, toISO]);

  if (loading) {
    return <PanelLoading />;
  }

  if (failed) {
    return (
      <p data-section-collapsed="Charging curve" className="px-1 text-sm text-iv-muted">
        Charging curve: could not be loaded for this period.
      </p>
    );
  }

  if (!data || isSectionEmpty(data, data.curve)) {
    return <SectionCollapsed title="Charging curve" needs={CHARGING_CURVE_NEEDS} />;
  }

  const wastedMinutes = data.wasted_minutes_80_100;
  const wastedPct = Math.min(100, data.wasted_pct);
  const bracketData = data.brackets.map((b) => ({
    name: b.label,
    "Energy (kWh)": b.energy_kwh,
    "Time (min)": b.minutes,
  }));

  return (
    <div className="space-y-6">
      <StatGrid cols={4}>
        <StatCard
          label="Peak Power"
          icon={Zap}
          tone="charging"
          accent="text-iv-text"
          value={curvePeakKw(data.curve)}
          unit="kW"
          context="max observed"
        />
        <StatCard
          label="Avg Power"
          icon={Gauge}
          tone="driving"
          accent="text-iv-text"
          value={curveAvgKw(data.curve)}
          unit="kW"
          context="across whole curve"
        />
        <StatCard
          label="Total Time"
          icon={Clock}
          tone="driving"
          accent="text-iv-text"
          value={formatSmartDuration(data.total_minutes)}
          context={`${data.total_energy_kwh.toFixed(1)} kWh added`}
        />
        <StatCard
          label="Time 80–100 %"
          icon={Hourglass}
          tone="danger"
          value={formatSmartDuration(wastedMinutes)}
          context={`${wastedPct}% of total`}
        />
      </StatGrid>

      <Panel
        title="Charging power vs SoC"
        icon={BatteryWarning}
        iconClassName="text-iv-green"
        subtitle="Power at each battery level, with the energy and time spent in each SoC bracket."
      >
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data.curve} margin={chartMargin({ yLabel: true, xLabel: true })}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="soc_pct" {...chartAxis} label={axisLabel("State of Charge (%)", "x")} />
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

        {wastedMinutes > 0 && (
          <div className="mt-4 bg-iv-danger/10 border border-iv-danger/30 rounded-xl p-4 flex items-center gap-3">
            <Clock className="h-5 w-5 text-iv-red flex-shrink-0" aria-hidden="true" />
            <p className="text-sm text-iv-text tabular-nums">
              <span className="font-semibold text-iv-red">{formatSmartDuration(wastedMinutes)} spent from 80 to 100 %</span>
              <span className="text-iv-muted ml-2">(≈{wastedPct}% of total charging time)</span>
            </p>
          </div>
        )}

        {bracketData.length > 0 && (
          <div className="mt-6">
            <p className="iv-stat-label text-iv-muted mb-2">Energy &amp; time by SoC bracket</p>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={bracketData} margin={chartMargin({ yLabel: true, rightAxis: true })}>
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
          </div>
        )}
      </Panel>
    </div>
  );
}
