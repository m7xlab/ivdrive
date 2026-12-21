"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { BarChart3, Car, Fuel, MapPin, PiggyBank, Route, TrendingUp, Zap } from "lucide-react";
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
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  BarChart,
  Bar,
} from "recharts";
import { useLocale } from "@/lib/locale";
import { formatMoney } from "@/lib/currency";
import { savingsRateNote, type IceTcoRateSummary } from "@/lib/paidRate";

interface IceTcoTrip {
  trip_id: number;
  start_date: string | null;
  distance_km: number;
  kwh_consumed: number;
  // null when no electricity price is known (source "unavailable"): unknown, never 0.
  ev_cost_eur: number | null;
  ice_cost_eur: number;
  savings_eur: number | null;
  cumulative_ev_cost_eur: number | null;
  cumulative_ice_cost_eur: number;
}

interface IceTcoResponse {
  trips: IceTcoTrip[];
  summary: IceTcoRateSummary & {
    total_trips: number;
    total_distance_km: number;
    total_ev_cost_eur: number | null;
    total_ice_cost_eur: number;
    total_savings_eur: number | null;
  };
}

import { TimelineRange } from "./StatisticsShell";

export function IceTcoDashboard({ vehicleId, dateRange }: { vehicleId: string; dateRange: TimelineRange }) {
  const { fromEur, formatMoneyFromEur, formatDistance, currency } = useLocale();
  const [data, setData] = useState<IceTcoResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const motion = seriesMotion(usePrefersReducedMotion());

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        const fromStr = dateRange?.from?.toISOString();
        const toStr = dateRange?.to?.toISOString();
        const res = await api.getIceTco(vehicleId, fromStr, toStr);
        setData(res);
      } catch (err) {
        console.error("Failed to fetch ICE TCO", err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [vehicleId, dateRange]);

  if (loading) {
    return <PanelLoading className="mt-6" />;
  }

  if (!data || data.trips.length === 0) {
    return (
      <Panel title="ICE vs EV TCO Comparison" icon={Car} iconClassName="text-iv-muted" className="mt-6">
        <p className="text-sm text-iv-muted">Not enough trip data for TCO comparison.</p>
      </Panel>
    );
  }

  const { summary } = data;

  // Cumulative chart data
  const cumulativeData = data.trips.map((t) => ({
    date: t.start_date ? new Date(t.start_date).toLocaleDateString() : "?",
    "EV Cumulative": fromEur(t.cumulative_ev_cost_eur),
    "ICE Cumulative": fromEur(t.cumulative_ice_cost_eur) ?? 0,
  }));

  // Per-trip savings
  const savingsData = data.trips.slice(-30).map((t) => ({
    date: t.start_date ? new Date(t.start_date).toLocaleDateString() : "?",
    savings: fromEur(t.savings_eur),
    ev: fromEur(t.ev_cost_eur),
    ice: fromEur(t.ice_cost_eur) ?? 0,
  }));

  return (
    <div className="space-y-6 mt-6">
      {/* Summary cards */}
      <StatGrid cols={4}>
        <StatCard label="Trips Analyzed" icon={Route} value={summary.total_trips} />
        <StatCard label="Total Distance" icon={MapPin} value={formatDistance(summary.total_distance_km, 1)} />
        <StatCard label="EV Cost" icon={Zap} tone="driving" value={summary.total_ev_cost_eur != null ? formatMoneyFromEur(summary.total_ev_cost_eur) : null} />
        <StatCard label="ICE Cost" icon={Fuel} tone="danger" accent="text-iv-red" value={formatMoneyFromEur(summary.total_ice_cost_eur)} />
      </StatGrid>

      {/* Savings highlight */}
      <Panel padding="compact" className="text-center">
        <p className="flex flex-wrap items-baseline justify-center gap-x-2 gap-y-1">
          <PiggyBank size={18} className="self-center text-iv-green" aria-hidden="true" />
          {/* At the price you pay, driving can cost more than petrol: said as such, never a "saving" (review of #290). */}
          {summary.total_savings_eur != null && (
            <span
              className={`iv-stat-value text-3xl font-semibold ${summary.total_savings_eur >= 0 ? "text-iv-green" : "text-iv-red"}`}
              data-ice-tco-savings=""
            >
              {formatMoneyFromEur(Math.abs(summary.total_savings_eur))}
            </span>
          )}
          <span className="text-sm text-iv-muted tabular-nums" data-ice-tco-rate={summary.electricity_price_source ?? ""}>
            {summary.total_savings_eur == null
              ? "Savings vs ICE unknown "
              : summary.total_savings_eur >= 0
                ? "saved vs ICE "
                : "more than ICE "}
            ({savingsRateNote(summary, (v, places) => formatMoneyFromEur(v, places))})
          </span>
        </p>
      </Panel>

      {/* Cumulative TCO comparison */}
      <Panel title="Cumulative TCO: EV vs ICE over Time" icon={TrendingUp}>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={cumulativeData} margin={chartMargin({ yLabel: true })}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="date" {...chartAxis} />
              <YAxis {...chartValueAxis} label={axisLabel(currency, "y")} />
              <Tooltip
                {...chartTooltip}
                formatter={(value: number, name: string) => [formatMoney(value, currency), name]}
              />
              <Legend {...chartLegend} />
              <Line type="monotone" dataKey="ICE Cumulative" stroke={CHART_COLORS.danger} {...lineSeries} strokeDasharray="5 5" name="ICE (fuel)" {...motion} />
              <Line type="monotone" dataKey="EV Cumulative" stroke={CHART_COLORS.driving} {...lineSeries} name="EV (electric)" {...motion} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Panel>

      {/* Per-trip comparison */}
      <Panel title="Per-Trip Cost Comparison (Recent 30)" icon={BarChart3}>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={savingsData} margin={chartMargin({ yLabel: true })}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="date" {...chartAxis} angle={-40} textAnchor="end" interval={0} height={64} minTickGap={0} />
              <YAxis {...chartValueAxis} label={axisLabel(currency, "y")} />
              <Tooltip
                {...chartBarTooltip}
                formatter={(value: number, name: string) => [formatMoney(value, currency), name]}
              />
              <Legend {...chartLegend} />
              <Bar dataKey="ice" fill={CHART_COLORS.danger} name="ICE Cost" fillOpacity={0.6} radius={BAR_RADIUS} {...motion} />
              <Bar dataKey="ev" fill={CHART_COLORS.driving} name="EV Cost" radius={BAR_RADIUS} {...motion} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Panel>
    </div>
  );
}
