/** Which cost a charging session shows and where it came from (#188 phase 1).
 *
 * Precedence mirrors the API: plan allocation > receipt (what the user paid) > place tariff
 * (billing kWh x the charging place's tariff) > grid-average base estimate > nothing.
 */

export type CostBasis = "receipt" | "place_tariff" | "none";

export interface CostSource {
  plan_cost_eur?: number | null;
  cost_label?: string | null;
  actual_cost_eur: number | null;
  estimated_cost_eur?: number | null;
  cost_basis?: CostBasis | string | null;
  base_cost_eur?: number | null;
  place_name?: string | null;
}

export interface CostDisplay {
  amountEur: number | null;
  label: string;
}

export function sessionCostDisplay(s: CostSource): CostDisplay {
  if (s.plan_cost_eur != null) return { amountEur: s.plan_cost_eur, label: s.cost_label || "On plan" };
  // A receipt of 0 (a free charge) is still a receipt: the API reports cost_basis "receipt" for it.
  const paid = s.actual_cost_eur != null;
  if (paid) return { amountEur: s.actual_cost_eur, label: "Paid" };
  if (s.cost_basis === "place_tariff" && s.estimated_cost_eur != null) {
    return { amountEur: s.estimated_cost_eur, label: s.place_name ? `${s.place_name} tariff` : "Place tariff" };
  }
  if (s.base_cost_eur != null) return { amountEur: s.base_cost_eur, label: "Est. Base" };
  return { amountEur: null, label: "" };
}

/** A session whose position should be reverse-geocoded: no charging place, not a manual "Unknown", has a position. */
export function needsAddress(s: { place_name?: string | null; place_manual?: boolean; latitude?: number | null; longitude?: number | null }): boolean {
  return !s.place_name && !s.place_manual && s.latitude != null && s.longitude != null;
}

/**
 * Human label for the place of a session: the charging place, else the reverse-geocoded address of
 * the session's position (as the Trips page shows for trip ends), else "Unknown place".
 */
export function placeLabel(placeName: string | null | undefined, manual: boolean | undefined, address?: string | null): string {
  if (placeName) return manual ? `${placeName} (set by you)` : placeName;
  if (manual) return "Unknown place (set by you)";   // the user chose "Unknown (no tariff)": never masked by an address
  return address ? `near ${address}` : "Unknown place";
}
