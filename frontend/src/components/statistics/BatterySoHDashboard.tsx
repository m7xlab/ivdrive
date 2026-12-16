"use client";

import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, LineChart, Line, Legend } from "recharts";
import { api } from '../../lib/api';
import { TimelineRange } from "./StatisticsShell";
import { useLocale } from "@/lib/locale";
import type { LucideIcon } from "lucide-react";
import {
  AlertTriangle,
  BarChart3,
  Battery,
  BatteryCharging,
  CheckCircle2,
  Circle,
  Cpu,
  Flag,
  Gauge,
  Route,
  Target,
  TrendingUp,
  Zap,
} from "lucide-react";
import { Panel, PanelBadge, PanelEmpty, PanelLoading } from "@/components/ui/Panel";
import { StatCard, StatGrid, StatInline } from "@/components/ui/StatCard";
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
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";

interface MethodResult {
  method: string;
  soh_pct: number | null;
  reason?: string | null;
  estimated_kwh: number | null;
  sample_count: number;
  confidence: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped vendor JSON, read defensively
  inputs: Record<string, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped vendor JSON, read defensively
  extra: Record<string, any>;
}

interface BatteryHealthAnalytics {
  user_vehicle_id: string;
  soh_pct: number | null;
  confidence: string;
  estimated_kwh: number | null;
  computed_at: string;
  cached: boolean;
  methods: MethodResult[];
  anomalies: string[];
}

const METHOD_LABELS: Record<string, { name: string; icon: LucideIcon; blurb: string }> = {
  tesla_capacity: { name: "Charge-based Capacity", icon: Battery, blurb: "Charger power integrated per session ÷ SoC added (median)" },
  charging_curve_taper: { name: "Charging Taper", icon: Zap, blurb: "DC power at same SOC over time" },
  cell_imbalance: { name: "Cell Imbalance", icon: BarChart3, blurb: "Monthly imbalance_mv trend" },
  throughput: { name: "Throughput", icon: TrendingUp, blurb: "Total kWh throughput vs expected" },
  range_drift_over_time: { name: "Range vs New", icon: Route, blurb: "Earlier half vs later half of the recorded range data" },
  fleet_benchmark: { name: "Fleet Benchmark", icon: Flag, blurb: "Similar-age fleet average (model_year peer)" },
};

const CONFIDENCE_COLORS: Record<string, { ring: string; badge: string }> = {
  high:   { ring: "border-iv-green/40 bg-iv-green/5",     badge: "bg-iv-green/15 text-iv-green" },
  medium: { ring: "border-iv-warning/40 bg-iv-warning/5", badge: "bg-iv-warning/15 text-iv-warning" },
  low:    { ring: "border-iv-danger/40 bg-iv-danger/5",   badge: "bg-iv-danger/15 text-iv-danger" },
};

