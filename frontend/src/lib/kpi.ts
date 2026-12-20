/**
 * Helpers for the vehicle page's period KPI panel. A KPI that the backend could not compute is
 * null and must render as "—  no data", never as a number.
 */

export const NO_DATA = "—";

/** Format a nullable figure; null stays null so the card can show "no data". */
export function kpiText(value: number | null | undefined, format: (n: number) => string): string | null {
  if (value == null || Number.isNaN(value)) return null;
  return format(value);
}

/** "31.2 h" for anything over an hour, "45 min" below it. */
export function formatHours(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  return `${hours.toFixed(1)} h`;
}

export interface CostBasis {
  priced_sessions: number;
  priced_kwh: number | null;
  priced_eur: number | null;
  estimated_sessions: number;
  estimated_kwh: number | null;
  estimated_eur: number | null;
  estimate_basis: "user_average" | "country_price" | null;
  estimate_rate_eur_kwh: number | null;
  unpriced_sessions: number;
  unpriced_kwh: number | null;
  sessions_without_energy: number;
}

/** Sessions the cost is made of, and the period's total: "11 of 12 sessions" when some are left out. */
export function costSessionsText(basis: CostBasis | null | undefined): string | null {
  if (!basis) return null;
  const counted = basis.priced_sessions + basis.estimated_sessions;
  const total = counted + basis.unpriced_sessions + basis.sessions_without_energy;
  if (total === 0) return null;
  if (counted === total) return `${total} session${total === 1 ? "" : "s"}`;
  return `${counted} of ${total} sessions`;
}

/**
 * One line that says how the period's charging cost was put together, e.g.
 * "11 of 12 sessions: 42 kWh priced, 118 kWh estimated at €0.21/kWh (your average), 1 session without an energy figure".
 */
export function describeCostBasis(
  basis: CostBasis | null | undefined,
  formatMoney: (eur: number, places?: number) => string,
  countryCode?: string | null,
): string | null {
  if (!basis) return null;
  const parts: string[] = [];
  if (basis.priced_sessions > 0) {
    parts.push(`${(basis.priced_kwh ?? 0).toFixed(0)} kWh priced`);
  }
  if (basis.estimated_sessions > 0 && basis.estimate_rate_eur_kwh != null) {
    const source = basis.estimate_basis === "user_average"
      ? "your average"
      : `${countryCode || "country"} average`;
    parts.push(`${(basis.estimated_kwh ?? 0).toFixed(0)} kWh estimated at ${formatMoney(basis.estimate_rate_eur_kwh, 2)}/kWh (${source})`);
  }
  if (basis.unpriced_sessions > 0) {
    parts.push(`${(basis.unpriced_kwh ?? 0).toFixed(0)} kWh cannot be priced (no price on file)`);
  }
  if (basis.sessions_without_energy > 0) {
    parts.push(`${basis.sessions_without_energy} session${basis.sessions_without_energy === 1 ? "" : "s"} without an energy figure`);
  }
  if (!parts.length) return null;
  const head = costSessionsText(basis);
  return head ? `${head}: ${parts.join(", ")}` : parts.join(", ");
}

/**
 * Whether a figure on the vehicle Statistics tab is worth a card. A card whose figure is missing
 * is not rendered at all (owner's rule): null, undefined, NaN, an empty string, the "—" placeholder
 * and "no data" all mean "nothing to show". `basedOn` is the number of trips/sessions/readings the
 * figure was computed from; 0 of them means there is nothing behind the figure either. A real 0
 * ("0 trips") is a value and stays.
 */
export function hasKpiValue(value: string | number | null | undefined, basedOn?: number | null): boolean {
  if (value == null) return false;
  if (typeof value === "number" && !Number.isFinite(value)) return false;
  if (typeof value === "string") {
    const t = value.trim();
    if (t === "" || t === NO_DATA || t.toLowerCase() === "no data") return false;
  }
  if (basedOn === 0) return false;
  return true;
}

/** Every card on the vehicle Statistics tab, by the figure it shows. */
export type OverviewCard =
  | "distance" | "trips" | "drivingTime" | "energyUsed" | "consumption"
  | "chargingSessions" | "energyCharged" | "chargingCost" | "costPer100"
  | "iceEquivalent" | "phantomDrain" | "socRange" | "coverage"
  | "chargingMix" | "coldWeather" | "hvacCost" | "tripTypes";

/**
 * The cards each backend note explains (advanced-overview `notes`, analytics.py). A note whose
 * cards are all hidden explains nothing on screen and is dropped; a note that matches no rule is
 * kept, so a new note is never lost silently.
 */
