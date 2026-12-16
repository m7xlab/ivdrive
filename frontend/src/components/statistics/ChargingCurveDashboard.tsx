"use client";

import { useEffect, useState, useCallback } from "react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import { Zap, Gauge, Clock, Hourglass, BatteryWarning } from "lucide-react";
import { Panel, PanelEmpty, PanelLoading } from "@/components/ui/Panel";
import { StatCard, StatGrid } from "@/components/ui/StatCard";
import {
  axisLabel,
  CHART_COLORS,
  chartAxis,
  chartGrid,
  chartMargin,
  chartTooltip,
  chartValueAxis,
  lineSeries,
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { statisticsApi } from "@/lib/api/statistics";
import { formatSmartDuration } from "@/lib/format";

interface CurvePoint {
  soc_pct: number;
  avg_power_kw: number;
  max_power_kw: number;
  samples: number;
}

interface ChargingCurveData {
  curve: CurvePoint[];
  brackets: Array<{ label: string; energy_kwh: number; minutes: number; samples: number }>;
  wasted_minutes_80_100: number;
  total_energy_kwh: number;
  total_minutes: number;
  wasted_pct: number;
  message?: string;
}

export function ChargingCurveDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange?: { from: Date; to: Date } }) {
  const [data, setData] = useState<ChargingCurveData | null>(null);
  const [loading, setLoading] = useState(true);
  const reducedMotion = usePrefersReducedMotion();

  const fromISO = dateRange?.from?.toISOString();
  const toISO = dateRange?.to?.toISOString();

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const json = await statisticsApi.getChargingCurveIntegralsV2(vehicleId, {
        fromDate: fromISO,
        toDate: toISO,
      });
      setData(json);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [vehicleId, fromISO, toISO]);

  useEffect(() => {
    fetchData();

  }, [fetchData]);

  if (loading) {
    return <PanelLoading />;
  }

  if (!data) {
    return <PanelEmpty>Failed to load charging curve data.</PanelEmpty>;
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-iv-muted">
        Charging power across different battery levels (SoC), highlighting the time spent charging the last 20%.
      </p>

      <StatGrid cols={4}>
        <StatCard
          label="Peak Power"
          icon={Zap}
          tone="charging"
          accent="text-iv-text"
          value={data.curve.length > 0 ? Math.max(...data.curve.map(p => p.max_power_kw)).toFixed(1) : 0}
          unit="kW"
          context="max observed"
        />
        <StatCard
          label="Avg Power"
          icon={Gauge}
          tone="driving"
          accent="text-iv-text"
          value={data.curve.length > 0
            ? (data.curve.reduce((s, p) => s + p.avg_power_kw, 0) / data.curve.length).toFixed(1)
            : 0}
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
          label="Time Wasted (80-100%)"
          icon={Hourglass}
          tone="danger"
          value={formatSmartDuration(data.wasted_minutes_80_100)}
          context={`${data.wasted_pct}% of total`}
        />
      </StatGrid>

      <Panel title="Charging Power Curve" icon={BatteryWarning} iconClassName="text-iv-green">
        {data.curve.length === 0 ? (
          <div className="py-8 text-center text-sm text-iv-muted">No curve data available.</div>
        ) : (
          <div className="h-[300px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.curve} margin={chartMargin({ yLabel: true, xLabel: true })}>
                <CartesianGrid {...chartGrid} />
                <XAxis dataKey="soc_pct" {...chartAxis} label={axisLabel("State of Charge (%)", "x")} />
                <YAxis {...chartValueAxis} label={axisLabel("Power (kW)", "y")} />
                <Tooltip
                  {...chartTooltip}
                  formatter={(value: number, name: string) => [value.toFixed(2), name === "avg_power_kw" ? "Avg Power (kW)" : "Max Power (kW)"]}
                  labelFormatter={(label) => `SoC: ${label}%`}
                />
                <Line type="monotone" dataKey="avg_power_kw" stroke={CHART_COLORS.driving} {...lineSeries} {...seriesMotion(reducedMotion)} name="avg_power_kw" />
                <Line type="monotone" dataKey="max_power_kw" stroke={CHART_COLORS.charging} {...lineSeries} strokeDasharray="5 5" {...seriesMotion(reducedMotion)} name="max_power_kw" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>
    </div>
  );
}
