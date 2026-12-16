"use client";

import { useState, useEffect, Component, ReactNode } from "react";
import { api } from "@/lib/api";
import { Gauge, AlertTriangle } from "lucide-react";
import { Panel, PanelLoading } from "@/components/ui/Panel";
import {
  axisLabel,
  BAR_RADIUS,
  chartAxis,
  chartBarTooltip,
  chartGrid,
  chartMargin,
  chartValueAxis,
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
  ResponsiveContainer,
  Cell,
} from "recharts";

interface SpeedTempMatrixResponse {
  grid: Array<{
    speed_category: string;
    speed_label: string;
    temp_category: string;
    temp_label: string;
    avg_kwh_100km: number | null;
    trip_count: number;
  }>;
  speed_categories: string[];
  temp_categories: string[];
  matrix_values: (number | null)[][];
  trip_counts: number[][];
}

// ── ErrorBoundary: catches render-time React errors ────────────────────────────
interface EBState { hasError: boolean; errorMessage: string }
class ChartErrorBoundary extends Component<{ children: ReactNode }, EBState> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }
  static getDerivedStateFromError(err: Error): EBState {
    return { hasError: true, errorMessage: err.message };
  }
  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex items-center gap-2 p-4 text-iv-danger text-sm">
          <AlertTriangle size={14} />
          <span>Chart error: {this.state.errorMessage}</span>
        </div>
      );
    }
    return this.props.children;
  }
}

import { useLocale } from "@/lib/locale";
import type { DateRangeValue } from "@/components/ui/DateRangePicker";

export function SpeedTempMatrixDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange?: DateRangeValue }) {
  const [data, setData] = useState<SpeedTempMatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const { consumptionLabel, kwhPer100ToDisplay } = useLocale();
  const motion = seriesMotion(usePrefersReducedMotion());

  useEffect(() => {
    if (!vehicleId) return;
    const fetchData = async () => {
      try {
        setLoading(true);
        const params = new URLSearchParams();
        if (dateRange?.from) params.set("from_date", dateRange.from.toISOString());
        if (dateRange?.to) params.set("to_date", dateRange.to.toISOString());
        const res = await api.getSpeedTempMatrix(vehicleId, params.toString() ? `?${params}` : "");
        setData(res);
      } catch {
        // ErrorBoundary catches render errors; network errors logged server-side
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [vehicleId, dateRange]);

  if (loading) {
    return <PanelLoading className="mt-6" />;
  }

  if (!data || data.grid.length === 0) {
    return (
      <Panel title="Ideal Cruising Speed Matrix" icon={Gauge} iconClassName="text-iv-muted" className="mt-6">
        <p className="text-sm text-iv-muted">Not enough trip data for speed/temperature matrix.</p>
      </Panel>
    );
  }

  // Flatten grid for bar chart view
  const chartData = data.grid
    .filter((g) => g.avg_kwh_100km !== null)
    .map((g) => ({
      name: `${g.speed_label} / ${g.temp_label}`,
      avg_kwh_100km: g.avg_kwh_100km != null ? kwhPer100ToDisplay(g.avg_kwh_100km) : null,
      trip_count: g.trip_count,
      speed: g.speed_category,
      temp: g.temp_category,
    }));

  // Guard against empty chartData (prevents NaN in getColor)
  if (chartData.length === 0) {
    return (
      <Panel title="Ideal Cruising Speed Matrix" icon={Gauge} iconClassName="text-iv-muted" className="mt-6">
        <p className="text-sm text-iv-muted">Not enough trip data for speed/temperature matrix.</p>
      </Panel>
    );
  }

  // Get min/max for color scaling
  const allVals = chartData.flatMap((d) => (d.avg_kwh_100km != null ? [d.avg_kwh_100km] : []));
  const minVal = allVals.length > 0 ? Math.min(...allVals) : 0;
  const maxVal = allVals.length > 0 ? Math.max(...allVals) : 1;

  const getColor = (val: number) => {
    if (!val || maxVal === minVal) return "#6b7280";
    const t = (val - minVal) / (maxVal - minVal);
    if (t < 0.5) {
      const r = Math.round(34 + (234 - 34) * t * 2);
      const g = Math.round(197 - 197 * t * 2 + 94 * t * 2);
      const b = Math.round(37 + 37 * t * 2);
      return `rgb(${r},${g},${b})`;
    } else {
      const t2 = (t - 0.5) * 2;
      const r = Math.round(234 + (239 - 234) * t2);
      const g = Math.round(68 - 68 * t2);
      const b = Math.round(68 + 68 * t2);
      return `rgb(${r},${g},${b})`;
    }
  };

  return (
    <div className="space-y-6 mt-6">
      <Panel
        title="Ideal Cruising Speed Matrix"
        icon={Gauge}
        subtitle={<>Average consumption ({consumptionLabel}) by Speed Category × Temperature. Green = best efficiency.</>}
      >
        {/* Heatmap-style grid as colored bars — wrapped in ErrorBoundary to prevent blank panels */}
        <ChartErrorBoundary>
          <div className="h-80 w-full mb-6">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ ...chartMargin({ yLabel: true }), bottom: 8 }}>
                <CartesianGrid {...chartGrid} />
                <XAxis dataKey="name" {...chartAxis} angle={-40} textAnchor="end" interval={0} height={84} minTickGap={0} />
                <YAxis {...chartValueAxis} label={axisLabel(consumptionLabel, "y")} />
                <Tooltip
                  {...chartBarTooltip}
                  formatter={(value: number, name: string, props: { payload?: { trip_count?: number } }) => [`${value} ${consumptionLabel} (${props.payload?.trip_count ?? 0} trips)`, "Efficiency"]}
                />
                <Bar dataKey="avg_kwh_100km" name={consumptionLabel} radius={BAR_RADIUS} {...motion}>
                  {chartData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={getColor(entry.avg_kwh_100km ?? 0)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartErrorBoundary>

        {/* Color legend */}
        <div className="flex items-center justify-center gap-3 text-xs text-iv-muted mb-5">
          <span>Best efficiency</span>
          <div className="w-32 h-2 rounded-full" style={{ background: "linear-gradient(to right, #22c55e, #eab308, #ef4444)" }} />
          <span>Worst efficiency</span>
        </div>

        {/* Matrix as table */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead>
              <tr>
                <th className="iv-stat-label text-left text-iv-muted p-2">Speed ↓ / Temp →</th>
                {data.temp_categories.map((tc) => (
                  <th key={tc} className="iv-stat-label text-center text-iv-text p-2">{tc}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.speed_categories.map((sc, si) => (
                <tr key={sc} className="border-t border-iv-border/60">
                  <td className="text-iv-muted p-2 font-medium">{sc}</td>
                  {(data.matrix_values[si] ?? []).map((val, ti) => {
                    const count = (data.trip_counts[si] ?? [])[ti] ?? 0;
                    const displayVal = val != null ? kwhPer100ToDisplay(val) : null;
                    const c = displayVal != null ? getColor(displayVal) : null;
                    return (
                      <td key={ti} className="text-center p-2">
                        <span
                          className="inline-flex min-w-[3.25rem] justify-center px-2 py-1 rounded-md text-xs font-semibold"
                          style={{
                            backgroundColor: c ? `color-mix(in srgb, ${c} 20%, transparent)` : "transparent",
                            color: c ?? "var(--iv-text-muted)",
                          }}
                        >
                          {displayVal != null ? displayVal.toFixed(1) : "—"}
                        </span>
                        {count > 0 && <span className="block mt-0.5 text-[10px] text-iv-muted">{count} trips</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
