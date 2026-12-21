/**
 * The €/kWh you actually paid, as the backend computes it (services/paid_rate.py), and the words
 * the EV vs ICE page and the Charging page put around it. Presentation only: every figure comes
 * from the API; nothing here is a fallback price.
 */

/** "unavailable": no paid rate and no country price, so the EV cost is unknown (never 0). */
export type ElectricityPriceSource = "paid_in_period" | "paid_last_90_days" | "country_average" | "unavailable";

/** The /analytics/ice-tco summary fields the savings banner reads. */
export interface IceTcoRateSummary {
  /** null when unavailable. */
  electricity_price_eur_kwh: number | null;
  petrol_price_eur_l: number;
  /** Absent on an older backend: the banner then says only the rate, as before. */
  electricity_price_source?: ElectricityPriceSource;
  priced_sessions?: number;
  priced_kwh?: number;
  /** The window's own priced sessions with energy, also when too few to set the rate. */
  period_priced_sessions?: number;
}

type Money = (amountEur: number | null, places?: number) => string;

/**
 * Why the paid rate was not used. With some prices in the period they were too few or covered too
 * little of the energy (2 sessions, half the kWh: services/paid_rate.py), which is not the same as
 * no prices at all (review of #290).
 */
function fallbackHint(s: IceTcoRateSummary, goal: string): string {
  const m = s.period_priced_sessions ?? 0;
  if (m === 1) {
    return `only 1 priced charging session in this period, too few to ${goal} (needs 2 covering half the energy)`;
  }
  if (m > 1) {
    // Enough sessions, so the energy coverage rule failed: say that, never "too few" (review of #290).
    return `${m} priced charging sessions in this period cover under half of the energy charged, too little to ${goal}`;
  }
  return `add charging prices to ${goal}`;
}

/** The text after "saved vs ICE": the electricity rate, where it comes from, and the petrol price. */
export function savingsRateNote(s: IceTcoRateSummary, money: Money): string {
  const rate = `${money(s.electricity_price_eur_kwh, 3)}/kWh`;
  const petrol = `${money(s.petrol_price_eur_l)}/L`;
  const n = s.priced_sessions ?? 0;
  // A receipt or a plan cost: both are what was paid, so "priced", never "receipts" (review of #290).
  const priced = `${n} priced charging session${n === 1 ? "" : "s"}`;
  switch (s.electricity_price_source) {
    case "paid_in_period":
      return `your average ${rate} from ${priced} vs ${petrol}`;
    case "paid_last_90_days":
      return `your last 90 days' average ${rate} from ${priced} vs ${petrol}`;
    case "unavailable":
      return `no electricity price known for your country vs ${petrol}: ${fallbackHint(s, "compare")}`;
    case "country_average":
      return `country average ${rate} vs ${petrol}: ${fallbackHint(s, "use what you pay")}`;
    default:
      return `${rate} vs ${petrol}`;
  }
}

/** The /analytics/charging-economics fields the Charging page's price tiles read. */
export interface PaidRateEconomics {
  avg_paid_eur_per_kwh?: number | null;
  rated_sessions?: number;
  sessions?: unknown[];
  subscription_savings_eur?: number | null;
  subscription_usage?: unknown[];
  has_subscription_plan?: boolean;
}

/** The overall paid €/kWh, weighted by kWh, and how many of the period's sessions it rests on. */
export function averagePaidRate(e: PaidRateEconomics | null | undefined): {
  rate: number | null;
  rated: number;
  sessions: number;
} {
  return {
    rate: e?.avg_paid_eur_per_kwh ?? null,
    rated: e?.rated_sessions ?? 0,
    sessions: e?.sessions?.length ?? 0,
  };
}

/**
 * The subscription-savings tile only for someone with a subscription: a subscription plan, and
 * either some savings or some usage to show (an empty "€0.00" says nothing). An older backend
 * without has_subscription_plan falls back to "usage or savings exist".
 */
export function showSubscriptionSavings(e: PaidRateEconomics | null | undefined): boolean {
  if (!e) return false;
  const usage = (e.subscription_usage?.length ?? 0) > 0;
  const savings = (e.subscription_savings_eur ?? 0) > 0;
  const hasPlan = e.has_subscription_plan ?? (usage || savings);
  return hasPlan && (usage || savings);
}
