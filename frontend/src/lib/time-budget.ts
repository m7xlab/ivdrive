import { fillSpanClasses } from "./gridFill";

/**
 * Movement time budget as served by /analytics/movement-stats and /analytics/time-budget.
 *
 * The backend walks the raw polls: every interval is driving / charging / ignition / offline.
 * Parked time and silences longer than the gap cap are not budgeted at all (owner's decision:
 * the collector never persists a parked car, so "parked" was only ever the remainder of the
 * window). The shares are over `total_seconds`, the sum of the four buckets; `window_seconds`
 * is the period for context.
 */
export interface TimeBudget {
  driving_seconds: number;
  charging_seconds: number;
  ignition_seconds: number;
  offline_seconds: number;
  /** Sum of the four buckets: what the shares are of. */
  total_seconds: number;
  /** Period length in seconds, for context only. */
  window_seconds: number;
}

export type BudgetCardKey = "driving" | "charging" | "ignition" | "offline";

export interface BudgetCard {
  key: BudgetCardKey;
  label: string;
  seconds: number;
  /** Share of the active time (sum of the buckets), 0-100. */
  pct: number;
}

/**
 * Cards for the Time Budget panel: Driving, Charging, Ignition, and Offline only when the car
 * reported being unreachable. No Parked and no "No data" card.
 */
export function buildTimeBudgetCards(tb: TimeBudget): { cards: BudgetCard[]; totalSeconds: number; windowSeconds: number } {
  const raw: Array<{ key: BudgetCardKey; label: string; seconds: number }> = [
    { key: "driving", label: "Driving", seconds: tb.driving_seconds ?? 0 },
    { key: "charging", label: "Charging", seconds: tb.charging_seconds ?? 0 },
    { key: "ignition", label: "Ignition", seconds: tb.ignition_seconds ?? 0 },
  ];
  if ((tb.offline_seconds ?? 0) > 0) raw.push({ key: "offline", label: "Offline", seconds: tb.offline_seconds });
  const summed = raw.reduce((acc, c) => acc + Math.max(c.seconds, 0), 0);
  const totalSeconds = Math.max(tb.total_seconds ?? summed, 0);
  const divisor = Math.max(totalSeconds, 1);
  const pct = (s: number) => Math.max(0, Math.min(100, (s / divisor) * 100));
  const cards = raw.map((c) => ({ ...c, pct: pct(c.seconds) }));
  return { cards, totalSeconds, windowSeconds: Math.max(tb.window_seconds ?? 0, 0) };
}

/** A bucket with more than this much time is drawn: a bar segment and a figure, the same set. */
export const BUDGET_MIN_VISIBLE_SECONDS = 60;

/** The buckets the panel draws. The stacked bar and the figures under it use this one list. */
export function visibleBudgetCards(cards: BudgetCard[]): BudgetCard[] {
  return cards.filter((c) => c.seconds > BUDGET_MIN_VISIBLE_SECONDS);
}

/**
 * `col-span-*` classes (for a `grid grid-cols-12` container) that fill the row for any number of
 * visible figures: 1 is the full width, 2 are halves, 3 are thirds, 4 are quarters from `md` (two
 * by two on a phone). A fixed four-column grid left a quarter of the row empty with three figures.
 */
export function budgetSpanClasses(count: number): string[] {
  return fillSpanClasses(count, { base: 3, md: 4, xl: 4 });
}
