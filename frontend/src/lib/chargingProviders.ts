import { format, parseISO } from "date-fns";
/**
 * Spend by charging provider (Charging statistics page).
 *
 * The backend groups the provider names typed on each session (spelling variants share one
 * provider_key) and counts money only from sessions with a real paid figure (receipt or plan).
 * Everything here is arithmetic on those totals: shares, the top 5 + Other series for the chart,
 * and the insight chips. Nothing is estimated; a chip that would need a guess is left out.
 */

export const UNSPECIFIED_PROVIDER_KEY = "__unspecified__";
export const OTHER_PROVIDER_KEY = "__other__";

export interface ProviderTotals {
  provider_key: string;
  provider_name: string;
  sessions_count: number;
  total_kwh: number;
  total_paid: number;
  priced_sessions: number;
  /** Priced sessions with energy: what a €/kWh is made of (review of #288). */
  rated_sessions: number;
  priced_kwh: number;
  avg_eur_per_kwh: number | null;
  min_eur_per_kwh: number | null;
  max_eur_per_kwh: number | null;
  ac_kwh: number;
  dc_kwh: number;
  unknown_type_kwh: number;
  dc_priced_kwh: number;
  dc_paid: number;
  dc_priced_sessions: number;
  first_seen: string | null;
  last_seen: string | null;
}

export interface ProviderPeriod {
  period: string;
  provider_key: string;
  total_paid: number;
  total_kwh: number;
}

export type ProviderSpendState =
  /** No session in the period. */
  | { kind: "empty" }
  /** Sessions, but none names a provider. */
  | { kind: "no-providers" }
  /** Providers named, but none of their sessions has a paid amount. */
  | { kind: "no-prices" }
  | { kind: "ready" };

export function providerSpendState(rows: ProviderTotals[] | undefined): ProviderSpendState {
  const list = rows ?? [];
  if (list.length === 0) return { kind: "empty" };
  const named = list.filter((r) => r.provider_key !== UNSPECIFIED_PROVIDER_KEY);
  if (named.length === 0) return { kind: "no-providers" };
  // Coverage, not the amount: a real paid figure of 0 (a free charger, a 0 €/kWh plan) is a price.
  if (named.every((r) => r.priced_sessions <= 0)) return { kind: "no-prices" };
  return { kind: "ready" };
}

/** Each provider's share of the period's spend, 0..1 (0 when nothing was paid). */
export function spendShares(rows: ProviderTotals[]): Map<string, number> {
  const total = rows.reduce((s, r) => s + Math.max(0, r.total_paid), 0);
  return new Map(rows.map((r) => [r.provider_key, total > 0 ? Math.max(0, r.total_paid) / total : 0]));
}

/** "Prices from N of M sessions". */
export function priceCoverage(rows: ProviderTotals[]): { priced: number; sessions: number } {
  return rows.reduce(
    (acc, r) => ({ priced: acc.priced + r.priced_sessions, sessions: acc.sessions + r.sessions_count }),
    { priced: 0, sessions: 0 },
  );
}

/** AC/DC share of a provider's kWh, 0..1 each; null when it has no kWh of a known type. */
export function acDcMix(row: ProviderTotals): { ac: number; dc: number } | null {
  const known = row.ac_kwh + row.dc_kwh;
  if (known <= 0) return null;
  return { ac: row.ac_kwh / known, dc: row.dc_kwh / known };
}

export interface SeriesKey {
  key: string;
  name: string;
}

/**
 * The providers drawn as their own series: the top `n` named providers by spend, then "Other"
 * for the rest (Unspecified included) when the rest spent anything. Order = colour order, and
 * it follows the provider, not the bar: a period without that provider keeps the same colours.
 */
export function topProviderSeries(rows: ProviderTotals[], n = 5): { series: SeriesKey[]; topKeys: Set<string> } {
  const named = rows
    .filter((r) => r.provider_key !== UNSPECIFIED_PROVIDER_KEY && r.total_paid > 0)
    .sort((a, b) => b.total_paid - a.total_paid);
  const top = named.slice(0, n);
  const topKeys = new Set(top.map((r) => r.provider_key));
  const restSpend = rows.filter((r) => !topKeys.has(r.provider_key)).reduce((s, r) => s + Math.max(0, r.total_paid), 0);
  const series = top.map((r) => ({ key: r.provider_key, name: r.provider_name }));
  if (restSpend > 0) series.push({ key: OTHER_PROVIDER_KEY, name: "Other" });
  return { series, topKeys };
}

/**
 * The chart-row field for a series. Provider keys come from user-typed names, so they are prefixed
 * and can never overwrite the row's own fields ("period", "label"), whatever the user typed.
 */
export function seriesDataKey(key: string): string {
  return `s_${key}`;
}

/** One chart row per period: { period, [seriesDataKey(provider_key | "__other__")]: spend }. Oldest first. */
export function stackedSpendRows(
  periods: ProviderPeriod[] | undefined,
  topKeys: Set<string>,
): Array<Record<string, number | string>> {
  const byPeriod = new Map<string, Record<string, number | string>>();
  for (const p of periods ?? []) {
    if (!(p.total_paid > 0)) continue;
    const row = byPeriod.get(p.period) ?? { period: p.period };
    const key = seriesDataKey(topKeys.has(p.provider_key) ? p.provider_key : OTHER_PROVIDER_KEY);
    row[key] = Math.round(((Number(row[key]) || 0) + p.total_paid) * 100) / 100;
    byPeriod.set(p.period, row);
  }
  return [...byPeriod.values()].sort((a, b) => String(a.period).localeCompare(String(b.period)));
}

