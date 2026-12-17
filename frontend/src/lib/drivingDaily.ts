/**
 * Driving Stats bar chart rows: distance and energy per period, oldest first.
 *
 * /statistics returns only periods with a trip or a charge, newest first. For the daily view the
 * chart fills every calendar day of the window so a quiet day is visible as a gap; a filled day
 * has null values (no record), never 0. Energy is null when the API says unknown (trips without
 * any kWh figure).
 */

export interface DrivingStatRow {
  period: string;
  drives_count?: number | null;
  total_distance_km: number | null;
  total_kwh_consumed: number | null;
}

export interface DrivingBar {
  /** Local calendar key (yyyy-mm-dd) for days, else the API period string. */
  key: string;
  /** Start of the period, epoch ms. */
  t: number;
  distanceKm: number | null;
  energyKwh: number | null;
  drives: number | null;
}

export type DrivingMetric = "distance" | "energy";

function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** The calendar day a period string names. The API sends the local midnight of the vehicle's day. */
export function periodDayKey(period: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(period);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function dayKeyOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function dayStart(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

const MAX_FILLED_DAYS = 400;

/**
 * Rows for the chart. With `fillDays` (the daily view) every day from `from` to `to` (local
 * calendar, inclusive) gets a slot; days missing from the API stay null.
 */
export function drivingChartRows(
  rows: DrivingStatRow[],
  fillDays?: { from: Date; to: Date },
): DrivingBar[] {
  const bars: DrivingBar[] = [];
  for (const r of rows) {
    const key = periodDayKey(r.period);
    if (!key) continue;
    bars.push({
      key,
      t: dayStart(key),
      distanceKm: finiteOrNull(r.total_distance_km),
      energyKwh: finiteOrNull(r.total_kwh_consumed),
      drives: finiteOrNull(r.drives_count),
    });
  }
  bars.sort((a, b) => a.t - b.t);
  if (!fillDays) return bars;

  const byKey = new Map(bars.map((b) => [b.key, b]));
  const out: DrivingBar[] = [];
  const cursor = new Date(fillDays.from.getFullYear(), fillDays.from.getMonth(), fillDays.from.getDate());
  const endKey = dayKeyOf(fillDays.to);
  for (let i = 0; i < MAX_FILLED_DAYS; i++) {
    const key = dayKeyOf(cursor);
    out.push(byKey.get(key) ?? { key, t: cursor.getTime(), distanceKm: null, energyKwh: null, drives: null });
    if (key >= endKey) break;
    cursor.setDate(cursor.getDate() + 1);
  }
  // A period the window did not cover (clock skew, a late row) is kept rather than dropped.
  for (const b of bars) if (!out.some((o) => o.key === b.key)) out.push(b);
  return out.sort((a, b) => a.t - b.t);
}

/** True when at least one bar has a value for the metric (a chart of only gaps says nothing). */
export function hasMetricData(bars: DrivingBar[], metric: DrivingMetric): boolean {
  return bars.some((b) => (metric === "distance" ? b.distanceKm : b.energyKwh) != null);
}
