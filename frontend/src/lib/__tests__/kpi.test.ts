import { describe, expect, it } from "vitest";

import {
  costSessionsText,
  describeCostBasis,
  formatHours,
  hasKpiValue,
  kpiText,
  overviewVisibility,
  visibleNotes,
  type CostBasis,
  type OverviewCard,
  type OverviewVisibilityInput,
} from "@/lib/kpi";

describe("hasKpiValue", () => {
  it("hides a card whose figure is null or undefined", () => {
    expect(hasKpiValue(null)).toBe(false);
    expect(hasKpiValue(undefined)).toBe(false);
    expect(hasKpiValue(kpiText(null, (n) => n.toFixed(1)))).toBe(false);
  });

  it("hides NaN, an empty string, the dash placeholder and \"no data\"", () => {
    expect(hasKpiValue(Number.NaN)).toBe(false);
    expect(hasKpiValue(Number.POSITIVE_INFINITY)).toBe(false);
    expect(hasKpiValue("")).toBe(false);
    expect(hasKpiValue("  ")).toBe(false);
    expect(hasKpiValue("—")).toBe(false);
    expect(hasKpiValue("no data")).toBe(false);
    expect(hasKpiValue("No data")).toBe(false);
  });

  it("hides a figure based on 0 of N trips (the cold-weather penalty with 77 cold, 0 warm trips)", () => {
    expect(hasKpiValue(12, Math.min(77, 0))).toBe(false);
    expect(hasKpiValue("12.0", 0)).toBe(false);
  });

  it("keeps a real figure, zero included", () => {
    expect(hasKpiValue(0)).toBe(true);
    expect(hasKpiValue("0")).toBe(true);
    expect(hasKpiValue("19.8", 110)).toBe(true);
    expect(hasKpiValue(-3, 4)).toBe(true);
    expect(hasKpiValue("31.2 h")).toBe(true);
  });

  it("treats an unknown basis (null/undefined) as no constraint", () => {
    expect(hasKpiValue("4", null)).toBe(true);
    expect(hasKpiValue("4", undefined)).toBe(true);
  });
});

describe("visibleNotes", () => {
  const shown = (...cards: OverviewCard[]) => new Set<OverviewCard>(cards);

  it("drops a note when every card it explains is hidden", () => {
    const notes = ["no trips with temperature above 12 °C"];
    expect(visibleNotes(notes, shown("distance", "trips"))).toEqual([]);
  });

  it("keeps a note that explains a card on screen", () => {
    const notes = ["consumption is based on 3 of 5 trips (energy unknown for the rest)"];
    expect(visibleNotes(notes, shown("consumption"))).toEqual(notes);
    expect(visibleNotes(notes, shown("distance"))).toEqual([]);
  });

  it("keeps a note no rule knows, so a new backend note is never lost", () => {
    expect(visibleNotes(["something new"], shown())).toEqual(["something new"]);
  });

  it("filters a mixed list, keeping order", () => {
    const notes = [
      "no trips with temperature below 7 °C",
      "1 charging session still in progress, not included",
      "phantom drain needs still parks of 1-72 h with SoC at both trip ends; none in the period",
      "no polls in the period: data coverage unknown",
    ];
    expect(visibleNotes(notes, shown("chargingSessions", "coverage"))).toEqual([notes[1], notes[3]]);
  });

  it("keeps the price notes while a cost card they explain is shown", () => {
    const notes = ["no petrol (Euro95) reference price on file for XX", "no electricity reference price on file for XX"];
    expect(visibleNotes(notes, shown("chargingCost"))).toEqual([notes[1]]);
    expect(visibleNotes(notes, shown("iceEquivalent"))).toEqual([notes[0]]);
  });
});

const money = (eur: number, places = 2) => `€${eur.toFixed(places)}`;

const basis = (over: Partial<CostBasis> = {}): CostBasis => ({
  priced_sessions: 0, priced_kwh: 0, priced_eur: 0,
  estimated_sessions: 0, estimated_kwh: 0, estimated_eur: 0,
  estimate_basis: null, estimate_rate_eur_kwh: null,
  unpriced_sessions: 0, unpriced_kwh: 0, sessions_without_energy: 0,
  ...over,
});

describe("kpiText", () => {
  it("never turns a missing figure into a number", () => {
    expect(kpiText(null, (n) => n.toFixed(1))).toBeNull();
    expect(kpiText(undefined, (n) => n.toFixed(1))).toBeNull();
    expect(kpiText(Number.NaN, (n) => n.toFixed(1))).toBeNull();
  });

  it("formats a present figure, including zero", () => {
    expect(kpiText(0, (n) => n.toFixed(1))).toBe("0.0");
    expect(kpiText(19.84, (n) => n.toFixed(1))).toBe("19.8");
  });
});

describe("formatHours", () => {
  it("uses minutes under an hour and hours above", () => {
    expect(formatHours(0.5)).toBe("30 min");
    expect(formatHours(31.23)).toBe("31.2 h");
  });
});

