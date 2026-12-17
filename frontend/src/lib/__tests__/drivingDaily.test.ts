import { describe, expect, it } from "vitest";
import { drivingChartRows, hasMetricData, periodDayKey } from "../drivingDaily";

const row = (period: string, km: number | null, kwh: number | null, drives = 1) => ({
  period,
  drives_count: drives,
  total_distance_km: km,
  total_kwh_consumed: kwh,
});

describe("periodDayKey", () => {
  it("reads the calendar day the API names, whatever the time part", () => {
    expect(periodDayKey("2026-12-09T00:00:00")).toBe("2026-12-09");
    expect(periodDayKey("2026-12-09T00:00:00+02:00")).toBe("2026-12-09");
    expect(periodDayKey("")).toBeNull();
  });
});

describe("drivingChartRows", () => {
  const api = [row("2026-12-12T00:00:00", 40, null, 2), row("2026-12-10T00:00:00", 35.5, 5.22), row("2026-12-09T00:00:00", 0, 0, 0)];

  it("orders oldest first and keeps unknown energy as null, not 0", () => {
    const bars = drivingChartRows(api);
    expect(bars.map((b) => b.key)).toEqual(["2026-12-09", "2026-12-10", "2026-12-12"]);
    expect(bars[2]).toMatchObject({ distanceKm: 40, energyKwh: null, drives: 2 });
    expect(bars[0]).toMatchObject({ distanceKm: 0, energyKwh: 0, drives: 0 });
  });

  it("fills every day of the window; a day the API did not return has no values", () => {
    const bars = drivingChartRows(api, { from: new Date(2026, 11, 9, 0, 0), to: new Date(2026, 11, 13, 23, 59, 59) });
    expect(bars.map((b) => b.key)).toEqual(["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    expect(bars[2]).toMatchObject({ distanceKm: null, energyKwh: null, drives: null });
    expect(bars[1]).toMatchObject({ distanceKm: 35.5, energyKwh: 5.22 });
  });

  it("keeps a row outside the window and skips rows without a date", () => {
    const bars = drivingChartRows([...api, row("garbage", 1, 1)], { from: new Date(2026, 11, 10), to: new Date(2026, 11, 10, 23) });
    expect(bars.map((b) => b.key)).toEqual(["2026-12-09", "2026-12-10", "2026-12-12"]);
  });

  it("caps a runaway window", () => {
    const bars = drivingChartRows([], { from: new Date(2000, 0, 1), to: new Date(2026, 0, 1) });
    expect(bars.length).toBe(400);
  });
});

describe("hasMetricData", () => {
  it("is false when every bar is a gap for that metric", () => {
    const bars = drivingChartRows([row("2026-12-10T00:00:00", 12, null)]);
    expect(hasMetricData(bars, "distance")).toBe(true);
    expect(hasMetricData(bars, "energy")).toBe(false);
  });
});
