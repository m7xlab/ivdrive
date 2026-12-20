import { describe, expect, it } from "vitest";
import { resolveStatisticsTab, TAB_ALIASES, VALID_TABS } from "../statisticsTabs";

describe("statistics tabs", () => {
  it("has exactly the ten pages, in order", () => {
    expect([...VALID_TABS]).toEqual([
      "car-overview",
      "trips",
      "movement",
      "driving",
      "charging",
      "battery-soh",
      "climate",
      "efficiency",
      "ice-tco",
      "predictive-soc",
    ]);
  });

  it.each([
    ["driving-stats", "driving"],
    ["mileage", "driving"],
    ["charging-stats", "charging"],
    ["charging-curve", "charging"],
    ["charging-curve-integrals", "charging"],
    ["climate-penalty", "climate"],
    ["hvac-isolation", "climate"],
    ["speed-temp-matrix", "efficiency"],
    ["route-efficiency", "efficiency"],
    ["elevation-penalty", "efficiency"],
    // the aliases that existed before the merge
    ["elevation", "efficiency"],
    ["speed-temp", "efficiency"],
    ["ice-vs-ev", "ice-tco"],
    ["arrival-soc", "predictive-soc"],
  ])("old slug %s redirects to %s", (oldSlug, page) => {
    expect(TAB_ALIASES[oldSlug]).toBe(page);
    expect(resolveStatisticsTab(oldSlug)).toBe(page);
  });

  it("every alias lands on a valid page and no alias shadows a page", () => {
    for (const [slug, target] of Object.entries(TAB_ALIASES)) {
      expect(VALID_TABS).toContain(target);
      expect(VALID_TABS as readonly string[]).not.toContain(slug);
    }
  });

  it("valid pages resolve to themselves and unknown slugs to null", () => {
    for (const tab of VALID_TABS) expect(resolveStatisticsTab(tab)).toBe(tab);
    expect(resolveStatisticsTab("nope")).toBeNull();
    expect(resolveStatisticsTab("")).toBeNull();
  });
});
