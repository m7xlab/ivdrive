import { describe, expect, it } from "vitest";

import {
  calendarDaysBetween,
  chartTimeDomain,
  dailyOdometer,
  kmLeftNow,
  projectService,
  recentPace,
  roundProjected,
  serviceDueDate,
  trackingStartInWindow,
  visibleMaintenanceTiles,
  type MaintenanceReport,
} from "../maintenance";
import { averageDailyDistance } from "../mileageForecast";

// Synthetic figures only. Dates are built from local parts so the tests hold in every time zone.
const at = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h);
const iso = (y: number, m: number, d: number, h = 9) => at(y, m, d, h).toISOString();

const report = (over: Partial<MaintenanceReport> = {}): MaintenanceReport => ({
  captured_at: iso(2026, 12, 16),
  mileage_in_km: 20_000,
  inspection_due_in_days: null,
  inspection_due_in_km: null,
  oil_service_due_in_days: null,
  oil_service_due_in_km: null,
  ...over,
});

describe("visibleMaintenanceTiles", () => {
  it("hides every tile whose figure is unknown (no '—' tiles)", () => {
    expect(visibleMaintenanceTiles(report({ inspection_due_in_days: 400 }))).toEqual(["odometer", "inspectionDays"]);
  });

  it("shows all five when every figure is known, in a fixed order", () => {
    const r = report({ inspection_due_in_days: 400, inspection_due_in_km: 15_000, oil_service_due_in_days: 200, oil_service_due_in_km: 8_000 });
    expect(visibleMaintenanceTiles(r)).toEqual(["odometer", "inspectionDays", "inspectionKm", "oilDays", "oilKm"]);
  });

  it("a real 0 is a value, NaN is not", () => {
    expect(visibleMaintenanceTiles(report({ mileage_in_km: null, inspection_due_in_days: 0, inspection_due_in_km: Number.NaN }))).toEqual([
      "inspectionDays",
    ]);
  });

  it("falls back to the newest odometer reading for the odometer tile", () => {
    expect(visibleMaintenanceTiles(report({ mileage_in_km: null }), 20_500)).toEqual(["odometer"]);
    expect(visibleMaintenanceTiles(null, 20_500)).toEqual(["odometer"]);
    expect(visibleMaintenanceTiles(null, null)).toEqual([]);
  });
});

describe("serviceDueDate", () => {
  it("counts the days from the report's day, not from today", () => {
    expect(serviceDueDate(iso(2026, 12, 10), 30)).toEqual(at(2027, 1, 9, 0));
    expect(calendarDaysBetween(at(2026, 12, 16, 15), at(2027, 1, 9, 0))).toBe(24);
  });

  it("is null without a figure or a valid time", () => {
    expect(serviceDueDate(iso(2026, 12, 10), null)).toBeNull();
    expect(serviceDueDate("not a date", 10)).toBeNull();
  });
});

describe("dailyOdometer", () => {
  it("keeps the latest reading of each day, oldest day first, and drops unknown readings", () => {
    const out = dailyOdometer([
      { captured_at: iso(2026, 12, 2, 18), mileage_in_km: 20_060 },
      { captured_at: iso(2026, 12, 1, 8), mileage_in_km: 20_000 },
      { captured_at: iso(2026, 12, 1, 20), mileage_in_km: 20_040 },
      { captured_at: iso(2026, 12, 2, 7), mileage_in_km: 20_045 },
      { captured_at: iso(2026, 12, 3, 7), mileage_in_km: null },
    ]);
    expect(out.map((p) => p.km)).toEqual([20_040, 20_060]);
  });
});

describe("recentPace", () => {
  const window = { from: at(2026, 11, 16, 0), to: at(2026, 12, 15, 23) }; // 30 calendar days

  it("averages over calendar days, idle days included (shared with the Driving forecast)", () => {
    const pace = recentPace([60, 30, 30, 60, 0], window);
    expect(pace).toEqual({ kmPerDay: 6, days: 30, drivingDays: 4 });
    expect(averageDailyDistance([60, 30, 30, 60, 0], 30).avgDailyKm).toBe(6);
  });

  it("starts the window where tracking began, so days before it are not counted as idle", () => {
    const pace = recentPace([40, 40, 40], window, at(2026, 12, 6, 10)); // 10 calendar days
    expect(pace?.days).toBe(10);
    expect(pace?.kmPerDay).toBe(12);
  });

  it("skips the projection with too little data", () => {
    expect(recentPace([50, 50], window)).toBeNull(); // only two driving days
    expect(recentPace([0, 0, 0, 0], window)).toBeNull(); // nothing driven
    expect(recentPace([], window)).toBeNull();
    expect(recentPace([40, 40, 40], window, at(2026, 12, 12, 10))).toBeNull(); // 4 days tracked
  });
});

