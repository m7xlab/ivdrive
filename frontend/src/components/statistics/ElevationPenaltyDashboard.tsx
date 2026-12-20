"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { BarChart3, Mountain, Route, TrendingDown, TrendingUp } from "lucide-react";
import { Panel, PanelLoading } from "@/components/ui/Panel";
import { SectionCollapsed, SectionFailed } from "./StatSection";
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

interface ElevationTrip {
  trip_id: number;
  start_date: string | null;
  distance_km: number;
  start_elevation_m: number;
  end_elevation_m: number;
  elevation_change_m: number;
  uphill_kwh_per_100km: number;
  downhill_kwh_per_100km: number;
  net_energy_kwh: number;
}

interface ElevationPenaltyResponse {
  trips: ElevationTrip[];
  summary: {
    total_trips: number;
    total_uphill_kwh: number;
    total_downhill_kwh: number;
    net_energy_kwh: number;
  };
}

import { TimelineRange } from "./StatisticsShell";
import { useLocale } from "@/lib/locale";

export function ElevationPenaltyDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  const { consumptionLabel, kwhPer100ToDisplay } = useLocale();
  const [data, setData] = useState<ElevationPenaltyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const motion = seriesMotion(usePrefersReducedMotion());

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const fromStr = dateRange?.from?.toISOString();
        const toStr = dateRange?.to?.toISOString();
        const res = await api.getElevationPenalty(vehicleId, fromStr, toStr);
        setData(res);
      } catch (err) {
        console.error("Failed to fetch elevation penalty", err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [vehicleId, dateRange]);

  if (loading) {
    return <PanelLoading />;
  }

  // The request failed (data never arrived): say so instead of claiming the period lacks data.
  if (!data) {
    return <SectionFailed title="Elevation" />;
  }

  if (data.trips.length === 0) {
    return <SectionCollapsed title="Elevation" needs="trips with start and end elevation in this period" />;
  }

  const chartData = data.trips.map((t) => ({
    date: t.start_date ? new Date(t.start_date).toLocaleDateString() : "?",
    distance: t.distance_km,
    uphill: kwhPer100ToDisplay(t.uphill_kwh_per_100km),
    downhill: kwhPer100ToDisplay(t.downhill_kwh_per_100km),
    net: t.net_energy_kwh,
    elev_change: t.elevation_change_m,
  }));

  const s = data.summary;

  return (
    <div className="space-y-6">
      {/* Summary cards */}
      <StatGrid cols={4}>
        <StatCard label="Trips Analyzed" icon={Route} value={s.total_trips} />
        <StatCard label="Uphill Cost" icon={TrendingUp} accent="text-iv-red" value={s.total_uphill_kwh} unit="kWh" />
        <StatCard label="Regen Gained" icon={TrendingDown} tone="charging" value={s.total_downhill_kwh} unit="kWh" />
        <StatCard
          label="Net Cost"
          icon={Mountain}
          accent={s.net_energy_kwh > 0 ? "text-iv-red" : "text-iv-green"}
          value={s.net_energy_kwh}
          unit="kWh"
        />
      </StatGrid>

      {/* Energy breakdown chart */}
      <Panel title="Uphill vs Downhill Energy per Trip" icon={BarChart3}>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={chartMargin({ yLabel: true })}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="date" {...chartAxis} />
              <YAxis {...chartValueAxis} label={axisLabel(consumptionLabel, "y")} />
              <Tooltip {...chartBarTooltip} />
              <Legend {...chartLegend} />
              <Bar dataKey="uphill" stackId="a" fill={CHART_COLORS.danger} name="Uphill Cost" {...motion} />
              <Bar dataKey="downhill" stackId="a" fill={CHART_COLORS.charging} name="Regen Gained" radius={BAR_RADIUS} {...motion} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Panel>

      {/* Elevation change chart */}
      <Panel title="Net Elevation Change per Trip (m)" icon={Mountain}>
        <div className="h-48 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={chartMargin()}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="date" {...chartAxis} />
              <YAxis {...chartValueAxis} />
              <Tooltip {...chartTooltip} />
              <Line type="monotone" dataKey="elev_change" stroke={CHART_COLORS.driving} {...lineSeries} dot={{ r: 3 }} {...motion} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Panel>
    </div>
  );
}
