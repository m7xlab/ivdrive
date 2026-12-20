import { describe, expect, it } from "vitest";

import {
  costSessionsText,
  describeCostBasis,
  formatHours,
  hasKpiValue,
  kpiText,
  visibleNotes,
  type CostBasis,
  type OverviewCard,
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
