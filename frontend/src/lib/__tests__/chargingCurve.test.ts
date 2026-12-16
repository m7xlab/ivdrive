import { describe, expect, it } from "vitest";

import { curveAvgKw, curvePeakKw } from "../chargingCurve";

describe("charging curve headline figures", () => {
  it("are unknown (null), not 0 kW, when the period has no curve points (review of #272)", () => {
    expect(curvePeakKw([])).toBeNull();
    expect(curveAvgKw([])).toBeNull();
  });

  it("keep the page's existing maths: peak of max_power_kw, mean of avg_power_kw, one decimal", () => {
    const curve = [
      { max_power_kw: 42.5, avg_power_kw: 30 },
      { max_power_kw: 88.04, avg_power_kw: 61 },
      { max_power_kw: 12, avg_power_kw: 10.5 },
    ];
    expect(curvePeakKw(curve)).toBe("88.0");
    expect(curveAvgKw(curve)).toBe("33.8");
  });

  it("a real zero stays a value", () => {
    expect(curvePeakKw([{ max_power_kw: 0, avg_power_kw: 0 }])).toBe("0.0");
  });
});