const NOTE_CARDS: ReadonlyArray<[RegExp, readonly OverviewCard[]]> = [
  [/^no trips in the period/, ["distance", "drivingTime", "energyUsed", "consumption", "costPer100", "iceEquivalent", "coldWeather", "tripTypes"]],
  [/^no trips with an energy figure/, ["energyUsed", "consumption", "tripTypes"]],
  [/^consumption is based on/, ["consumption"]],
  [/^no trips with temperature (below|above)/, ["coldWeather"]],
  [/charging sessions? still in progress/, ["chargingSessions"]],
  [/^no country set/, ["chargingCost", "costPer100", "iceEquivalent"]],
  [/^no electricity reference price/, ["chargingCost", "costPer100"]],
  [/^no petrol/, ["iceEquivalent"]],
  [/^no charging sessions in the period/, ["energyCharged", "chargingCost", "costPer100", "chargingMix"]],
  [/charging sessions have no energy figure/, ["energyCharged", "chargingCost", "costPer100"]],
  [/cannot be priced/, ["chargingCost", "costPer100"]],
  [/^phantom drain/, ["phantomDrain"]],
  [/^no state-of-charge readings/, ["socRange"]],
  [/^no polls in the period/, ["coverage"]],
];

/** The notes that still explain a card on screen. */
export function visibleNotes(notes: readonly string[], shown: ReadonlySet<OverviewCard>): string[] {
  return notes.filter((note) => {
    const rule = NOTE_CARDS.find(([re]) => re.test(note));
    if (!rule) return true;
    return rule[1].some((card) => shown.has(card));
  });
}

type Counted = { value: number | null };

/** The part of the advanced-overview payload the card visibility reads. */
export interface OverviewVisibilityInput {
  kpis: {
    distance_km: Counted & { trips: number };
    trips: { value: number };
    driving_hours: Counted & { trips: number };
    energy_used_kwh: Counted & { trips: number };
    consumption_kwh_100km: Counted & { trips: number };
    charging_sessions: { value: number };
    energy_charged_kwh: Counted & { sessions: number };
    charging_cost_eur: Counted;
    cost_per_100km_eur: Counted;
    ice_equivalent_cost_eur: Counted;
    phantom_drain_pct_per_day: Counted & { samples: number };
    soc_range_pct: { min: number | null; max: number | null; samples: number };
    data_coverage_pct: Counted & { polls: number };
  };
  efficiency: { cold_penalty_pct: number | null; cold_trips: number; warm_trips: number };
  trip_types: { short_pct: number | null; medium_pct: number | null; long_pct: number | null; trips: number };
}

/**
 * Which cards of the vehicle Statistics tab are rendered. Every figure is checked with its own
 * basis count (`hasKpiValue`): the trips, sessions, readings or polls it was computed from. The
 * cold-weather comparison needs trips on both sides, so its basis is the smaller side. Without a
 * payload (analytics failed) no analytics card shows. Charging Mix counts the last 30 days'
 * sessions from the session list; HVAC Cost shows when its request found a costly band.
 */
export function overviewVisibility(
  a: OverviewVisibilityInput | null | undefined,
  extra: { recentSessions: number; hvacHasMetric: boolean },
): Record<OverviewCard, boolean> {
  const k = a?.kpis;
  const eff = a?.efficiency;
  const tt = a?.trip_types;
  const socValue = k && k.soc_range_pct.min != null && k.soc_range_pct.max != null ? k.soc_range_pct.max - k.soc_range_pct.min : null;
  return {
    distance: hasKpiValue(k?.distance_km.value, k?.distance_km.trips),
    trips: hasKpiValue(k?.trips.value),
    drivingTime: hasKpiValue(k?.driving_hours.value, k?.driving_hours.trips),
    energyUsed: hasKpiValue(k?.energy_used_kwh.value, k?.energy_used_kwh.trips),
    consumption: hasKpiValue(k?.consumption_kwh_100km.value, k?.consumption_kwh_100km.trips),
    chargingSessions: hasKpiValue(k?.charging_sessions.value),
    energyCharged: hasKpiValue(k?.energy_charged_kwh.value, k?.energy_charged_kwh.sessions),
    chargingCost: hasKpiValue(k?.charging_cost_eur.value),
    costPer100: hasKpiValue(k?.cost_per_100km_eur.value),
    iceEquivalent: hasKpiValue(k?.ice_equivalent_cost_eur.value),
    phantomDrain: hasKpiValue(k?.phantom_drain_pct_per_day.value, k?.phantom_drain_pct_per_day.samples),
    socRange: hasKpiValue(socValue, k?.soc_range_pct.samples),
    coverage: hasKpiValue(k?.data_coverage_pct.value, k?.data_coverage_pct.polls),
    chargingMix: extra.recentSessions > 0,
    coldWeather: !!eff && hasKpiValue(eff.cold_penalty_pct, Math.min(eff.cold_trips, eff.warm_trips)),
    hvacCost: extra.hvacHasMetric,
    tripTypes: !!tt && tt.trips > 0 && [tt.short_pct, tt.medium_pct, tt.long_pct].some((p) => p != null),
  };
}
