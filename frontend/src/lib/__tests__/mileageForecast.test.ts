import { describe, expect, it } from "vitest";
import { buildMileageSeries, windowCalendarDays, forecastHorizonDays, linearRegression } from "../mileageForecast";

const DAY = 86_400_000;
const r = (iso: string, km: number | null) => ({ captured_at: iso, mileage_in_km: km });

describe("forecastHorizonDays", () => {
  it("follows the viewed window, clamped to 7..90 days", () => {
    expect(forecastHorizonDays("2026-12-09T00:00:00Z", "2026-12-17T00:00:00Z")).toBe(8);
    expect(forecastHorizonDays("2026-12-16T00:00:00Z", "2026-12-17T00:00:00Z")).toBe(7);
    expect(forecastHorizonDays("2025-12-17T00:00:00Z", "2026-12-17T00:00:00Z")).toBe(90);
    expect(forecastHorizonDays("nonsense", "2026-12-17T00:00:00Z")).toBe(90);
  });
});

describe("linearRegression", () => {
  it("fits a line and refuses a single x", () => {
    expect(linearRegression([{ x: 0, y: 1 }, { x: 2, y: 5 }])).toEqual({ slope: 2, intercept: 1 });
    expect(linearRegression([{ x: 1, y: 1 }, { x: 1, y: 2 }])).toBeNull();
    expect(linearRegression([{ x: 1, y: 1 }])).toBeNull();
  });
});

describe("buildMileageSeries", () => {
  const readings = [r("2026-12-16T08:00:00Z", 44500), r("2026-12-10T08:00:00Z", 44000), r("2026-12-12T08:00:00Z", 44150)];

  it("places points by time (epoch ms) in order, the forecast starting on the last reading", () => {
    const s = buildMileageSeries(readings, [80, 0, 70, 0, 75, 60, 90], 8);
    expect(s.model).toBe("usage");
    expect(s.readings).toBe(3);
    const ts = s.points.map((p) => p.t);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
    const last = s.points[2];
    expect(last).toEqual({ t: Date.parse("2026-12-16T08:00:00Z"), mileage: 44500, forecast: 44500 });
    const end = s.points[s.points.length - 1];
    expect(end.t - last.t).toBe(8 * DAY);
    expect(end.mileage).toBeNull();
    // 375 km over 7 stats days -> 53.57 km/day for 8 days
    expect(end.forecast).toBe(Math.round(44500 + (375 / 7) * 8));
    expect(s.avgDailyKm).toBeCloseTo(375 / 7);
  });

  it("averages over the calendar days of the window, not only the active days (review of #277)", () => {
    // 300 km on 3 active days inside a 7-day window: 300 / 7 per day, not 100.
    const s = buildMileageSeries(readings, [100, 120, 80], 7, 7);
    expect(s.model).toBe("usage");
    expect(s.avgDailyKm).toBeCloseTo(300 / 7);
    expect(s.statsDays).toBe(7);
    const end = s.points[s.points.length - 1];
    expect(end.forecast).toBe(Math.round(44500 + (300 / 7) * 7));
  });

  it("counts the window's calendar days inclusively, whatever convention `to` uses (review of #278)", () => {
    const from = new Date(2026, 11, 10, 0, 0, 0);
    expect(windowCalendarDays(from, new Date(2026, 11, 16, 23, 59, 59, 999))).toBe(7);   // end of the last day
    expect(windowCalendarDays(from, new Date(2026, 11, 16, 0, 0, 0))).toBe(7);           // start of the last day
    expect(windowCalendarDays(from, from)).toBe(1);
  });

  it("leaves days with an unknown distance out of the average (review of #278)", () => {
    // 300 km on 3 known days, 2 unknown days, 7-day window: 300 / 5, not 300 / 7.
    const s = buildMileageSeries(readings, [100, 120, 80, null, null], 7, 7);
    expect(s.avgDailyKm).toBeCloseTo(300 / 5);
  });

  it("the forecast spans the horizon, not 90 days squeezed into the last slot", () => {
    const s = buildMileageSeries(readings, [80, 70, 75], 30);
    const fc = s.points.filter((p) => p.mileage == null);
    expect(fc.length).toBeGreaterThanOrEqual(10);
    expect(fc[fc.length - 1].t - Date.parse("2026-12-16T08:00:00Z")).toBe(30 * DAY);
  });

  it("falls back to the linear trend without three driving days", () => {
    const s = buildMileageSeries(readings, [80, 0], 7);
    expect(s.model).toBe("trend");
    expect(s.avgDailyKm).toBeNull();
  });

  it("drops readings without a mileage instead of drawing 0; nothing left means no data", () => {
    const s = buildMileageSeries([r("2026-12-10T08:00:00Z", null), r("bad", 5)], [80, 70, 75], 7);
    expect(s.readings).toBe(0);
    expect(s.model).toBeNull();
    expect(s.points).toEqual([]);
  });

  it("a single reading and no stats gives the reading and no forecast", () => {
    const s = buildMileageSeries([r("2026-12-10T08:00:00Z", 44000)], [null, null], 7);
    expect(s.model).toBeNull();
    expect(s.points).toEqual([{ t: Date.parse("2026-12-10T08:00:00Z"), mileage: 44000, forecast: null }]);
  });
});
