"use client";

import { useCallback, useRef } from "react";
import Link from "next/link";
import { format, parseISO } from "date-fns";
import { BarChart3, Zap, Battery, Banknote, PieChart, CreditCard, MapPin, PiggyBank, PlugZap, Gauge } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, PieChart as RePieChart, Pie, Cell } from "recharts";
import { api } from "@/lib/api";
import { useLocale } from "@/lib/locale";
import type { TimelineRange } from "./StatisticsShell";
import { calculateStatisticsLimit } from "@/lib/periodLimit";
import { Panel, PanelLoading } from "@/components/ui/Panel";
import { StatCard } from "@/components/ui/StatCard";
import { cn } from "@/lib/cn";
import { fillSpanClasses } from "@/lib/gridFill";
import { averagePaidRate, showSubscriptionSavings } from "@/lib/paidRate";
import {
  axisLabel,
  BAR_RADIUS,
  CHART_COLORS,
  chartAxis,
  chartBarTooltip,
  chartGrid,
  chartMargin,
  chartTooltip,
  chartValueAxis,
  seriesMotion,
} from "@/lib/chartTheme";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import { isLiveWindow, usePolledData } from "@/lib/hooks/use-polled-data";
import { energyBreakdown, type EnergyBreakdown, type PlanState, type SessionEnergy } from "@/lib/chargingBreakdown";
import { keepLastGood, type LastGoodSlot } from "@/lib/lastGood";
import { SectionCollapsed, SectionFailed } from "./StatSection";
import { allPlacesUnknown, type ProviderPeriod, type ProviderTotals } from "@/lib/chargingProviders";
import { ChargingProviderSpend } from "./ChargingProviderSpend";

export interface ChargingStatisticsDashboardProps {
  vehicleId: string;
  dateRange: TimelineRange;
  period?: "day" | "week" | "month" | "year";
}

interface StatisticsRow {
  period: string;
  drives_count: number;
  total_distance_km: number;
  charging_sessions_count: number;
  total_energy_kwh: number;
  avg_energy_per_session_kwh: number;
}

interface TypeTotals {
  sessions_count: number;
  total_kwh: number;
  total_paid: number;
}

interface Economics {
  total_paid_eur: number;
  subscription_fees_eur: number;
  subscription_savings_eur: number | null;
  total_cost_with_fees_eur: number;
  by_type: Record<string, TypeTotals>;
  sessions?: SessionEnergy[];
  by_plan?: Array<{
    plan_id: string | null;
    plan_name: string;
    plan_type: string;
    sessions_count: number;
    total_kwh: number;
    total_paid: number;
  }>;
  // Charging places (#188): totals per matched geofence, geofence_id null = Unknown.
  by_place?: Array<{
    geofence_id: string | null;
    place_name: string;
    sessions_count: number;
    total_kwh: number;
    billing_kwh: number;
    total_cost: number;
    priced_sessions: number;
  }>;
  // priced = receipt or plan; estimated = place tariff; unpriced = grid-average fallback only
  kwh_split?: { priced_kwh: number; estimated_kwh: number; unpriced_kwh: number };
  subscription_usage?: Array<{
    plan_id: string;
    plan_name: string;
    allotment_kwh: number | null;
    used_kwh: number;
    remaining_kwh: number | null;
    used_pct: number | null;
    allocated_eur: number;
    remaining_fee_eur: number | null;
    period_fee_eur: number | null;
    overage_kwh: number;
    saved_vs_public_eur: number | null;
    included_rate_eur: number | null;
    overage_rate_eur: number | null;
    sessions_count: number;
  }>;
  // Spend per charging provider (name variants grouped) and per period for the stacked chart.
  by_provider?: ProviderTotals[];
  provider_periods?: ProviderPeriod[];
  provider_period_unit?: string;
  // The overall paid €/kWh, weighted by kWh (paid / priced kWh over sessions with a receipt or plan
  // cost and energy): the rate EV vs ICE prices driving at for the same window.
  avg_paid_eur_per_kwh?: number | null;
  rated_sessions?: number;
  rated_kwh?: number;
  rated_paid_eur?: number;
  has_subscription_plan?: boolean;
}

