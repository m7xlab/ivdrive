"use client";

import { format, parseISO } from "date-fns";
import { BarChart3, PieChart as PieChartIcon, Receipt, Sparkles } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Panel } from "@/components/ui/Panel";
import { useLocale } from "@/lib/locale";
import { usePrefersReducedMotion } from "@/lib/hooks/use-reduced-motion";
import {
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
import {
  acDcMix,
  OTHER_PROVIDER_KEY,
  priceCoverage,
  seriesDataKey,
  providerInsights,
  providerSpendState,
  spendShares,
  stackedSpendRows,
  topProviderSeries,
  UNSPECIFIED_PROVIDER_KEY,
  type ProviderInsight,
  type ProviderPeriod,
  type ProviderTotals,
} from "@/lib/chargingProviders";
import { SectionCollapsed } from "./StatSection";

/**
 * Categorical provider colours: theme tokens only, in an order checked for colour-vision
 * separation (light and dark). Charging green leads, so the biggest provider wears the page's
 * colour. "Other" and "Unspecified" are the muted neutral, never a category hue.
 */
export const PROVIDER_COLORS = [
  CHART_COLORS.charging,
  CHART_COLORS.driving,
  CHART_COLORS.warning,
  CHART_COLORS.accent,
  "var(--iv-red)",
] as const;

const TITLE = "Spend by provider";

export interface ChargingProviderSpendProps {
  byProvider: ProviderTotals[] | undefined;
  periods: ProviderPeriod[] | undefined;
  periodUnit: string | undefined;
}

function periodLabel(iso: string, unit: string | undefined): string {
  try {
    const d = parseISO(iso);
    if (unit === "year") return format(d, "yyyy");
    if (unit === "month") return format(d, "MMM yyyy");
    if (unit === "week") return `W${format(d, "I")} ${format(d, "yyyy")}`;
    return format(d, "d MMM");
  } catch {
    return iso;
  }
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <li className="inline-flex items-center gap-1.5 rounded-full border border-iv-border px-3 py-1 text-xs text-iv-muted">
      {children}
    </li>
  );
}