export type ProviderInsight =
  | { kind: "cheapest"; name: string; eurPerKwh: number }
  | { kind: "most-used"; name: string; sessions: number }
  | { kind: "top-spend"; name: string; share: number }
  | { kind: "dc-savings"; name: string; eurPerKwh: number; savedEur: number };

/** A rate is shown only when it rests on at least this many priced sessions. */
export const MIN_RATE_SESSIONS = 2;
/** The DC "could have saved" chip needs this share of DC kWh to carry a real price. */
export const MIN_DC_COVERAGE = 0.8;
/** Below this the DC chip says nothing worth reading. */
export const MIN_DC_SAVING_EUR = 1;

/**
 * Chips computed from the totals. Each one is skipped when the data cannot support it:
 * - cheapest per kWh: among named providers with >= 2 priced sessions with energy;
 * - most used: by sessions, only when two or more providers are named;
 * - top spend: the biggest share, only when two or more providers spent something;
 * - DC savings: only with two or more DC providers that each have >= 2 priced DC sessions,
 *   >= 80 % of all DC kWh priced, and a saving of at least 1 EUR. It is the priced DC kWh at
 *   the cheapest DC provider's average rate, against what those sessions actually cost.
 */
export function providerInsights(rows: ProviderTotals[]): ProviderInsight[] {
  const named = rows.filter((r) => r.provider_key !== UNSPECIFIED_PROVIDER_KEY);
  const out: ProviderInsight[] = [];

  const rated = named.filter((r) => r.avg_eur_per_kwh != null && r.priced_kwh > 0 && r.rated_sessions >= MIN_RATE_SESSIONS);
  if (rated.length >= 2) {
    const cheapest = rated.reduce((a, b) => ((b.avg_eur_per_kwh ?? Infinity) < (a.avg_eur_per_kwh ?? Infinity) ? b : a));
    out.push({ kind: "cheapest", name: cheapest.provider_name, eurPerKwh: cheapest.avg_eur_per_kwh as number });
  }

  if (named.length >= 2) {
    const most = named.reduce((a, b) => (b.sessions_count > a.sessions_count ? b : a));
    out.push({ kind: "most-used", name: most.provider_name, sessions: most.sessions_count });
  }

  const spenders = named.filter((r) => r.total_paid > 0);
  if (spenders.length >= 2) {
    const shares = spendShares(rows);
    const top = spenders.reduce((a, b) => (b.total_paid > a.total_paid ? b : a));
    out.push({ kind: "top-spend", name: top.provider_name, share: shares.get(top.provider_key) ?? 0 });
  }

  const dc = dcSavings(rows);
  if (dc) out.push({ kind: "dc-savings", ...dc });
  return out;
}

export function dcSavings(rows: ProviderTotals[]): { name: string; eurPerKwh: number; savedEur: number } | null {
  const dcKwh = rows.reduce((s, r) => s + r.dc_kwh, 0);
  const dcPricedKwh = rows.reduce((s, r) => s + r.dc_priced_kwh, 0);
  if (dcKwh <= 0 || dcPricedKwh / dcKwh < MIN_DC_COVERAGE) return null;
  const dcProviders = rows.filter(
    (r) => r.provider_key !== UNSPECIFIED_PROVIDER_KEY && r.dc_priced_kwh > 0 && r.dc_priced_sessions >= MIN_RATE_SESSIONS,
  );
  if (dcProviders.length < 2) return null;
  const rate = (r: ProviderTotals) => r.dc_paid / r.dc_priced_kwh;
  const cheapest = dcProviders.reduce((a, b) => (rate(b) < rate(a) ? b : a));
  const cheapestRate = rate(cheapest);
  const paid = rows.reduce((s, r) => s + r.dc_paid, 0);
  const saved = paid - dcPricedKwh * cheapestRate;
  if (!(saved >= MIN_DC_SAVING_EUR)) return null;
  return { name: cheapest.provider_name, eurPerKwh: cheapestRate, savedEur: Math.round(saved * 100) / 100 };
}

/** True when every charging session sits in the "Unknown" place (no geofence matched). */
export function allPlacesUnknown(byPlace: Array<{ geofence_id: string | null }> | undefined): boolean {
  const list = byPlace ?? [];
  return list.length > 0 && list.every((p) => p.geofence_id == null);
}

/** Axis label for one spend bucket. A week is named by its ISO week and ISO week-numbering year, so
 *  the week starting Mon 29 Dec 2025 is "W1 2026", not "W1 2025" (review of #288). */
export function periodLabel(iso: string, unit: string | undefined): string {
  try {
    const d = parseISO(iso);
    if (Number.isNaN(d.getTime())) return iso;
    if (unit === "year") return format(d, "yyyy");
    if (unit === "month") return format(d, "MMM yyyy");
    if (unit === "week") return `W${format(d, "I")} ${format(d, "RRRR")}`;
    return format(d, "d MMM");
  } catch {
    return iso;
  }
}
