import { describe, expect, it } from "vitest";

import { buildTimeBudgetCards, type TimeBudget } from "../time-budget";

const DAY = 24 * 3600;

const day: TimeBudget = {
  driving_seconds: 3600,
  charging_seconds: 2 * 3600,
  ignition_seconds: 0,
  offline_seconds: 0,
  total_seconds: 3 * 3600,
  window_seconds: DAY,
};

describe("buildTimeBudgetCards", () => {
  it("has no Parked and no No-data card; shares are over the active time, not the window", () => {
    const { cards, totalSeconds, windowSeconds } = buildTimeBudgetCards(day);
    expect(cards.map((c) => c.key)).toEqual(["driving", "charging", "ignition"]);
    expect(totalSeconds).toBe(3 * 3600);
    expect(windowSeconds).toBe(DAY);
    expect(cards.find((c) => c.key === "driving")!.pct).toBeCloseTo(100 / 3, 5); // 1 h of 3 h active
    expect(cards.find((c) => c.key === "charging")!.pct).toBeCloseTo(200 / 3, 5);
  });

  it("shows Offline only when the car reported being unreachable", () => {
    expect(buildTimeBudgetCards(day).cards.some((c) => c.key === "offline")).toBe(false);
    const withOffline = buildTimeBudgetCards({ ...day, offline_seconds: 600, total_seconds: 3 * 3600 + 600 });
    expect(withOffline.cards.map((c) => c.key)).toEqual(["driving", "charging", "ignition", "offline"]);
    expect(withOffline.cards.find((c) => c.key === "offline")!.seconds).toBe(600);
  });

  it("survives an empty budget and a payload without total_seconds", () => {
    const empty = buildTimeBudgetCards({
      driving_seconds: 0, charging_seconds: 0, ignition_seconds: 0, offline_seconds: 0, total_seconds: 0, window_seconds: 0,
    });
    expect(empty.cards.every((c) => c.pct === 0 && Number.isFinite(c.pct))).toBe(true);
    expect(empty.totalSeconds).toBe(0);
    const legacy = buildTimeBudgetCards({ ...day, total_seconds: undefined as unknown as number });
    expect(legacy.totalSeconds).toBe(3 * 3600);
    expect(legacy.cards.find((c) => c.key === "driving")!.pct).toBeCloseTo(100 / 3, 5);
  });
});