export function ChargingProviderSpend({ byProvider, periods, periodUnit }: ChargingProviderSpendProps) {
  const { formatMoneyFromEur } = useLocale();
  const reducedMotion = usePrefersReducedMotion();
  const state = providerSpendState(byProvider);

  if (state.kind === "empty") return null;
  if (state.kind === "no-providers") {
    return <SectionCollapsed title={TITLE} needs="a provider name on your charging sessions (add it when you edit a charge)" />;
  }
  if (state.kind === "no-prices") {
    return <SectionCollapsed title={TITLE} needs="a paid amount on charging sessions that name a provider" />;
  }

  const rows = byProvider ?? [];
  const shares = spendShares(rows);
  const coverage = priceCoverage(rows);
  const totalSpend = rows.reduce((s, r) => s + Math.max(0, r.total_paid), 0);
  const { series, topKeys } = topProviderSeries(rows);
  const colorOf = new Map<string, string>(
    series.map((s, i) => [s.key, s.key === OTHER_PROVIDER_KEY ? CHART_COLORS.neutral : PROVIDER_COLORS[i % PROVIDER_COLORS.length]]),
  );
  const rowColor = (key: string) => colorOf.get(key) ?? CHART_COLORS.neutral;
  const insights = providerInsights(rows);

  const pieData = series.map((s) => ({
    key: s.key,
    name: s.name,
    value:
      s.key === OTHER_PROVIDER_KEY
        ? rows.filter((r) => !topKeys.has(r.provider_key)).reduce((sum, r) => sum + Math.max(0, r.total_paid), 0)
        : rows.find((r) => r.provider_key === s.key)?.total_paid ?? 0,
  }));
  const stacked = stackedSpendRows(periods, topKeys).map((r) => ({ ...r, label: periodLabel(String(r.period), periodUnit) }));
  // A rate per kWh, not an amount: 3 decimals (as the plan rates elsewhere), so close rates stay apart.
  const rate = (v: number | null) => (v == null ? "—" : formatMoneyFromEur(v, 3));

  const donut = (
    <div className="relative mx-auto w-full max-w-[15rem]">
      <ResponsiveContainer width="100%" height={220}>
        <PieChart>
          <Pie
            data={pieData}
            dataKey="value"
            nameKey="name"
            cx="50%"
            cy="50%"
            innerRadius={64}
            outerRadius={92}
            paddingAngle={series.length > 1 ? 2 : 0}
            stroke="var(--iv-charcoal)"
            strokeWidth={2}
            {...seriesMotion(reducedMotion)}
          >
            {pieData.map((d) => (
              <Cell key={d.key} fill={rowColor(d.key)} />
            ))}
          </Pie>
          <Tooltip
            {...chartTooltip}
            formatter={(value: number, name: string) => [
              `${formatMoneyFromEur(value)} (${totalSpend > 0 ? ((value / totalSpend) * 100).toFixed(0) : 0}%)`,
              name,
            ]}
          />
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <p className="iv-stat-value text-xl font-semibold tabular-nums text-iv-text">{formatMoneyFromEur(totalSpend)}</p>
        <p className="iv-stat-label mt-1 text-iv-muted">paid in range</p>
      </div>
    </div>
  );

  return (
    <div className="space-y-6" data-provider-spend="">
      <Panel
        title={TITLE}
        icon={Receipt}
        iconClassName="text-iv-green"
        padding="none"
        className="pt-5 sm:pt-6 [&>header]:px-5 sm:[&>header]:px-6"
        meta={
          <span className="text-xs tabular-nums text-iv-muted" data-provider-coverage="">
            Prices from {coverage.priced} of {coverage.sessions} sessions
          </span>
        }
      >
        {insights.length > 0 && (
          <ul className="flex flex-wrap gap-2 px-5 pb-4 sm:px-6" aria-label="Provider insights">
            {insights.map((i) => (
              <Chip key={i.kind}>
                <Sparkles size={12} className="text-iv-green" aria-hidden="true" />
                <InsightText insight={i} money={formatMoneyFromEur} rate={(v) => formatMoneyFromEur(v, 3)} />
              </Chip>
            ))}
          </ul>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-sm">
            <thead>
              <tr className="border-b border-iv-border text-left text-iv-muted">
                <th className="iv-stat-label px-5 py-2 sm:px-6">Provider</th>
                <th className="iv-stat-label whitespace-nowrap px-3 py-2 text-right">Spend</th>
                <th className="iv-stat-label whitespace-nowrap px-3 py-2 text-right">Sessions</th>
                <th className="iv-stat-label whitespace-nowrap px-3 py-2 text-right">Energy</th>
                <th className="iv-stat-label whitespace-nowrap px-3 py-2 text-right">Avg / kWh</th>
                <th className="iv-stat-label whitespace-nowrap px-3 py-2 text-right">Min–max / kWh</th>
                <th className="iv-stat-label whitespace-nowrap px-5 py-2 text-right sm:px-6">AC / DC</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const share = shares.get(r.provider_key) ?? 0;
                const mix = acDcMix(r);
                const unspecified = r.provider_key === UNSPECIFIED_PROVIDER_KEY;
                return (
                  <tr key={r.provider_key} data-provider-row={r.provider_key} className="border-b border-iv-border/60 last:border-0">
                    <td className="px-5 py-2.5 sm:px-6">
                      <span className="flex items-center gap-2">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: rowColor(r.provider_key) }} aria-hidden />
                        <span className={unspecified ? "truncate text-iv-muted" : "truncate text-iv-text"}>{r.provider_name}</span>
                      </span>
                      <span className="mt-1.5 flex items-center gap-2 whitespace-nowrap pl-[18px]">
                        <span className="h-1 w-28 overflow-hidden rounded-full bg-iv-border" aria-hidden>
                          <span
                            className="block h-full rounded-full"
                            style={{ width: `${share * 100}%`, backgroundColor: rowColor(r.provider_key) }}
                          />
                        </span>
                        <span className="text-[11px] tabular-nums text-iv-muted">{(share * 100).toFixed(0)}% of spend</span>
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium tabular-nums text-iv-text">
                      {r.priced_sessions > 0 ? formatMoneyFromEur(r.total_paid) : "—"}
                      {r.priced_sessions > 0 && r.priced_sessions < r.sessions_count && (
                        <span className="block text-[11px] font-normal text-iv-muted">
                          {r.priced_sessions} of {r.sessions_count} priced
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-iv-text">{r.sessions_count}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-iv-text">{r.total_kwh.toFixed(1)} kWh</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-iv-text">{rate(r.avg_eur_per_kwh)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-iv-muted">
                      {r.min_eur_per_kwh == null
                        ? "—"
                        : rate(r.min_eur_per_kwh) === rate(r.max_eur_per_kwh)
                          ? rate(r.min_eur_per_kwh)
                          : `${rate(r.min_eur_per_kwh)}–${rate(r.max_eur_per_kwh)}`}
                    </td>
                    <td className="px-5 py-2.5 text-right sm:px-6">
                      {mix ? (
                        <span className="inline-flex flex-col items-end gap-1">
                          <span className="flex h-1 w-16 overflow-hidden rounded-full bg-iv-border" aria-hidden>
                            <span className="h-full" style={{ width: `${mix.ac * 100}%`, backgroundColor: CHART_COLORS.charging }} />
                            <span className="h-full" style={{ width: `${mix.dc * 100}%`, backgroundColor: CHART_COLORS.accent }} />
                          </span>
                          <span className="whitespace-nowrap text-[11px] tabular-nums text-iv-muted">
                            {mix.dc >= 0.995 ? "DC" : mix.ac >= 0.995 ? "AC" : `${(mix.dc * 100).toFixed(0)}% DC`}
                          </span>
                        </span>
                      ) : (
                        <span className="text-iv-muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t border-iv-border px-5 py-3 text-xs text-iv-muted sm:px-6">
          Spend and prices count only sessions with a receipt or a plan cost. Spellings of one provider&apos;s name are grouped.
        </p>
      </Panel>

      {/* Shares need money: with only 0-cost prices (free chargers) the table alone says it all. */}
      {totalSpend > 0 && (
        <div className={stacked.length > 0 ? "grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" : undefined}>
          <Panel title="Share of spend" icon={PieChartIcon} iconClassName="text-iv-green">
            {donut}
            <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
              {pieData.map((d) => (
                <li key={d.key} className="flex min-w-0 items-center gap-1.5 text-iv-muted">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: rowColor(d.key) }} aria-hidden />
                  <span className="truncate">{d.name}</span>
                  <span className="ml-auto tabular-nums text-iv-text">{totalSpend > 0 ? ((d.value / totalSpend) * 100).toFixed(0) : 0}%</span>
                </li>
              ))}
            </ul>
          </Panel>
          {stacked.length > 0 && (
            <Panel title="Spend over time by provider" icon={BarChart3} iconClassName="text-iv-green">
              <div className="h-[300px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={stacked} margin={chartMargin()}>
                    <CartesianGrid {...chartGrid} />
                    <XAxis dataKey="label" {...chartAxis} />
                    <YAxis {...chartValueAxis} width={56} tickFormatter={(v: number) => formatMoneyFromEur(v, 0)} />
                    <Tooltip
                      {...chartBarTooltip}
                      formatter={(value: number, name: string) => [formatMoneyFromEur(value), name]}
                    />
                    <Legend {...chartLegend} formatter={(value: string) => <span className="text-iv-muted">{value}</span>} />
                    {series.map((s, i) => (
                      <Bar
                        key={s.key}
                        dataKey={seriesDataKey(s.key)}
                        name={s.name}
                        stackId="spend"
                        fill={rowColor(s.key)}
                        stroke="var(--iv-charcoal)"
                        strokeWidth={1}
                        radius={i === series.length - 1 ? BAR_RADIUS : undefined}
                        {...seriesMotion(reducedMotion)}
                      />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}

function InsightText({
  insight,
  money,
  rate,
}: {
  insight: ProviderInsight;
  money: (v: number) => string;
  rate: (v: number) => string;
}) {
  switch (insight.kind) {
    case "cheapest":
      return (
        <span>
          Cheapest per kWh: <span className="font-medium text-iv-text">{insight.name}</span>{" "}
          <span className="tabular-nums text-iv-text">{rate(insight.eurPerKwh)}</span>
        </span>
      );
    case "most-used":
      return (
        <span>
          Most used: <span className="font-medium text-iv-text">{insight.name}</span>{" "}
          <span className="tabular-nums">({insight.sessions} sessions)</span>
        </span>
      );
    case "top-spend":
      return (
        <span>
          Biggest spend: <span className="font-medium text-iv-text">{insight.name}</span>{" "}
          <span className="tabular-nums">({(insight.share * 100).toFixed(0)}%)</span>
        </span>
      );
    case "dc-savings":
      return (
        <span>
          All priced DC at <span className="font-medium text-iv-text">{insight.name}</span> ({rate(insight.eurPerKwh)}/kWh) would have saved{" "}
          <span className="font-medium tabular-nums text-iv-text">{money(insight.savedEur)}</span>
        </span>
      );
  }
}
