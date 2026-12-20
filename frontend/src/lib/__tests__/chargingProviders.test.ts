import { describe, expect, it } from "vitest";
import {
  periodLabel,
  acDcMix,
  allPlacesUnknown,
  dcSavings,
  OTHER_PROVIDER_KEY,
  priceCoverage,
  providerInsights,
  providerSpendState,
  seriesDataKey,
  spendShares,
  stackedSpendRows,
  topProviderSeries,
  UNSPECIFIED_PROVIDER_KEY,
  type ProviderTotals,
} from "../chargingProviders";

// Synthetic providers and amounts only.
function prov(key: string, over: Partial<ProviderTotals> = {}): ProviderTotals {
  return {
    provider_key: key,
    provider_name: key === UNSPECIFIED_PROVIDER_KEY ? "Unspecified" : key,
    sessions_count: 2,
    total_kwh: 40,
    total_paid: 10,
    priced_sessions: 2,
    rated_sessions: 2,
    priced_kwh: 40,
    avg_eur_per_kwh: 0.25,
    min_eur_per_kwh: 0.2,
    max_eur_per_kwh: 0.3,
    ac_kwh: 40,
    dc_kwh: 0,
    unknown_type_kwh: 0,
    dc_priced_kwh: 0,
    dc_paid: 0,
    dc_priced_sessions: 0,
    first_seen: null,
    last_seen: null,
    ...over,
  };
}

describe("providerSpendState", () => {
  it("empty, no providers, no prices, ready", () => {
    expect(providerSpendState(undefined).kind).toBe("empty");
    expect(providerSpendState([prov(UNSPECIFIED_PROVIDER_KEY)]).kind).toBe("no-providers");
    expect(providerSpendState([prov("ProviderA", { total_paid: 0, priced_sessions: 0 })]).kind).toBe("no-prices");
    expect(providerSpendState([prov("ProviderA"), prov(UNSPECIFIED_PROVIDER_KEY)]).kind).toBe("ready");
  });

  it("a real paid figure of 0 (free charger) is a price, not missing data (review of #288)", () => {
    const free = prov("ProviderF", { total_paid: 0, priced_sessions: 3, avg_eur_per_kwh: 0, min_eur_per_kwh: 0, max_eur_per_kwh: 0 });
    expect(providerSpendState([free]).kind).toBe("ready");
  });
});

describe("shares and coverage", () => {
  it("share of spend sums to 1 and ignores negative or zero spend", () => {
    const s = spendShares([prov("A", { total_paid: 30 }), prov("B", { total_paid: 10 }), prov("C", { total_paid: 0 })]);
    expect(s.get("A")).toBeCloseTo(0.75);
    expect(s.get("B")).toBeCloseTo(0.25);
    expect(s.get("C")).toBe(0);
  });

  it("no spend at all gives 0 shares, not NaN", () => {
    expect(spendShares([prov("A", { total_paid: 0 })]).get("A")).toBe(0);
  });

  it("coverage counts priced of all sessions", () => {
    expect(priceCoverage([prov("A", { priced_sessions: 3, sessions_count: 4 }), prov("B", { priced_sessions: 0, sessions_count: 2 })]))
      .toEqual({ priced: 3, sessions: 6 });
  });

  it("AC/DC mix ignores kWh of unknown type", () => {
    expect(acDcMix(prov("A", { ac_kwh: 10, dc_kwh: 30, unknown_type_kwh: 50 }))).toEqual({ ac: 0.25, dc: 0.75 });
    expect(acDcMix(prov("A", { ac_kwh: 0, dc_kwh: 0 }))).toBeNull();
  });
});

describe("top 5 + Other", () => {
  const rows = ["P1", "P2", "P3", "P4", "P5", "P6", "P7"].map((k, i) => prov(k, { total_paid: 70 - i * 10 }));

  it("keeps the five biggest spenders and folds the rest and Unspecified into Other", () => {
    const { series, topKeys } = topProviderSeries([...rows, prov(UNSPECIFIED_PROVIDER_KEY, { total_paid: 99 })]);
    expect(series.map((s) => s.key)).toEqual(["P1", "P2", "P3", "P4", "P5", OTHER_PROVIDER_KEY]);
    expect(topKeys.has(UNSPECIFIED_PROVIDER_KEY)).toBe(false);
  });

  it("no Other series when nothing is left over", () => {
    const { series } = topProviderSeries(rows.slice(0, 3));
    expect(series.map((s) => s.key)).toEqual(["P1", "P2", "P3"]);
  });

  it("stacked rows sum the rest into Other per period, oldest first", () => {
    const { topKeys } = topProviderSeries(rows);
    const out = stackedSpendRows(
      [
        { period: "2026-02-01", provider_key: "P1", total_paid: 5, total_kwh: 10 },
        { period: "2026-01-01", provider_key: "P6", total_paid: 2.5, total_kwh: 5 },
        { period: "2026-01-01", provider_key: "P7", total_paid: 1.25, total_kwh: 5 },
        { period: "2026-01-01", provider_key: "P2", total_paid: 0, total_kwh: 5 },
      ],
      topKeys,
    );
    expect(out).toEqual([
      { period: "2026-01-01", [seriesDataKey(OTHER_PROVIDER_KEY)]: 3.75 },
      { period: "2026-02-01", [seriesDataKey("P1")]: 5 },
    ]);
  });

  it('a provider typed as "Period" or "Label" cannot overwrite the row\'s own fields (review of #288)', () => {
    const { topKeys } = topProviderSeries([prov("period", { total_paid: 9 }), prov("label", { total_paid: 8 })]);
    const out = stackedSpendRows(
      [
        { period: "2026-03-01", provider_key: "period", total_paid: 4, total_kwh: 10 },
        { period: "2026-03-01", provider_key: "label", total_paid: 3, total_kwh: 10 },
        { period: "2026-01-01", provider_key: "period", total_paid: 2, total_kwh: 10 },
      ],
      topKeys,
    );
    expect(out).toEqual([
      { period: "2026-01-01", [seriesDataKey("period")]: 2 },
      { period: "2026-03-01", [seriesDataKey("period")]: 4, [seriesDataKey("label")]: 3 },
    ]);
  });
});

