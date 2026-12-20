import { describe, expect, it } from "vitest";

import { budgetSpanClasses, buildTimeBudgetCards, visibleBudgetCards, type TimeBudget } from "../time-budget";

/** The spans of one breakpoint ("" for the phone, "md:" or "xl:") from each card's class list. */
const spansAt = (classes: string[], prefix: "" | "md:" | "xl:") =>
  classes.map((c) => Number(c.split(" ").find((k) => k.startsWith(`${prefix}col-span-`) && (prefix || !k.includes(":")))!.split("-").pop()));

describe("budgetSpanClasses", () => {
  it("fills the row for 1, 2, 3 and 4 visible figures (no empty fourth column)", () => {
    // Desktop: one row of equal columns, whatever the count.
    expect(spansAt(budgetSpanClasses(1), "xl:")).toEqual([12]);
    expect(spansAt(budgetSpanClasses(2), "xl:")).toEqual([6, 6]);
    expect(spansAt(budgetSpanClasses(3), "xl:")).toEqual([4, 4, 4]);
    expect(spansAt(budgetSpanClasses(4), "xl:")).toEqual([3, 3, 3, 3]);
    expect(spansAt(budgetSpanClasses(4), "md:")).toEqual([3, 3, 3, 3]);
    // Phone: three across at most, so four go two by two; every row still sums to 12.
    expect(spansAt(budgetSpanClasses(3), "")).toEqual([4, 4, 4]);
    expect(spansAt(budgetSpanClasses(4), "")).toEqual([6, 6, 6, 6]);
    expect(budgetSpanClasses(0)).toEqual([]);
  });
});

describe("visibleBudgetCards", () => {
  it("draws the same set in the bar and the figures: buckets with time, Offline only when there was some", () => {
    const three = buildTimeBudgetCards({
      driving_seconds: 3600, charging_seconds: 1800, ignition_seconds: 600, offline_seconds: 0, total_seconds: 6000, window_seconds: 86400,
    });
    expect(visibleBudgetCards(three.cards).map((c) => c.key)).toEqual(["driving", "charging", "ignition"]);
    const four = buildTimeBudgetCards({
      driving_seconds: 3600, charging_seconds: 1800, ignition_seconds: 600, offline_seconds: 900, total_seconds: 6900, window_seconds: 86400,
    });
    expect(visibleBudgetCards(four.cards).map((c) => c.key)).toEqual(["driving", "charging", "ignition", "offline"]);
    const one = buildTimeBudgetCards({
      driving_seconds: 3600, charging_seconds: 0, ignition_seconds: 30, offline_seconds: 0, total_seconds: 3630, window_seconds: 86400,
    });
    expect(visibleBudgetCards(one.cards).map((c) => c.key)).toEqual(["driving"]);
  });
});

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