const PLAN_COLORS = [CHART_COLORS.charging, CHART_COLORS.driving, "#f59e0b", "#818cf8", "#fb7185", CHART_COLORS.neutral];

function localYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const CHARGER_COLORS: Record<string, string> = {
  AC: CHART_COLORS.charging,
  DC: CHART_COLORS.accent,
  Unknown: CHART_COLORS.neutral,
};

const CHARGER_HINT: Record<string, string> = {
  AC: "wallbox or AC post",
  DC: "fast charger",
  Unknown: "charger type not reported",
};

function PlanHint({ plan }: { plan: PlanState }) {
  if (plan.kind === "single") {
    return <>All of it on your plan <span className="text-iv-text">{plan.name}</span>.</>;
  }
  if (plan.kind === "none") {
    return (
      <>
        No charging plan is set on these sessions, so there is no split by plan.{" "}
        <Link href="/settings" className="text-iv-green underline-offset-2 hover:underline">
          Add one in Settings → Energy
        </Link>
        .
      </>
    );
  }
  return null;
}

/**
 * Replaces the plan donut when it would be one 100 % slice: energy by charger type when the
 * sessions name more than one, else the total on its own. Numbers come straight from the sessions.
 */
function EnergyByChargerPanel({ breakdown }: { breakdown: Extract<EnergyBreakdown, { kind: "type" | "total" }> }) {
  const hint = <PlanHint plan={breakdown.plan} />;
  if (breakdown.kind === "total") {
    const sessionsText =
      breakdown.sessions > 0
        ? `${breakdown.sessions} session${breakdown.sessions === 1 ? "" : "s"}${breakdown.chargerType ? `, all ${breakdown.chargerType}` : ""}`
        : null;
    return (
      <Panel title="Energy charged" icon={PlugZap} iconClassName="text-iv-green">
        <p className="iv-stat-value text-[1.75rem] font-semibold text-iv-text tabular-nums">
          {breakdown.totalKwh.toFixed(1)} <span className="text-sm font-medium text-iv-muted">kWh</span>
        </p>
        {sessionsText && <p className="mt-1 text-xs text-iv-muted tabular-nums">{sessionsText}</p>}
        <p className="mt-3 text-xs text-iv-muted">{hint}</p>
      </Panel>
    );
  }
  const total = breakdown.totalKwh;
  return (
    <Panel title="Energy by charger type" icon={PlugZap} iconClassName="text-iv-green">
      <div className="flex h-2 overflow-hidden rounded-full bg-iv-border" aria-hidden>
        {breakdown.slices.map((s) => (
          <div key={s.name} className="h-full" style={{ width: `${(s.kwh / total) * 100}%`, backgroundColor: CHARGER_COLORS[s.name] }} />
        ))}
      </div>
      <ul className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
        {breakdown.slices.map((s) => (
          <li key={s.name} className="flex items-center gap-2 text-iv-muted">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: CHARGER_COLORS[s.name] }} aria-hidden />
            <span>
              {s.name} <span className="font-medium text-iv-text tabular-nums">{s.kwh.toFixed(1)} kWh</span>
              <span className="tabular-nums"> ({((s.kwh / total) * 100).toFixed(0)}%)</span>
              <span className="block text-[11px] tabular-nums">
                {s.sessions} session{s.sessions === 1 ? "" : "s"} · {CHARGER_HINT[s.name]}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {breakdown.plan.kind !== "mixed" && <p className="mt-3 text-xs text-iv-muted">{hint}</p>}
    </Panel>
  );
}

export function ChargingStatisticsDashboard({
  vehicleId,
  dateRange,
  period = "day",
}: ChargingStatisticsDashboardProps) {
  const { formatMoneyFromEur } = useLocale();
  const reducedMotion = usePrefersReducedMotion();

  const fromISO = dateRange.from.toISOString();
  const toISO = dateRange.to.toISOString();
  const fromDate = localYmd(dateRange.from);
  const toDate = localYmd(dateRange.to);

  // A failed economics call during a refresh keeps the last good answer for this view instead of
  // emptying every economics panel; on a first load it is null ("no data"), as before.
  const lastEconomics = useRef<LastGoodSlot<Economics>>({ key: null, value: null });
  const fetchData = useCallback(async (): Promise<{ stats: StatisticsRow[]; economics: Economics | null }> => {
    const limit = calculateStatisticsLimit(period, fromISO, toISO);
    const [list, econ] = await Promise.all([
      api.getStatistics(vehicleId, period, limit, fromISO, toISO),
      keepLastGood(api.getChargingEconomics(vehicleId, fromDate, toDate), lastEconomics.current, `${vehicleId}|${fromDate}|${toDate}`),
    ]);
    return { stats: Array.isArray(list) ? list : [], economics: econ };
  }, [vehicleId, period, fromISO, toISO, fromDate, toDate]);

  // A refresh swaps the data in place; it never unmounts the charts (see usePolledData).
  const { data, loading } = usePolledData(
    `${vehicleId}|${period}|${fromISO}|${toISO}`,
    fetchData,
    isLiveWindow(toISO),
  );
  const stats = data?.stats ?? [];
  const economics = data?.economics ?? null;

  const totalCharges = stats.reduce((acc, r) => acc + r.charging_sessions_count, 0);
  const totalEnergy = stats.reduce((acc, r) => acc + r.total_energy_kwh, 0);

  const chartData = stats
    .slice()
    .reverse()
    .map((r) => {
      let label = r.period;
      try {
        const d = parseISO(r.period.replace("Z", "+00:00"));
        if (period === "year") label = format(d, "yyyy");
        else if (period === "month") label = format(d, "MMM yyyy");
        else if (period === "week") label = `W${format(d, "I")}`;
        else label = format(d, "d MMM");
      } catch {
        // keep raw
      }
      return {
        period: label,
        energy_kwh: r.total_energy_kwh,
        sessions: r.charging_sessions_count,
      };
    });

  // The plan donut only when two or more plans carry energy; otherwise AC/DC or just the total.
  const breakdown = energyBreakdown(economics?.by_plan, economics?.sessions);
  const pieData = breakdown.kind === "plans" ? breakdown.slices.map((v) => ({ name: v.name, value: v.kwh, paid: v.paid })) : [];
  const pieTotal = breakdown.kind === "plans" ? breakdown.totalKwh : 0;
  const usage = economics?.subscription_usage ?? [];
  const byPlace = economics?.by_place ?? [];
  // Every session at an Unknown place: one quiet line instead of a one-row "Unknown" table.
  const placesAllUnknown = allPlacesUnknown(byPlace);
  const split = economics?.kwh_split;
  const splitTotal = split ? split.priced_kwh + split.estimated_kwh + split.unpriced_kwh : 0;
  const splitRows = split
    ? [
        { key: "priced", label: "Priced", hint: "receipt or plan", kwh: split.priced_kwh, color: CHART_COLORS.charging },
        { key: "estimated", label: "Estimated", hint: "place tariff", kwh: split.estimated_kwh, color: CHART_COLORS.driving },
        { key: "unpriced", label: "Unpriced", hint: "unknown place, no receipt", kwh: split.unpriced_kwh, color: CHART_COLORS.neutral },
      ]
    : [];

  if (loading) {
    return <PanelLoading />;
  }

  // Nothing charged in the period and no session from the economics endpoint: one quiet line
  // instead of four "—" tiles and an empty chart.
  const hasSessions = totalCharges > 0 || totalEnergy > 0 || (economics?.sessions?.length ?? 0) > 0 || (economics?.by_plan?.length ?? 0) > 0;
  // A failed load is said as such, never as "no session": the statistics call failed (no data at
  // all), or nothing was charged and the economics call failed too (keepLastGood gives null).
  if (data == null || (!hasSessions && economics == null)) {
    return <SectionFailed title="Charging sessions" />;
  }
  if (!hasSessions) {
    return <SectionCollapsed title="Charging sessions" needs="a charging session in this period" />;
  }
  const hasPeriodEnergy = chartData.some((d) => d.energy_kwh > 0);
  const avg = averagePaidRate(economics);

  const tiles = [
    { key: "charges", node: <StatCard label="Total Charges" icon={Zap} tone="charging" accent="text-iv-text" value={totalCharges} context="sessions in range" /> },
    { key: "energy", node: <StatCard label="Total Energy" icon={Battery} tone="charging" accent="text-iv-text" value={totalEnergy.toFixed(1)} unit="kWh" context="in range" /> },
    {
      key: "cost",
      node: (
        <StatCard
          label="Plan cost"
          icon={Banknote}
          tone="charging"
          accent="text-iv-text"
          value={formatMoneyFromEur(economics?.total_cost_with_fees_eur ?? economics?.total_paid_eur)}
          context="allocated this range"
        />
      ),
    },
    {
      key: "avg-price",
      node: (
        <StatCard
          label="Average price"
          icon={Gauge}
          tone="charging"
          accent="text-iv-text"
          value={avg.rate != null ? formatMoneyFromEur(avg.rate, 3) : null}
          unit={avg.rate != null ? "/kWh" : undefined}
          context={
            avg.rate != null
              ? `from ${avg.rated} of ${avg.sessions} sessions`
              : economics != null
                ? "add a receipt or plan cost to a charge"
                : "price data unavailable"
          }
          how="Total paid ÷ kWh over the sessions with a receipt or plan cost and energy: weighted by kWh, not a mean of the provider rates. EV vs ICE prices your driving at this rate when at least 2 priced sessions cover half the period's energy; otherwise it says which price it uses."
          countUp={false}
          data-testid="charging-average-price"
        />
      ),
    },
    ...(showSubscriptionSavings(economics)
      ? [{
          key: "sub-savings",
          node: (
            <StatCard
              label="Subscription savings"
              icon={PiggyBank}
              tone="charging"
              accent="text-iv-text"
              value={economics?.subscription_savings_eur != null ? formatMoneyFromEur(economics.subscription_savings_eur) : null}
              context="vs public walk-up rate"
            />
          ),
        }]
      : []),
  ];
  // Every row full whatever number of tiles shows (5 at 4 per row is 3 + 2, never 4 + 1).
  const tileSpans = fillSpanClasses(tiles.length, { base: 2, md: 3, xl: 4 });

  return (
    <div className="space-y-6">
      <p className="text-sm text-iv-muted">
        Session energy, named charging-plan usage, and savings versus the public walk-up rate.
      </p>

      <div className="iv-stagger grid grid-cols-12 gap-3 sm:gap-4 auto-rows-fr" data-charging-tiles="">
        {tiles.map((t, i) => (
          <div key={t.key} className={cn("min-w-0 grid", tileSpans[i])} data-tile={t.key}>
            {t.node}
          </div>
        ))}
      </div>

      <ChargingProviderSpend
        byProvider={economics?.by_provider}
        periods={economics?.provider_periods}
        periodUnit={economics?.provider_period_unit}
      />

      {pieData.length > 0 && (
        <Panel title="Energy by charging plan" icon={PieChart} iconClassName="text-iv-green">
          <div className="grid items-center gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)]">
            <div className="relative mx-auto w-full max-w-[320px]">
              <ResponsiveContainer width="100%" height={260}>
                <RePieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={72}
                    outerRadius={104}
                    paddingAngle={2}
                    stroke="var(--iv-charcoal)"
                    strokeWidth={2}
                    {...seriesMotion(reducedMotion)}
                  >
                    {pieData.map((entry, index) => (
                      <Cell key={entry.name} fill={PLAN_COLORS[index % PLAN_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    {...chartTooltip}
                    formatter={(value: number, name: string) => [`${value.toFixed(1)} kWh`, name]}
                  />
                </RePieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <p className="iv-stat-value text-[1.75rem] font-semibold text-iv-text">{pieTotal.toFixed(1)}</p>
                <p className="iv-stat-label mt-1 text-iv-muted">kWh total</p>
              </div>
            </div>
            <ul className="space-y-3">
              {pieData.map((entry, index) => {
                const share = pieTotal > 0 ? (entry.value / pieTotal) * 100 : 0;
                return (
                  <li key={entry.name} className="flex items-start justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: PLAN_COLORS[index % PLAN_COLORS.length] }}
                        aria-hidden
                      />
                      <span className="truncate text-sm text-iv-text">{entry.name}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-sm font-semibold tabular-nums text-iv-text">
                        {entry.value.toFixed(1)} kWh
                      </span>
                      <span className="text-xs tabular-nums text-iv-muted">{share.toFixed(0)}%</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        </Panel>
      )}

      {(breakdown.kind === "type" || breakdown.kind === "total") && <EnergyByChargerPanel breakdown={breakdown} />}

      {split && splitTotal > 0 && (
        <Panel title="How the energy is priced" icon={Banknote} iconClassName="text-iv-green">
          <div>
            <div className="flex h-2 overflow-hidden rounded-full bg-iv-border" aria-hidden>
              {splitRows.map((row) => (
                <div
                  key={row.key}
                  className="h-full"
                  style={{ width: `${(row.kwh / splitTotal) * 100}%`, backgroundColor: row.color }}
                />
              ))}
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
              {splitRows.map((row) => (
                <p key={row.key} className="flex items-center gap-2 text-iv-muted">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} aria-hidden />
                  <span>
                    {row.label} <span className="font-medium text-iv-text">{row.kwh.toFixed(1)} kWh</span>
                    <span className="tabular-nums"> ({splitTotal > 0 ? ((row.kwh / splitTotal) * 100).toFixed(0) : 0}%)</span>
                    <span className="block text-[11px]">{row.hint}</span>
                  </span>
                </p>
              ))}
            </div>
          </div>
        </Panel>
      )}

      {placesAllUnknown ? (
        <p data-places-unknown="" className="px-1 text-sm text-iv-muted">
          Link sessions to charging places in{" "}
          <Link href="/settings" className="text-iv-green underline-offset-2 hover:underline">
            Settings → Energy
          </Link>{" "}
          to see cost by place.
        </p>
      ) : byPlace.length > 0 && (
        <Panel title="Cost by charging place" icon={MapPin} iconClassName="text-iv-green" padding="none" className="pt-5 sm:pt-6 [&>header]:px-5 sm:[&>header]:px-6">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-iv-border text-left text-iv-muted">
                  <th className="iv-stat-label px-5 sm:px-6 py-2">Place</th>
                  <th className="iv-stat-label px-4 py-2 text-right">Sessions</th>
                  <th className="iv-stat-label px-4 py-2 text-right">Energy</th>
                  <th className="iv-stat-label px-4 py-2 text-right">Billed kWh</th>
                  <th className="iv-stat-label px-4 py-2 text-right">Cost</th>
                  <th className="iv-stat-label px-5 sm:px-6 py-2 text-right">Priced</th>
                </tr>
              </thead>
              <tbody>
                {byPlace.map((row) => (
                  <tr key={row.geofence_id ?? "unknown"} className="border-b border-iv-border/60 last:border-0">
                    <td className="px-5 sm:px-6 py-2.5 text-iv-text">
                      {row.geofence_id ? row.place_name : <span className="text-iv-muted">Unknown</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-iv-text">{row.sessions_count}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-iv-text">{row.total_kwh.toFixed(1)} kWh</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-iv-muted">{row.billing_kwh.toFixed(1)} kWh</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-iv-text">{formatMoneyFromEur(row.total_cost)}</td>
                    <td className="px-5 sm:px-6 py-2.5 text-right tabular-nums text-iv-muted">
                      {row.priced_sessions}/{row.sessions_count}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-iv-border px-5 sm:px-6 py-3 text-xs text-iv-muted">
            Billed kWh adds each place&apos;s charging loss. Unknown places are never priced by a tariff; add a receipt or pick the place on the session.
          </p>
        </Panel>
      )}

      {usage.length > 0 && (
        <Panel title="Subscription usage (current billing period)" icon={CreditCard} iconClassName="text-iv-green">
          <div className="space-y-5">
            {usage.map((plan) => {
              const pct = plan.used_pct ?? 0;
              return (
                <div key={plan.plan_id}>
                  <div className="mb-1 flex items-baseline justify-between gap-3">
                    <p className="font-medium text-iv-text">{plan.plan_name}</p>
                    <p className="text-xs text-iv-muted">
                      {plan.sessions_count} session{plan.sessions_count === 1 ? "" : "s"} this period
                    </p>
                  </div>
                  {plan.allotment_kwh != null ? (
                    <>
                      <div className="h-2 overflow-hidden rounded-full bg-iv-border">
                        <div
                          className="h-full rounded-full bg-iv-green"
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
                        <p className="text-iv-muted">
                          Used <span className="font-medium text-iv-text">{plan.used_kwh.toFixed(2)} kWh</span>
                        </p>
                        <p className="text-iv-muted">
                          Left <span className="font-medium text-iv-text">{plan.remaining_kwh?.toFixed(2) ?? "—"} kWh</span>
                        </p>
                        <p className="text-iv-muted">
                          On plan <span className="font-medium text-iv-text">{formatMoneyFromEur(plan.allocated_eur)}</span>
                        </p>
                        <p className="text-iv-muted">
                          Fee left <span className="font-medium text-iv-text">{formatMoneyFromEur(plan.remaining_fee_eur)}</span>
                        </p>
                      </div>
                      {plan.overage_kwh > 0 && (
                        <p className="mt-1 text-xs text-iv-warning tabular-nums">
                          {plan.overage_kwh.toFixed(2)} kWh over included at the public walk-up rate
                        </p>
                      )}
                      {plan.saved_vs_public_eur != null && plan.overage_rate_eur != null && (
                        <p className="mt-1 text-xs text-iv-cyan tabular-nums">
                          Saved {formatMoneyFromEur(plan.saved_vs_public_eur)} vs public walk-up
                          {plan.included_rate_eur != null
                            ? ` (${formatMoneyFromEur(plan.included_rate_eur, 3)}/kWh included)`
                            : ""}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-sm text-iv-muted">
                      {plan.used_kwh.toFixed(2)} kWh · {formatMoneyFromEur(plan.allocated_eur)} on plan
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </Panel>
      )}

      {hasPeriodEnergy ? (
        <Panel title="Energy charged by period" icon={BarChart3} iconClassName="text-iv-green">
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={chartMargin({ yLabel: true })}>
                <CartesianGrid {...chartGrid} />
                <XAxis dataKey="period" {...chartAxis} />
                <YAxis {...chartValueAxis} label={axisLabel("kWh", "y")} />
                <Tooltip
                  {...chartBarTooltip}
                  formatter={(value: number) => [value.toFixed(2), "Energy (kWh)"]}
                />
                <Bar dataKey="energy_kwh" fill={CHART_COLORS.charging} radius={BAR_RADIUS} name="Energy (kWh)" {...seriesMotion(reducedMotion)} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
      ) : (
        <SectionCollapsed title="Energy charged by period" needs="a charge with metered energy in this period" />
      )}
    </div>
  );
}
