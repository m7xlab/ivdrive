import { describe, expect, it } from "vitest";

import { buildTimeBudgetCards, type TimeBudget } from "../time-budget";

const DAY = 24 * 3600;

const day: TimeBudget = {
  parked_seconds: 16 * 3600,
  driving_seconds: 3600,
  charging_seconds: 2 * 3600,
  ignition_seconds: 0,
  offline_seconds: 0,
  unknown_seconds: 5 * 3600,
  total_seconds: DAY,
  window_seconds: DAY,
  coverage_pct: 79.2,
};

describe("buildTimeBudgetCards", () => {
  it("has no Parked card and shares are over the window, not over the sum", () => {
    const { cards, windowSeconds, coveragePct } = buildTimeBudgetCards(day);
    expect(cards.map((c) => c.key)).toEqual(["driving", "charging", "ignition", "unknown"]);
    expect(windowSeconds).toBe(DAY);
    const driving = cards.find((c) => c.key === "driving")!;
    expect(driving.pct).toBeCloseTo(100 / 24, 5); // 1 h of 24 h, not 1 h of the 8 h recorded as "active"
    expect(cards.find((c) => c.key === "unknown")!.pct).toBeCloseTo(500 / 24, 5);
    expect(coveragePct).toBe(79.2);
  });

  it("shows Offline only when the car reported being unreachable", () => {
    expect(buildTimeBudgetCards(day).cards.some((c) => c.key === "offline")).toBe(false);
    const withOffline = buildTimeBudgetCards({ ...day, offline_seconds: 600 });
    expect(withOffline.cards.map((c) => c.key)).toEqual(["driving", "charging", "ignition", "offline", "unknown"]);
    expect(withOffline.cards.find((c) => c.key === "offline")!.seconds).toBe(600);
  });

  it("survives an empty window and an older payload without the new keys", () => {
    const empty = buildTimeBudgetCards({
      parked_seconds: 0, driving_seconds: 0, charging_seconds: 0, ignition_seconds: 0, offline_seconds: 0,
      unknown_seconds: 0, total_seconds: 0, window_seconds: 0, coverage_pct: 0,
    });
    expect(empty.cards.every((c) => c.pct === 0 && Number.isFinite(c.pct))).toBe(true);
    expect(empty.coveragePct).toBe(0);
    const legacy = buildTimeBudgetCards({ ...day, window_seconds: undefined as unknown as number, coverage_pct: undefined as unknown as number });
    expect(legacy.windowSeconds).toBe(DAY);
    expect(legacy.coveragePct).toBeCloseTo((19 / 24) * 100, 5);
  });
});
