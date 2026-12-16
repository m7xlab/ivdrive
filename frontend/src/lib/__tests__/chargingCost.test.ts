import { describe, it, expect } from "vitest";
import { needsAddress, placeLabel, sessionCostDisplay } from "../chargingCost";

describe("sessionCostDisplay (#188)", () => {
  it("shows the plan allocation first", () => {
    expect(sessionCostDisplay({ plan_cost_eur: 3.2, cost_label: "On plan", actual_cost_eur: 9, estimated_cost_eur: 8 }))
      .toEqual({ amountEur: 3.2, label: "On plan" });
  });

  it("a receipt beats the place tariff", () => {
    expect(sessionCostDisplay({ actual_cost_eur: 5.5, estimated_cost_eur: 8.13, cost_basis: "receipt", place_name: "Home" }))
      .toEqual({ amountEur: 5.5, label: "Paid" });
  });

  it("a free charge (0 EUR receipt) is still a receipt, not an estimate", () => {
    expect(sessionCostDisplay({ actual_cost_eur: 0, estimated_cost_eur: 8.13, cost_basis: "receipt", place_name: "Home", base_cost_eur: 9.9 }))
      .toEqual({ amountEur: 0, label: "Paid" });
  });

  it("uses the place tariff when nothing was paid", () => {
    expect(sessionCostDisplay({ actual_cost_eur: null, estimated_cost_eur: 8.13, cost_basis: "place_tariff", place_name: "Home", base_cost_eur: 9.9 }))
      .toEqual({ amountEur: 8.13, label: "Home tariff" });
  });

  it("an unknown place never shows a tariff, only the base estimate", () => {
    expect(sessionCostDisplay({ actual_cost_eur: null, estimated_cost_eur: null, cost_basis: "none", place_name: null, base_cost_eur: 9.9 }))
      .toEqual({ amountEur: 9.9, label: "Est. Base" });
    expect(sessionCostDisplay({ actual_cost_eur: null, cost_basis: "none" })).toEqual({ amountEur: null, label: "" });
  });

  it("labels the place and a manual choice", () => {
    expect(placeLabel("Home", false)).toBe("Home");
    expect(placeLabel("Home", true)).toBe("Home (set by you)");
    // No charging place: the address of the session's position, as the Trips page shows for trips.
    expect(placeLabel(null, false, "Gedimino pr. 9, Vilnius")).toBe("near Gedimino pr. 9, Vilnius");
    // "Unknown (no tariff)" chosen by hand stays a visible manual choice (review of #268).
    expect(placeLabel(null, true, "Gedimino pr. 9, Vilnius")).toBe("Unknown place (set by you)");
    expect(placeLabel("Home", false, "Gedimino pr. 9, Vilnius")).toBe("Home");
    expect(placeLabel(null, false, null)).toBe("Unknown place");
    expect(placeLabel(undefined, undefined)).toBe("Unknown place");
    expect(placeLabel(null, false)).toBe("Unknown place");
  });
});

describe("needsAddress", () => {
  it("resolves an address only for a session without a place, not set by hand, with a position", () => {
    expect(needsAddress({ place_name: null, place_manual: false, latitude: 54.68, longitude: 25.28 })).toBe(true);
    expect(needsAddress({ place_name: "Home", place_manual: false, latitude: 54.68, longitude: 25.28 })).toBe(false);
    expect(needsAddress({ place_name: null, place_manual: true, latitude: 54.68, longitude: 25.28 })).toBe(false);   // manual "Unknown (no tariff)"
    expect(needsAddress({ place_name: null, place_manual: false, latitude: null, longitude: null })).toBe(false);
    expect(needsAddress({})).toBe(false);
  });
});
