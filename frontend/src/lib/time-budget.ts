/**
 * Movement time budget as served by /analytics/movement-stats and /analytics/time-budget.
 *
 * The backend walks the raw polls: every interval is driving / charging / ignition / offline /
 * parked, or "no data" when the silence between two polls is longer than the cap. The shares
 * are over the whole window (`window_seconds`), never over the sum of what was recorded.
 */
export interface TimeBudget {
  parked_seconds: number;
  driving_seconds: number;
  charging_seconds: number;
  ignition_seconds: number;
  offline_seconds: number;
  unknown_seconds: number;
  /** Window length in seconds (same as window_seconds; kept for older clients). */
  total_seconds: number;
  window_seconds: number;
  /** Share of the window with data, 0-100. */
  coverage_pct: number;
}

export type BudgetCardKey = "driving" | "charging" | "ignition" | "offline" | "unknown";

export interface BudgetCard {
  key: BudgetCardKey;
  label: string;
  seconds: number;
  /** Share of the window, 0-100. */
  pct: number;
}

/**
 * Cards for the Time Budget panel. "Parked" is not shown (owner's decision): it is the
 * remainder of the window and said nothing once the gaps were counted. "Offline" appears only
 * when the car reported being unreachable; "No data" is always shown so a thin window is visible.
 */
export function buildTimeBudgetCards(tb: TimeBudget): { cards: BudgetCard[]; windowSeconds: number; coveragePct: number } {
  const windowSeconds = Math.max(tb.window_seconds ?? tb.total_seconds ?? 0, 0);
  const divisor = Math.max(windowSeconds, 1);
  const pct = (s: number) => Math.max(0, Math.min(100, (s / divisor) * 100));
  const raw: Array<{ key: BudgetCardKey; label: string; seconds: number }> = [
    { key: "driving", label: "Driving", seconds: tb.driving_seconds ?? 0 },
    { key: "charging", label: "Charging", seconds: tb.charging_seconds ?? 0 },
    { key: "ignition", label: "Ignition", seconds: tb.ignition_seconds ?? 0 },
  ];
  if ((tb.offline_seconds ?? 0) > 0) raw.push({ key: "offline", label: "Offline", seconds: tb.offline_seconds });
  raw.push({ key: "unknown", label: "No data", seconds: tb.unknown_seconds ?? 0 });
  const cards = raw.map((c) => ({ ...c, pct: pct(c.seconds) }));
  const coveragePct = typeof tb.coverage_pct === "number"
    ? Math.max(0, Math.min(100, tb.coverage_pct))
    : pct(windowSeconds - (tb.unknown_seconds ?? 0));
  return { cards, windowSeconds, coveragePct };
}