describe("describeCostBasis", () => {
  it("says what was priced and what was estimated, and on which rate", () => {
    const text = describeCostBasis(basis({
      priced_sessions: 2, priced_kwh: 42, priced_eur: 9.1,
      estimated_sessions: 2, estimated_kwh: 118, estimated_eur: 24.8,
      estimate_basis: "user_average", estimate_rate_eur_kwh: 0.21,
    }), money, "LT");
    expect(text).toBe("4 sessions: 42 kWh priced, 118 kWh estimated at €0.21/kWh (your average)");
  });

  it("names the country when the country price was the basis", () => {
    const text = describeCostBasis(basis({
      estimated_sessions: 1, estimated_kwh: 40, estimated_eur: 7.2,
      estimate_basis: "country_price", estimate_rate_eur_kwh: 0.18,
    }), money, "LT");
    expect(text).toBe("1 session: 40 kWh estimated at €0.18/kWh (LT average)");
  });

  it("says when energy could not be priced instead of hiding it", () => {
    const text = describeCostBasis(basis({ unpriced_sessions: 1, unpriced_kwh: 40, sessions_without_energy: 2 }), money);
    expect(text).toBe("0 of 3 sessions: 40 kWh cannot be priced (no price on file), 2 sessions without an energy figure");
  });

  it("leads with how many sessions the total is made of when some are left out", () => {
    const partial = basis({ priced_sessions: 11, priced_kwh: 324, priced_eur: 121, sessions_without_energy: 1 });
    expect(costSessionsText(partial)).toBe("11 of 12 sessions");
    expect(describeCostBasis(partial, money)).toBe("11 of 12 sessions: 324 kWh priced, 1 session without an energy figure");
    expect(costSessionsText(basis({ priced_sessions: 2, priced_kwh: 10 }))).toBe("2 sessions");
    expect(costSessionsText(basis())).toBeNull();
  });

  it("is null without a basis or without sessions", () => {
    expect(describeCostBasis(null, money)).toBeNull();
    expect(describeCostBasis(basis(), money)).toBeNull();
  });
});

describe("overviewVisibility", () => {
  /** A full period with every figure known; each test knocks out what it checks. */
  const payload = (): OverviewVisibilityInput => ({
    kpis: {
      distance_km: { value: 1240, trips: 77 },
      trips: { value: 77 },
      driving_hours: { value: 31.2, trips: 77 },
      energy_used_kwh: { value: 210.4, trips: 70 },
      consumption_kwh_100km: { value: 18.2, trips: 70 },
      charging_sessions: { value: 9 },
      energy_charged_kwh: { value: 230.1, sessions: 9 },
      charging_cost_eur: { value: 41.5 },
      cost_per_100km_eur: { value: 3.35 },
      ice_equivalent_cost_eur: { value: 160 },
      phantom_drain_pct_per_day: { value: 0.8, samples: 12 },
      soc_range_pct: { min: 18, max: 92, samples: 240 },
      data_coverage_pct: { value: 97, polls: 4000 },
    },
    efficiency: { cold_penalty_pct: 21, cold_trips: 40, warm_trips: 37 },
    trip_types: { short_pct: 60, medium_pct: 35, long_pct: 5, trips: 70 },
  });
  const extra = { recentSessions: 9, hvacHasMetric: true };
  const hidden = (v: Record<OverviewCard, boolean>) => (Object.keys(v) as OverviewCard[]).filter((key) => !v[key]);

  it("shows every card when every figure is known", () => {
    expect(hidden(overviewVisibility(payload(), extra))).toEqual([]);
  });

  it("hides the Cold Weather card for 77 cold and 0 warm trips (v1.5.8 prod case)", () => {
    const a = payload();
    a.efficiency = { cold_penalty_pct: null, cold_trips: 77, warm_trips: 0 };
    expect(hidden(overviewVisibility(a, extra))).toEqual(["coldWeather"]);
    // Even a stray figure with nothing on one side is not shown.
    a.efficiency = { cold_penalty_pct: 12, cold_trips: 77, warm_trips: 0 };
    expect(hidden(overviewVisibility(a, extra))).toEqual(["coldWeather"]);
  });

  it("checks each KPI against its own basis count", () => {
    const a = payload();
    a.kpis.data_coverage_pct = { value: 0, polls: 0 };
    a.kpis.phantom_drain_pct_per_day = { value: 0, samples: 0 };
    a.kpis.energy_charged_kwh = { value: 12, sessions: 0 };
    a.kpis.soc_range_pct = { min: 40, max: 40, samples: 0 };
    expect(hidden(overviewVisibility(a, extra))).toEqual(["energyCharged", "phantomDrain", "socRange", "coverage"]);
  });

  it("hides a null figure whose basis is non-zero", () => {
    const a = payload();
    a.kpis.consumption_kwh_100km = { value: null, trips: 70 };
    a.kpis.charging_cost_eur = { value: null };
    a.kpis.ice_equivalent_cost_eur = { value: null };
    expect(hidden(overviewVisibility(a, extra))).toEqual(["consumption", "chargingCost", "iceEquivalent"]);
  });

  it("keeps a real zero count: 0 trips and 0 sessions still show", () => {
    const a = payload();
    a.kpis.trips = { value: 0 };
    a.kpis.charging_sessions = { value: 0 };
    const v = overviewVisibility(a, extra);
    expect(v.trips).toBe(true);
    expect(v.chargingSessions).toBe(true);
  });

  it("hides the detail cards that have nothing to show", () => {
    const a = payload();
    a.trip_types = { short_pct: null, medium_pct: null, long_pct: null, trips: 0 };
    expect(hidden(overviewVisibility(a, { recentSessions: 0, hvacHasMetric: false }))).toEqual(["chargingMix", "hvacCost", "tripTypes"]);
  });

  it("shows no analytics card without a payload", () => {
    const v = overviewVisibility(null, { recentSessions: 3, hvacHasMetric: false });
    expect((Object.keys(v) as OverviewCard[]).filter((key) => v[key])).toEqual(["chargingMix"]);
  });
});
