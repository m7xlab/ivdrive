"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { Map } from "lucide-react";
import { Panel, PanelLoading } from "@/components/ui/Panel";
import { SectionCollapsed, SectionFailed } from "./StatSection";
import { axisLabel, chartAxis, chartBarTooltip, chartGrid, chartValueAxis, seriesMotion } from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";

interface RouteData {
  route_key: string;
  start_location: string;
  end_location: string;
  trip_count: number;
  avg_kwh_100km: number;
  min_kwh_100km: number;
  max_kwh_100km: number;
  avg_temp_celsius: number | null;
  total_distance_km: number;
  efficiency_score: number;
}

interface RouteEfficiencyResponse {
  routes: RouteData[];
  total_routes: number;
}

import { TimelineRange } from "./StatisticsShell";
import { useLocale } from "@/lib/locale";

export function RouteEfficiencyDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  const { formatDistance, consumptionLabel, kwhPer100ToDisplay } = useLocale();
  const [data, setData] = useState<RouteEfficiencyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const motion = seriesMotion(usePrefersReducedMotion());

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const fromStr = dateRange?.from?.toISOString();
        const toStr = dateRange?.to?.toISOString();
        const res = await api.getRouteEfficiency(vehicleId, fromStr, toStr);
        setData(res);
      } catch (err) {
        console.error("Failed to fetch route efficiency", err);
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
    return <SectionFailed title="Route efficiency" />;
  }

  if (data.routes.length === 0) {
    return <SectionCollapsed title="Route efficiency" needs="repeated trips between the same places in this period" />;
  }

  // Truncate route label to first line (street name only), cap length
  const truncateRoute = (label: string, maxLen = 28) => {
    const firstLine = label.split("\n")[0];
    return firstLine.length > maxLen ? firstLine.slice(0, maxLen - 1) + "…" : firstLine;
  };


  const chartData = data.routes.slice(0, 15).map((r) => ({
    route: truncateRoute(r.route_key, 22),
    fullRoute: r.route_key.split("->").join(" → "),
    avg: kwhPer100ToDisplay(r.avg_kwh_100km),
    score: r.efficiency_score,
    trips: r.trip_count,
    distance: r.total_distance_km,
  }));


  // Color: green≥70 / yellow≥40 / red<40 — always dark enough for both modes
  const getBarColor = (score: number) => {
    if (score >= 70) return "#22c55e";
    if (score >= 40) return "#eab308";
    return "#ef4444";
  };

  return (
    <div className="space-y-6">
      <Panel
        title="Route Efficiency Profiling"
        icon={Map}
        subtitle={<>Top {Math.min(data.routes.length, 20)} routes by trip frequency. Efficiency Score: 100 = best (lowest {consumptionLabel}).</>}
      >
        {/* Top 20 routes bar chart */}
        <div className="h-96 w-full mb-6">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} layout="vertical" margin={{ top: 8, right: 16, left: 8, bottom: 16 }}>
              <CartesianGrid {...chartGrid} vertical horizontal={false} />
              <XAxis type="number" {...chartAxis} domain={[0, "auto"]} label={axisLabel(consumptionLabel, "x")} />
              <YAxis type="category" dataKey="route" {...chartValueAxis} width={150} interval={0} minTickGap={0} />
              <Tooltip
                {...chartBarTooltip}
                labelStyle={{ ...chartBarTooltip.labelStyle, wordBreak: "break-word", whiteSpace: "normal" }}
                formatter={(value: number, name: string) => [value, name]}
              />
              <Bar dataKey="avg" name={`Avg ${consumptionLabel}`} radius={[0, 4, 4, 0]} barSize={14} {...motion}>
                {chartData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={getBarColor(entry.score)} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* Route details table */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead>
              <tr className="border-b border-iv-border">
                <th className="iv-stat-label text-left text-iv-muted p-2">Route</th>
                <th className="iv-stat-label text-center text-iv-muted p-2">Trips</th>
                <th className="iv-stat-label text-center text-iv-muted p-2">Distance</th>
                <th className="iv-stat-label text-center text-iv-muted p-2">Avg {consumptionLabel}</th>
                <th className="iv-stat-label text-center text-iv-muted p-2">Range</th>
                <th className="iv-stat-label text-center text-iv-muted p-2">Score</th>
              </tr>
            </thead>
            <tbody>
              {data.routes.map((route) => (
                <tr key={route.route_key} className="border-t border-iv-border/50 hover:bg-iv-surface/30 transition-colors motion-reduce:transition-none">
                  <td className="p-2 text-iv-text">
                    <span className="text-iv-cyan">{route.start_location.split(",")[0]}</span>
                    {" → "}
                    <span className="text-iv-cyan">{route.end_location.split(",")[0]}</span>
                  </td>
                  <td className="p-2 text-center text-iv-text">{route.trip_count}</td>
                  <td className="p-2 text-center text-iv-text">{formatDistance(route.total_distance_km, 1)}</td>
                  <td className="p-2 text-center">
                    <span className="font-semibold" style={{ color: getBarColor(route.efficiency_score) }}>
                      {kwhPer100ToDisplay(route.avg_kwh_100km).toFixed(1)}
                    </span>
                  </td>
                  <td className="p-2 text-center text-iv-muted">
                    {kwhPer100ToDisplay(route.min_kwh_100km).toFixed(1)} – {kwhPer100ToDisplay(route.max_kwh_100km).toFixed(1)}
                  </td>
                  <td className="p-2 text-center">
                    <span
                      className="inline-flex min-w-[2.5rem] justify-center px-2 py-0.5 rounded-md text-xs font-semibold"
                      style={{ backgroundColor: getBarColor(route.efficiency_score) + "22", color: getBarColor(route.efficiency_score) }}
                    >
                      {route.efficiency_score}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
