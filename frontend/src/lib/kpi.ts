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
