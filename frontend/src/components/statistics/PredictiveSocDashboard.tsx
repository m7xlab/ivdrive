"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { Battery, Target, ArrowRight } from "lucide-react";
import { Panel, PanelLoading } from "@/components/ui/Panel";
import { StatInline } from "@/components/ui/StatCard";
import { CHART_COLORS } from "@/lib/chartTheme";

interface PredictiveSocResponse {
  current_soc_pct: number;
  current_temp_celsius: number;
  target_distance_km: number;
  estimated_range_km: number;
  predicted_arrival_soc_pct: number;
  confidence_pct: number;
  baseline_consumption_kwh_100km: number;
  energy_needed_kwh: number;
  message: string;
  consumption_by_temp: {
    cold: number | null;
    mild: number | null;
    optimal: number | null;
    hot: number | null;
  };
}

import { TimelineRange } from "./StatisticsShell";
import { useLocale } from "@/lib/locale";

export function PredictiveSocDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  const { formatDistance, formatTemp, formatConsumption } = useLocale();
  const [data, setData] = useState<PredictiveSocResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const fromStr = dateRange?.from?.toISOString();
        const toStr = dateRange?.to?.toISOString();
        const res = await api.getPredictiveSoc(vehicleId, fromStr, toStr);
        setData(res);
      } catch (err) {
        console.error("Failed to fetch predictive SOC", err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [vehicleId, dateRange]);

  if (loading) {
    return <PanelLoading className="mt-6" />;
  }

  if (!data) {
    return (
      <Panel title="Predictive Arrival SoC" icon={Target} iconClassName="text-iv-muted" className="mt-6">
        <p className="text-sm text-iv-muted">No data available for prediction.</p>
      </Panel>
    );
  }

  const confidenceColor =
    data.confidence_pct >= 70 ? CHART_COLORS.charging :
    data.confidence_pct >= 45 ? CHART_COLORS.warning :
    CHART_COLORS.danger;


  return (
    <div className="space-y-6 mt-6">
      {/* Main prediction card */}
      <Panel icon={Battery} bgIcon className="text-center" padding="none">
        <div className="p-6 sm:p-8">
          <h3 className="iv-panel-title flex items-center justify-center gap-2 text-xl font-semibold text-iv-text">
            <Battery className="h-6 w-6 text-iv-cyan" aria-hidden="true" />
            Predictive Arrival SoC
          </h3>

          {/* Big number display */}
          <div className="flex items-center justify-center gap-8 sm:gap-12 my-8">
            <div>
              <p className="iv-stat-label text-iv-muted mb-2">Current</p>
              <p className="iv-stat-value text-5xl font-semibold text-iv-cyan">{data.current_soc_pct}%</p>
              <p className="text-xs text-iv-muted mt-2 tabular-nums">{formatDistance(data.estimated_range_km)} range</p>
            </div>
            <ArrowRight className="h-7 w-7 text-iv-muted shrink-0" aria-hidden="true" />
            <div>
              <p className="iv-stat-label text-iv-muted mb-2">Arrival</p>
              <p className="iv-stat-value text-5xl font-semibold" style={{ color: confidenceColor }}>
                {data.predicted_arrival_soc_pct}%
              </p>
              <p className="text-xs text-iv-muted mt-2 tabular-nums">
                {formatDistance(data.target_distance_km, 1)} trip · {formatTemp(data.current_temp_celsius)}
              </p>
            </div>
          </div>

          {/* Confidence bar */}
          <div className="max-w-md mx-auto">
            <div className="flex justify-between items-center mb-2">
              <p className="iv-stat-label text-iv-muted">Confidence</p>
              <p className="text-sm font-semibold tabular-nums" style={{ color: confidenceColor }}>{data.confidence_pct}%</p>
            </div>
            <div className="w-full h-2 rounded-full bg-iv-surface border border-iv-border overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500 motion-reduce:transition-none"
                style={{ width: `${data.confidence_pct}%`, backgroundColor: confidenceColor }}
              />
            </div>
          </div>

          {/* Message */}
          <p className="mt-6 text-sm text-iv-muted">{data.message}</p>

          {/* Consumption breakdown */}
          <div className="mt-6 pt-5 border-t border-iv-border text-left">
            <p className="iv-stat-label text-iv-muted mb-3">Consumption Breakdown</p>
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <StatInline
                label={`Baseline (at ${formatTemp(data.current_temp_celsius)})`}
                value={formatConsumption(data.baseline_consumption_kwh_100km)}
              />
              <StatInline label="Energy Needed" value={data.energy_needed_kwh} unit="kWh" />
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
