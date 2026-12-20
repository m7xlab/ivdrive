/**
 * Mileage chart series: odometer readings plus a forecast, on a real time axis.
 *
 * The chart used to plot readings and forecast on a category axis, one slot per point: a week of
 * polling filled the width with repeated "12 Dec" ticks and the 90-day forecast squeezed into the
 * last slot as a near-vertical cliff. Points now carry their time in ms (`t`) for a numeric axis,
 * and the forecast runs as far ahead as the viewed period reaches back (7 to 90 days), so history
 * and forecast share the width honestly.
 */

export interface OdometerReading {
  captured_at: string;
  mileage_in_km: number | null;
}

export interface MileagePoint {
  /** Epoch ms; the chart's numeric X value. */
  t: number;
  /** Measured odometer in km; null on forecast points. */
  mileage: number | null;
  /** Forecast odometer in km; null on measured points except the one the forecast starts from. */
  forecast: number | null;
}

export type ForecastModel = "usage" | "trend";

export interface MileageSeries {
  points: MileagePoint[];
  model: ForecastModel | null;
  horizonDays: number;
  /** Average km per day used by the usage model; null for the trend model or no forecast. */
  avgDailyKm: number | null;
  /** Calendar days the average is over (the viewed window, or the stats days when no window is given). */
  statsDays: number;
  /** Odometer readings the series was built from. */
  readings: number;
}

const DAY_MS = 86_400_000;
export const MIN_FORECAST_DAYS = 7;
export const MAX_FORECAST_DAYS = 90;

/**
 * Calendar days the window covers, first and last day included, counted on local dates (review of
 * #278): right whether `to` is the end of the last day (the statistics shell) or its start.
 */
export function windowCalendarDays(from: Date, to: Date): number {
  const a = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const b = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.max(1, Math.round((b.getTime() - a.getTime()) / DAY_MS) + 1);
}

/** Forecast as far ahead as the viewed window reaches back, clamped to 7..90 days. */
export function forecastHorizonDays(fromISO: string, toISO: string): number {
  const span = (new Date(toISO).getTime() - new Date(fromISO).getTime()) / DAY_MS;
  if (!Number.isFinite(span)) return MAX_FORECAST_DAYS;
  return Math.min(MAX_FORECAST_DAYS, Math.max(MIN_FORECAST_DAYS, Math.round(span)));
}

/** Least squares y = slope * x + intercept; null with fewer than two distinct x values. */
export function linearRegression(points: { x: number; y: number }[]): { slope: number; intercept: number } | null {
  if (points.length < 2) return null;
  const n = points.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (const p of points) {
    sumX += p.x;
    sumY += p.y;
    sumXY += p.x * p.y;
    sumXX += p.x * p.x;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  return { slope, intercept: (sumY - slope * sumX) / n };
}

/** Forecast sample times: about a dozen steps, always ending exactly on the horizon. */
function forecastOffsets(horizonDays: number): number[] {
  const step = Math.max(1, Math.round(horizonDays / 12));
  const out: number[] = [];
  for (let d = step; d < horizonDays; d += step) out.push(d);
  out.push(horizonDays);
  return out;
}

/** Average daily distance over a window, and what it rests on. */
export interface DailyDistanceAverage {
  /** km per day; 0 when there is nothing to average. */
  avgDailyKm: number;
  /** Days with a distance above 0. */
  daysWithDistance: number;
  /** Days the sum was divided by. */
  divisor: number;
}

/**
 * Average daily distance over the calendar days of a window. /statistics returns only days with a
 * trip or a charge, so idle days are missing; the sum is divided by the calendar days, not the
 * active ones (review of #277). Days the API reported with an unknown distance are not idle days and
 * are left out of both the sum and the divisor (review of #278).
 */
export function averageDailyDistance(dailyDistancesKm: Array<number | null>, windowDays?: number): DailyDistanceAverage {
  const days = dailyDistancesKm.filter((d): d is number => typeof d === "number" && Number.isFinite(d));
  const unknownDays = dailyDistancesKm.filter((d) => d == null).length;
  const calendarDays = windowDays && Number.isFinite(windowDays) ? Math.max(Math.round(windowDays) - unknownDays, 0) : 0;
  const divisor = Math.max(days.length, calendarDays);
  const avgDailyKm = divisor > 0 ? days.reduce((s, d) => s + d, 0) / divisor : 0;
  return { avgDailyKm, daysWithDistance: days.filter((d) => d > 0).length, divisor };
}

/**
 * Builds the chart series. Readings without a finite time or mileage are dropped (never drawn
 * as 0). The usage model (average daily distance from the daily statistics) needs an average
 * above 0 and at least three days with distance; otherwise a linear trend over the readings is
 * used; with neither there is no forecast.
 */
export function buildMileageSeries(
  readings: OdometerReading[],
  dailyDistancesKm: Array<number | null>,
  horizonDays: number,
  /** Calendar days of the viewed window. /statistics returns only days with a trip or a charge, so
   *  idle days are missing; the average is over the calendar days, not the active ones (review of #277). */
  windowDays?: number,
): MileageSeries {
  const measured = readings
    .map((r) => ({ t: new Date(r.captured_at).getTime(), km: r.mileage_in_km }))
    .filter((r): r is { t: number; km: number } => Number.isFinite(r.t) && typeof r.km === "number" && Number.isFinite(r.km))
    .sort((a, b) => a.t - b.t);

  const points: MileagePoint[] = measured.map((r) => ({ t: r.t, mileage: r.km, forecast: null }));
  const empty: MileageSeries = { points, model: null, horizonDays, avgDailyKm: null, statsDays: 0, readings: measured.length };
  if (measured.length === 0) return empty;

  const { avgDailyKm, daysWithDistance, divisor } = averageDailyDistance(dailyDistancesKm, windowDays);
  const last = measured[measured.length - 1];

  let model: ForecastModel | null = null;
  let predict: ((t: number) => number) | null = null;
  if (avgDailyKm > 0 && daysWithDistance >= 3) {
    model = "usage";
    predict = (t) => last.km + (avgDailyKm * (t - last.t)) / DAY_MS;
  } else {
    const reg = linearRegression(measured.map((r) => ({ x: r.t, y: r.km })));
    if (reg) {
      model = "trend";
      predict = (t) => reg.slope * t + reg.intercept;
    }
  }
  if (!model || !predict) return empty;

  // The forecast line starts on the last reading so the two lines join.
  const series = points.slice();
  series[series.length - 1] = { ...series[series.length - 1], forecast: Math.round(predict(last.t)) };
  for (const d of forecastOffsets(horizonDays)) {
    const t = last.t + d * DAY_MS;
    series.push({ t, mileage: null, forecast: Math.round(predict(t)) });
  }
  return {
    points: series,
    model,
    horizonDays,
    avgDailyKm: model === "usage" ? avgDailyKm : null,
    statsDays: divisor,
    readings: measured.length,
  };
}