describe("insight chips", () => {
  it("cheapest per kWh, most used and biggest spend", () => {
    const chips = providerInsights([
      prov("ProviderA", { avg_eur_per_kwh: 0.5, sessions_count: 9, total_paid: 50 }),
      prov("Home", { avg_eur_per_kwh: 0.2, sessions_count: 4, total_paid: 10 }),
      prov(UNSPECIFIED_PROVIDER_KEY, { avg_eur_per_kwh: 0.01, sessions_count: 30, total_paid: 1 }),
    ]);
    expect(chips).toContainEqual({ kind: "cheapest", name: "Home", eurPerKwh: 0.2 });
    expect(chips).toContainEqual({ kind: "most-used", name: "ProviderA", sessions: 9 });
    const top = chips.find((c) => c.kind === "top-spend");
    expect(top && top.kind === "top-spend" && top.name).toBe("ProviderA");
  });

  it("a rate from a single priced session is not called the cheapest", () => {
    const chips = providerInsights([
      prov("ProviderA", { avg_eur_per_kwh: 0.5 }),
      prov("ProviderB", { avg_eur_per_kwh: 0.1, priced_sessions: 1, rated_sessions: 1 }),
    ]);
    expect(chips.find((c) => c.kind === "cheapest")).toBeUndefined();
  });

  it("a 0 kWh priced session does not count towards the rate minimum (review of #288)", () => {
    // Two priced sessions, but only one with energy: the rate is one sample, so no "cheapest" chip.
    const chips = providerInsights([
      prov("ProviderA", { avg_eur_per_kwh: 0.5 }),
      prov("ProviderB", { avg_eur_per_kwh: 0.1, priced_sessions: 2, rated_sessions: 1 }),
    ]);
    expect(chips.find((c) => c.kind === "cheapest")).toBeUndefined();
  });

  it("one provider gives no comparison chips", () => {
    expect(providerInsights([prov("ProviderA"), prov(UNSPECIFIED_PROVIDER_KEY)])).toEqual([]);
  });

  const dc = (key: string, kwh: number, paid: number, sessions = 3) =>
    prov(key, { ac_kwh: 0, dc_kwh: kwh, dc_priced_kwh: kwh, dc_paid: paid, dc_priced_sessions: sessions, total_paid: paid });

  it("DC savings: priced DC kWh at the cheapest DC provider's average rate", () => {
    // A: 100 kWh for 40 (0.40/kWh); B: 50 kWh for 30 (0.60/kWh). All 150 kWh at 0.40 = 60 vs 70 paid.
    expect(dcSavings([dc("ProviderA", 100, 40), dc("ProviderB", 50, 30)])).toEqual({ name: "ProviderA", eurPerKwh: 0.4, savedEur: 10 });
  });

  it("DC savings is skipped when DC coverage is low", () => {
    const low = prov("ProviderC", { ac_kwh: 0, dc_kwh: 200, dc_priced_kwh: 0, dc_paid: 0, dc_priced_sessions: 0 });
    expect(dcSavings([dc("ProviderA", 100, 40), dc("ProviderB", 50, 30), low])).toBeNull();
  });

  it("DC savings is skipped with one DC provider, a thin cheapest rate, or a tiny saving", () => {
    expect(dcSavings([dc("ProviderA", 100, 40)])).toBeNull();
    expect(dcSavings([dc("ProviderA", 100, 40, 1), dc("ProviderB", 50, 30)])).toBeNull();
    expect(dcSavings([dc("ProviderA", 100, 40), dc("ProviderB", 1, 0.45)])).toBeNull();
  });
});

describe("allPlacesUnknown", () => {
  it("true only when every place row is Unknown", () => {
    expect(allPlacesUnknown([{ geofence_id: null }])).toBe(true);
    expect(allPlacesUnknown([{ geofence_id: null }, { geofence_id: "g1" }])).toBe(false);
    expect(allPlacesUnknown([])).toBe(false);
    expect(allPlacesUnknown(undefined)).toBe(false);
  });
});

describe("periodLabel", () => {
  it("names a week by its ISO week-numbering year across the new year (review of #288)", () => {
    expect(periodLabel("2025-12-29", "week")).toBe("W1 2026");
    expect(periodLabel("2026-12-21", "week")).toBe("W52 2026");
  });
  it("labels days, months and years, and leaves an unparseable value as it is", () => {
    expect(periodLabel("2026-03-05", "day")).toBe("5 Mar");
    expect(periodLabel("2026-03-01", "month")).toBe("Mar 2026");
    expect(periodLabel("2026-01-01", "year")).toBe("2026");
    expect(periodLabel("not-a-date", "week")).toBe("not-a-date");
  });
});
