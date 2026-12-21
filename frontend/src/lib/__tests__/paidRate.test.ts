import { describe, expect, it } from "vitest";
import { averagePaidRate, savingsRateNote, showSubscriptionSavings } from "../paidRate";

const money = (v: number | null, places = 2) => (v == null ? "--" : `€${v.toFixed(places)}`);

describe("savingsRateNote", () => {
  const s = { electricity_price_eur_kwh: 0.35, petrol_price_eur_l: 1.5, priced_sessions: 2 };
  it("names the source of the rate", () => {
    expect(savingsRateNote({ ...s, electricity_price_source: "paid_in_period" }, money)).toBe("your average €0.350/kWh from 2 priced charging sessions vs €1.50/L");
    expect(savingsRateNote({ ...s, electricity_price_source: "paid_last_90_days" }, money)).toBe("your last 90 days' average €0.350/kWh from 2 priced charging sessions vs €1.50/L");
    expect(savingsRateNote({ ...s, electricity_price_source: "country_average" }, money)).toBe("country average €0.350/kWh vs €1.50/L: add charging prices to use what you pay");
  });
  it("an unknown price is said as unknown, with no rate figure (review of #290)", () => {
    expect(savingsRateNote({ ...s, electricity_price_eur_kwh: null, electricity_price_source: "unavailable" }, money)).toBe(
      "no electricity price known for your country vs €1.50/L: add charging prices to compare",
    );
  });
  it("prices too thin to use are said as such, not as missing (review of #290)", () => {
    const thin = { ...s, priced_sessions: 0, period_priced_sessions: 1 };
    expect(savingsRateNote({ ...thin, electricity_price_source: "country_average" }, money)).toBe(
      "country average €0.350/kWh vs €1.50/L: only 1 priced charging session in this period, too few to use what you pay (needs 2 covering half the energy)",
    );
    expect(savingsRateNote({ ...thin, electricity_price_eur_kwh: null, electricity_price_source: "unavailable" }, money)).toBe(
      "no electricity price known for your country vs €1.50/L: only 1 priced charging session in this period, too few to compare (needs 2 covering half the energy)",
    );
    // Enough sessions but under half the energy: the coverage reason, never "too few".
    const lowCoverage = savingsRateNote({ ...s, priced_sessions: 0, period_priced_sessions: 3, electricity_price_source: "country_average" }, money);
    expect(lowCoverage).toBe(
      "country average €0.350/kWh vs €1.50/L: 3 priced charging sessions in this period cover under half of the energy charged, too little to use what you pay",
    );
    expect(lowCoverage).not.toContain("too few");
    expect(savingsRateNote({ ...s, period_priced_sessions: 0, electricity_price_source: "country_average" }, money)).toContain(
      "add charging prices to use what you pay",
    );
  });
  it("an older backend without a source keeps the plain rate", () => {
    expect(savingsRateNote(s, money)).toBe("€0.350/kWh vs €1.50/L");
  });
});

describe("averagePaidRate", () => {
  it("reads the backend's weighted rate and coverage", () => {
    expect(averagePaidRate({ avg_paid_eur_per_kwh: 0.3, rated_sessions: 2, sessions: [{}, {}, {}] })).toEqual({ rate: 0.3, rated: 2, sessions: 3 });
    expect(averagePaidRate(null)).toEqual({ rate: null, rated: 0, sessions: 0 });
  });
});

describe("showSubscriptionSavings", () => {
  it("needs a subscription plan and something to show", () => {
    expect(showSubscriptionSavings({ has_subscription_plan: false, subscription_savings_eur: 0 })).toBe(false);
    expect(showSubscriptionSavings({ has_subscription_plan: true, subscription_savings_eur: null, subscription_usage: [] })).toBe(false);
    expect(showSubscriptionSavings({ has_subscription_plan: true, subscription_savings_eur: 0, subscription_usage: [{}] })).toBe(true);
    expect(showSubscriptionSavings({ has_subscription_plan: true, subscription_savings_eur: 3 })).toBe(true);
    expect(showSubscriptionSavings({ subscription_savings_eur: 0 })).toBe(false); // older backend
    expect(showSubscriptionSavings({ subscription_usage: [{}] })).toBe(true);
    expect(showSubscriptionSavings(null)).toBe(false);
  });
});