describe("projectService", () => {
  const now = at(2026, 12, 16, 12);
  const pace = { kmPerDay: 40, days: 30, drivingDays: 20 };

  it("projects the distance driven by the due date", () => {
    const p = projectService({ daysLeft: 100, kmLeft: null, pace }, now);
    expect(p?.kmByDueDate).toBe(4000);
    expect(p?.first).toBeNull();
  });

  it("says the km limit comes first when it is reached before the date", () => {
    const p = projectService({ daysLeft: 100, kmLeft: 2000, pace }, now);
    expect(p?.first).toBe("km");
    expect(p?.daysToKmLimit).toBe(50);
    expect(p?.kmLimitDate).toEqual(at(2027, 2, 4, 0));
  });

  it("says the date comes first when the km limit is further away", () => {
    expect(projectService({ daysLeft: 100, kmLeft: 10_000, pace }, now)?.first).toBe("date");
  });

  it("calls two limits within a day of each other the same", () => {
    expect(projectService({ daysLeft: 100, kmLeft: 4010, pace }, now)?.first).toBe("same");
  });

  it("projects nothing without a pace, or for limits already reached", () => {
    expect(projectService({ daysLeft: 100, kmLeft: 2000, pace: null }, now)).toBeNull();
    expect(projectService({ daysLeft: -3, kmLeft: -50, pace }, now)).toBeNull();
    const kmOnly = projectService({ daysLeft: -3, kmLeft: 400, pace }, now);
    expect(kmOnly?.kmByDueDate).toBeNull();
    expect(kmOnly?.daysToKmLimit).toBe(10);
    expect(kmOnly?.first).toBeNull();
  });
});

describe("kmLeftNow", () => {
  it("subtracts what was driven since the report", () => {
    expect(kmLeftNow(report({ mileage_in_km: 20_000 }), 5000, 20_300)).toBe(4700);
  });

  it("keeps the report's figure when the odometer is unknown or older", () => {
    expect(kmLeftNow(report({ mileage_in_km: null }), 5000, 20_300)).toBe(5000);
    expect(kmLeftNow(report({ mileage_in_km: 20_000 }), 5000, 19_900)).toBe(5000);
    expect(kmLeftNow(report(), null, 20_300)).toBeNull();
  });
});

describe("roundProjected", () => {
  it("rounds to 10, or to 100 from 1000 up, never below one step", () => {
    expect(roundProjected(4)).toBe(10);
    expect(roundProjected(347)).toBe(350);
    expect(roundProjected(4321)).toBe(4300);
    expect(roundProjected(0)).toBe(0);
  });
});

describe("trackingStartInWindow", () => {
  const base = { readingBeforeWindow: false as boolean | null, windowReadings: 40, limit: 10_000, firstWindowReadingT: 1_000 };

  it("is the first reading of the window only when nothing was read before it", () => {
    expect(trackingStartInWindow(base)?.getTime()).toBe(1_000);
  });

  it("a polling gap is not a start: a reading before the window keeps the full window", () => {
    expect(trackingStartInWindow({ ...base, readingBeforeWindow: true })).toBeNull();
  });

  it("is null when it cannot be shown (failed request, answer cut at the limit, no reading)", () => {
    expect(trackingStartInWindow({ ...base, readingBeforeWindow: null })).toBeNull();
    expect(trackingStartInWindow({ ...base, windowReadings: 10_000 })).toBeNull();
    expect(trackingStartInWindow({ ...base, windowReadings: null })).toBeNull();
    expect(trackingStartInWindow({ ...base, firstWindowReadingT: null })).toBeNull();
  });
});

describe("chartTimeDomain", () => {
  it("widens the readings' span to take in an overdue date outside it", () => {
    expect(chartTimeDomain([500, 900, 700], 100)).toEqual([100, 900]);
    expect(chartTimeDomain([500, 900], 600)).toEqual([500, 900]);
    expect(chartTimeDomain([500, 900], null)).toEqual([500, 900]);
    expect(chartTimeDomain([], 100)).toEqual(["dataMin", "dataMax"]);
  });
});