export function BatterySoHDashboard({
  vehicleId,
}: {
  vehicleId: string;
  dateRange?: TimelineRange;
}) {
  const { formatDistance } = useLocale();
  const [data, setData] = useState<BatteryHealthAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reducedMotion = usePrefersReducedMotion();

  const [recomputing, setRecomputing] = useState(false);
  useEffect(() => {
    let cancelled = false;
    async function fetchAnalytics() {
      try {
        setLoading(true);
        setError(null);
        const result = await api.getBatteryHealthAnalytics(vehicleId);
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) setError((err instanceof Error && err.message) || 'Failed to load battery health analytics');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchAnalytics();
    return () => { cancelled = true; };
  }, [vehicleId]);
  const recompute = async () => {
    setRecomputing(true);
    try {
      setData(await api.recomputeBatteryHealthAnalytics(vehicleId));
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Recompute failed');
    } finally {
      setRecomputing(false);
    }
  };

  if (loading) {
    return <PanelLoading label="Loading battery health analytics…" />;
  }
  if (error) {
    return <PanelEmpty icon={AlertTriangle}><span className="text-iv-danger">{error}</span></PanelEmpty>;
  }
  if (!data) {
    return <PanelEmpty>No data available</PanelEmpty>;
  }

  const methods = data.methods ?? [];
  const anomalies = data.anomalies ?? [];
  const methodByName = (name: string) => methods.find(m => m.method === name);
  const taper = methodByName('charging_curve_taper');
  const cellImb = methodByName('cell_imbalance');
  const rangeDrift = methodByName('range_drift_over_time');
  const fleet = methodByName('fleet_benchmark');

  const forecast = computeForecast(data.soh_pct);
  const taperChartData = taper?.extra?.bucket_changes_pct
    ? buildTaperChartData(taper.extra.bucket_changes_pct)
    : [];
  const imbalanceMonthly = (cellImb?.extra?.monthly_data as Array<{ month: string; median_mv: number }>) || [];
  const imbalanceValue = cellImb?.extra?.median_imbalance_mv as number | undefined;

  const imbalanceTone = imbalanceValue === undefined ? 'neutral' : imbalanceValue < 15 ? 'good' : imbalanceValue < 25 ? 'warning' : 'danger';
  const retention = rangeDrift?.extra?.retention_pct ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h2 className="iv-panel-title text-xl font-semibold text-iv-text">Battery State of Health</h2>
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-xs text-iv-muted tabular-nums">Computed {formatAgo(data.computed_at)}</span>
          <button type="button" onClick={recompute} disabled={recomputing}
            className="text-xs px-2.5 py-1 rounded-lg bg-iv-cyan/10 text-iv-cyan hover:bg-iv-cyan/20 transition-colors motion-reduce:transition-none disabled:opacity-50">
            {recomputing ? 'Recomputing…' : 'Recompute now'}
          </button>
          <span className="text-xs text-iv-muted">Combined confidence:</span>
          <ConfidenceBadge confidence={data.confidence} />
        </div>
      </div>

      {/* Top 3 cards */}
      <StatGrid cols={3}>
        <StatCard
          label="Calculated SoH"
          icon={BatteryCharging}
          tone="charging"
          accent="text-iv-text"
          size="lg"
          value={formatSoh(data.soh_pct)}
          context={data.cached ? `stored result from ${new Date(data.computed_at).toLocaleString()}` : 'freshly computed'}
        />
        <StatCard
          label="Estimated Capacity"
          icon={Battery}
          tone="charging"
          accent="text-iv-text"
          size="lg"
          value={data.estimated_kwh != null ? data.estimated_kwh : '—'}
          unit={data.estimated_kwh != null ? "kWh" : undefined}
          context="from the combined SoH × nominal capacity"
        />
        <StatCard
          label="Skoda BMS SoH"
          icon={Cpu}
          accent="text-iv-muted"
          size="lg"
          value="N/A"
          context={<>Skoda API doesn&apos;t expose this field</>}
        />
      </StatGrid>

      {/* Charging Power by SOC */}
      {taperChartData.length > 0 && (
        <Panel
          title="Charging Power by SOC"
          icon={Zap}
          iconClassName="text-iv-green"
          subtitle="DC power at each SOC bucket — earlier vs recent"
          meta={taper?.soh_pct != null ? (
            <span className="tabular-nums">
              Taper SoH: <span className="font-semibold text-iv-text">{formatSoh(taper.soh_pct)}</span>
              {' · '}
              {taper.sample_count} DC samples
            </span>
          ) : undefined}
        >
          <div className="h-[250px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={taperChartData} barGap={2} margin={chartMargin({ yLabel: true })}>
                <CartesianGrid {...chartGrid} />
                <XAxis dataKey="bucket" {...chartAxis} />
                <YAxis {...chartValueAxis} label={axisLabel("kW", "y")} />
                <Tooltip {...chartBarTooltip} formatter={(value: number, name: string) => [`${value} kW`, name]} />
                <Legend {...chartLegend} />
                <Bar dataKey="earlier" name="Earlier" fill={CHART_COLORS.neutral} fillOpacity={0.55} radius={BAR_RADIUS} {...seriesMotion(reducedMotion)} />
                <Bar dataKey="recent" name="Recent" fill={CHART_COLORS.charging} radius={BAR_RADIUS} {...seriesMotion(reducedMotion)} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
      )}

      {/* Per-Method Scorecard */}
      <Panel
        title="Per-Method Scorecard"
        icon={Target}
        subtitle={`Why your battery is ${formatSoh(data.soh_pct)} — not a black box`}
      >
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {methods
            .filter(m => m.method !== 'combined')
            .map(m => {
              const meta = METHOD_LABELS[m.method] || {
                name: m.method,
                icon: Circle,
                blurb: '',
              };
              const MethodIcon = meta.icon;
              const colors = CONFIDENCE_COLORS[m.confidence] || CONFIDENCE_COLORS.low;
              return (
                <div
                  key={m.method}
                  className={`rounded-xl border ${colors.ring} p-3.5`}
                  title={meta.blurb || undefined}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="iv-stat-label text-iv-muted flex items-center gap-1.5 min-w-0">
                      <MethodIcon size={13} className="shrink-0" aria-hidden="true" />
                      <span className="truncate">{meta.name}</span>
                    </div>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full uppercase tracking-wide shrink-0 ${colors.badge}`}>
                      {m.confidence}
                    </span>
                  </div>
                  <div className={`iv-stat-value text-xl font-semibold ${m.soh_pct == null ? 'text-iv-muted' : 'text-iv-text'}`}>
                    {m.soh_pct == null ? 'N/A' : formatSoh(m.soh_pct)}
                  </div>
                  <div className="text-xs text-iv-muted mt-1 tabular-nums">
                    {m.soh_pct == null
                      ? (m.reason || (m.inputs?.reason as string) || 'insufficient data')
                      : `${m.sample_count} samples`}
                  </div>
                </div>
              );
            })}
        </div>
      </Panel>

      {/* Cell Imbalance Gauge */}
      {imbalanceValue !== undefined && (
        <Panel
          title="Cell Imbalance Gauge"
          icon={Gauge}
          subtitle="Early warning signal for actual cell defects"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
            <div>
              <div className="flex items-baseline gap-1.5">
                <span className="iv-stat-value text-4xl font-semibold text-iv-text">{imbalanceValue.toFixed(1)}</span>
                <span className="text-base text-iv-muted font-medium">mV</span>
              </div>
              <div className="mt-2">
                <PanelBadge tone={imbalanceTone === 'good' ? 'good' : imbalanceTone === 'warning' ? 'warning' : 'danger'}>
                  {imbalanceTone === 'good' ? <CheckCircle2 size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
                  {imbalanceValue < 15 ? 'Healthy' : imbalanceValue < 25 ? 'Watch' : 'Warning'}
                </PanelBadge>
              </div>
            </div>
            {imbalanceMonthly.length > 0 && (
              <div className="h-20 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={imbalanceMonthly}>
                    <XAxis dataKey="month" hide />
                    <YAxis hide domain={[0, 'dataMax + 5']} />
                    <Tooltip {...chartTooltip} />
                    <Line
                      type="monotone"
                      dataKey="median_mv"
                      stroke={CHART_COLORS.driving}
                      strokeWidth={2}
                      dot={{ r: 2, fill: CHART_COLORS.driving, strokeWidth: 0 }}
                      {...seriesMotion(reducedMotion)}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </Panel>
      )}

      {/* Range vs New — only with figures; N/A and the reason are on the scorecard card (#218) */}
      {rangeDrift?.extra?.retention_pct != null && (
        <Panel
          title="Range vs New"
          icon={Route}
          subtitle={<>The single number you actually care about — &ldquo;how far can I really go?&rdquo;</>}
        >
          <div className="grid grid-cols-3 gap-3 sm:gap-4">
            <StatInline
              label="Earlier half median"
              value={rangeDrift.extra.first_half_median_km != null ? formatDistance(rangeDrift.extra.first_half_median_km) : '—'}
              className="[&_.iv-stat-value]:text-2xl"
            />
            <StatInline
              label="Recent half median"
              value={rangeDrift.extra.second_half_median_km != null ? formatDistance(rangeDrift.extra.second_half_median_km) : '—'}
              className="[&_.iv-stat-value]:text-2xl"
            />
            <StatInline
              label="Retention"
              value={`${rangeDrift.extra.retention_pct?.toFixed(1) ?? '—'}%`}
              accent={retention >= 90 ? 'text-iv-green' : retention >= 70 ? 'text-iv-warning' : 'text-iv-danger'}
              className="[&_.iv-stat-value]:text-2xl"
            />
          </div>
        </Panel>
      )}

      {/* Fleet Benchmark — only with peers; a one-car server shows N/A on the scorecard card (#218) */}
      {fleet?.extra?.peer_count != null && fleet.extra.peer_count > 0 && (
        <Panel
          title="Fleet Benchmark"
          icon={Flag}
          subtitle={<>Are you above or below average for your car&apos;s age?</>}
          meta={fleet.soh_pct != null && fleet.extra.similar_age_avg_soh != null ? (
            <PanelBadge tone={
              fleet.soh_pct > fleet.extra.similar_age_avg_soh ? 'good'
                : fleet.soh_pct < fleet.extra.similar_age_avg_soh ? 'danger'
                : 'neutral'
            }>
              {fleet.soh_pct > fleet.extra.similar_age_avg_soh ? '↑ above average' :
               fleet.soh_pct < fleet.extra.similar_age_avg_soh ? '↓ below average' :
               '= at average'}
            </PanelBadge>
          ) : undefined}
        >
          <div className="flex items-end gap-6 flex-wrap">
            <div>
              <div className="iv-stat-value text-[1.75rem] font-semibold text-iv-text">
                {formatSoh(fleet.soh_pct)}
              </div>
              <div className="iv-stat-label text-iv-muted mt-1.5">Your battery</div>
            </div>
            <div className="text-sm text-iv-muted pb-5">vs</div>
            <div>
              <div className="iv-stat-value text-[1.75rem] font-semibold text-iv-muted">
                {formatSoh(fleet.extra.similar_age_avg_soh as number | null)}
              </div>
              <div className="iv-stat-label text-iv-muted mt-1.5">
                Similar-age fleet avg ({fleet.extra.peer_count ?? 0} peers)
              </div>
            </div>
          </div>
        </Panel>
      )}

      {/* Forecast strip */}
      {forecast && (
        <Panel
          title="Forecast"
          icon={TrendingUp}
          subtitle="Based on Skoda Enyaq fleet average (~1.8% degradation/year)"
        >
          <div className="grid grid-cols-3 gap-3 sm:gap-4">
            <StatInline label="1 year" value={`${forecast.oneYear}%`} className="[&_.iv-stat-value]:text-2xl" />
            <StatInline label="3 years" value={`${forecast.threeYear}%`} className="[&_.iv-stat-value]:text-2xl" />
            <StatInline label="5 years" value={`${forecast.fiveYear}%`} className="[&_.iv-stat-value]:text-2xl" />
          </div>
        </Panel>
      )}

      {/* Anomalies */}
      {anomalies.length > 0 && (
        <Panel title="Anomalies" icon={AlertTriangle} iconClassName="text-iv-warning">
          <ul className="text-xs text-iv-muted space-y-1 list-disc pl-4">
            {anomalies.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function buildTaperChartData(
  bucketChanges: Record<string, { earlier_median_kw: number; recent_median_kw: number }>
): Array<{ bucket: string; earlier: number; recent: number }> {
  return Object.entries(bucketChanges).map(([bucket, d]) => ({
    bucket: `${bucket}%`,
    earlier: d.earlier_median_kw,
    recent: d.recent_median_kw,
  }));
}

function formatAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const h = Math.floor(ms / 3600000);
  if (h < 1) return `${Math.max(1, Math.floor(ms / 60000))} min ago`;
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

function formatSoh(value: number | null | undefined): string {
  return value != null && Number.isFinite(Number(value)) ? `${Number(value).toFixed(2)}%` : '—';
}

function computeForecast(currentSoh: number | null) {
  if (currentSoh == null) return null;
  const annualDeg = 1.8; // Skoda Enyaq fleet average per research doc
  return {
    oneYear: Math.max(0, currentSoh - annualDeg).toFixed(2),
    threeYear: Math.max(0, currentSoh - annualDeg * 3).toFixed(2),
    fiveYear: Math.max(0, currentSoh - annualDeg * 5).toFixed(2),
  };
}

function ConfidenceBadge({ confidence }: { confidence: string }) {
  const colors = CONFIDENCE_COLORS[confidence] || CONFIDENCE_COLORS.low;
  return (
    <span className={`text-xs px-2 py-0.5 rounded-full uppercase tracking-wide ${colors.badge}`}>
      {confidence}
    </span>
  );
}
