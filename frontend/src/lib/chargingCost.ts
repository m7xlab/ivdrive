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

/** Human label for the place of a session. */
export function placeLabel(placeName: string | null | undefined, manual: boolean | undefined): string {
  const name = placeName || "Unknown place";
  return manual ? `${name} (set by you)` : name;
}
