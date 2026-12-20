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
