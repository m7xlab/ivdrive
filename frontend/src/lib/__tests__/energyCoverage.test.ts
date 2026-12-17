import { describe, expect, it } from "vitest";

import { energyCoverageText } from "../energyCoverage";

describe("energyCoverageText (review of #277)", () => {
  it("says when a period's energy covers only some drives", () => {
    expect(energyCoverageText({ drives_count: 2, energy_drives_count: 1, total_kwh_consumed: 5.22 })).toBe("based on 1 of 2 drives");
  });

  it("is silent when complete, unknown, or from an older backend", () => {
    expect(energyCoverageText({ drives_count: 2, energy_drives_count: 2, total_kwh_consumed: 5.22 })).toBeNull();
    expect(energyCoverageText({ drives_count: 2, energy_drives_count: 0, total_kwh_consumed: null })).toBeNull();
    expect(energyCoverageText({ drives_count: 2, total_kwh_consumed: 5.22 })).toBeNull();
  });
});
