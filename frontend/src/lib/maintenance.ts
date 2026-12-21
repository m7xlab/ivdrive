/**
 * Pure helpers for the vehicle page's Maintenance tab: which status tiles have something to show,
 * when a service falls due, the recent driving pace and what it projects to.
 *
 * Every figure here is either computed from data or null. A null is never drawn as 0 or as "—";
 * the tile or the sentence that would carry it is left out.
 */

import { averageDailyDistance, windowCalendarDays, type OdometerReading } from "@/lib/mileageForecast";

const DAY_MS = 86_400_000;

/** One row of GET /vehicles/{id}/maintenance (the newest comes first). */
export interface MaintenanceReport {
  captured_at: string;
  mileage_in_km: number | null;
  inspection_due_in_days: number | null;
  inspection_due_in_km: number | null;
  oil_service_due_in_days: number | null;
  oil_service_due_in_km: number | null;
}

/** Days the pace must cover before a projection is made from it. */
export const MIN_PACE_DAYS = 7;
/** Days with a distance above 0 the pace must rest on. */
export const MIN_DRIVING_DAYS = 3;
/** The recent window the pace is averaged over. */
export const PACE_WINDOW_DAYS = 30;

function isNum(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Midnight of the local calendar day `d` falls on. */
function localDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Whole calendar days from `from` to `to` (local dates; negative when `to` is earlier). */
export function calendarDaysBetween(from: Date, to: Date): number {
  return Math.round((localDay(to).getTime() - localDay(from).getTime()) / DAY_MS);
}

export type MaintenanceTile = "odometer" | "inspectionDays" | "inspectionKm" | "oilDays" | "oilKm";

/**
 * The tiles worth drawing, in order. A tile whose figure is unknown is left out (owner's rule:
 * no "—" tiles); the odometer falls back to the newest odometer reading when the report has none.
 */
export function visibleMaintenanceTiles(report: MaintenanceReport | null, latestOdometerKm: number | null = null): MaintenanceTile[] {
  const out: MaintenanceTile[] = [];
  if (isNum(report?.mileage_in_km) || isNum(latestOdometerKm)) out.push("odometer");
  if (isNum(report?.inspection_due_in_days)) out.push("inspectionDays");
  if (isNum(report?.inspection_due_in_km)) out.push("inspectionKm");
  if (isNum(report?.oil_service_due_in_days)) out.push("oilDays");
  if (isNum(report?.oil_service_due_in_km)) out.push("oilKm");
  return out;
}

/**
 * The local day a service falls due: the report's day plus the days it gave. The "due in N days"
 * of a report from last week is a week less today, so the date is counted from the report.
 */
export function serviceDueDate(capturedAt: string, dueInDays: number | null | undefined): Date | null {
  if (!isNum(dueInDays)) return null;
  const at = new Date(capturedAt);
  if (!Number.isFinite(at.getTime())) return null;
  const day = localDay(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + Math.round(dueInDays));
}

/** One reading per local day (the day's latest), oldest first; readings without a time or a value are dropped. */
export function dailyOdometer(readings: OdometerReading[]): Array<{ t: number; km: number }> {
  const byDay = new Map<number, { t: number; km: number }>();
  for (const r of readings) {
    const t = new Date(r.captured_at).getTime();
    const km = r.mileage_in_km;
    if (!Number.isFinite(t) || !isNum(km)) continue;
    const key = localDay(new Date(t)).getTime();
    const seen = byDay.get(key);
    if (!seen || t > seen.t) byDay.set(key, { t, km });
  }
  return Array.from(byDay.values()).sort((a, b) => a.t - b.t);
}

export interface RecentPace {
  kmPerDay: number;
  /** Calendar days the average is over. */
  days: number;
  /** Days with a distance above 0 among them. */
  drivingDays: number;
}

/**
 * Average daily distance over a recent window, counted on calendar days (`windowCalendarDays`),
 * so idle days lower the pace. When tracking began inside the window the window starts there,
 * or the days before it would count as idle. Null when the window is shorter than
 * MIN_PACE_DAYS, the distance rests on fewer than MIN_DRIVING_DAYS driving days, or it is 0:
 * too little to project from.
 */
export function recentPace(
  dailyDistancesKm: Array<number | null>,
  window: { from: Date; to: Date },
  trackedSince: Date | null = null,
): RecentPace | null {
  const from = trackedSince && trackedSince.getTime() > window.from.getTime() ? trackedSince : window.from;
  if (from.getTime() > window.to.getTime()) return null;
  const days = windowCalendarDays(from, window.to);
  if (days < MIN_PACE_DAYS) return null;
  const avg = averageDailyDistance(dailyDistancesKm, days);
  if (!(avg.avgDailyKm > 0) || avg.daysWithDistance < MIN_DRIVING_DAYS) return null;
  return { kmPerDay: avg.avgDailyKm, days: avg.divisor, drivingDays: avg.daysWithDistance };
}

export type FirstLimit = "date" | "km" | "same";

export interface ServiceProjection {
  /** Distance driven from today to the due date at the pace; null without a future due date. */
  kmByDueDate: number | null;
  /** Days until the km limit is reached at the pace; null without a km limit still ahead. */
  daysToKmLimit: number | null;
  /** The day the km limit is reached at the pace. */
  kmLimitDate: Date | null;
  /** Which limit is reached first; null unless both are ahead. */
  first: FirstLimit | null;
}

/**
 * What the pace projects for one service. `daysLeft` and `kmLeft` are what remains now; a limit
 * already reached (0 or less) is not projected. Two limits within a day of each other are "same".
 * Null when there is no pace or nothing ahead to project.
 */
export function projectService(
  input: { daysLeft: number | null; kmLeft: number | null; pace: RecentPace | null },
  now: Date,
): ServiceProjection | null {
  const { daysLeft, kmLeft, pace } = input;
  if (!pace || !(pace.kmPerDay > 0)) return null;
  const dateAhead = isNum(daysLeft) && daysLeft > 0;
  const kmAhead = isNum(kmLeft) && kmLeft > 0;
  if (!dateAhead && !kmAhead) return null;

  const kmByDueDate = dateAhead ? pace.kmPerDay * (daysLeft as number) : null;
  const daysToKmLimit = kmAhead ? (kmLeft as number) / pace.kmPerDay : null;
  const kmLimitDate =
    daysToKmLimit != null ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + Math.floor(daysToKmLimit)) : null;
  let first: FirstLimit | null = null;
  if (dateAhead && daysToKmLimit != null) {
    const diff = daysToKmLimit - (daysLeft as number);
    first = Math.abs(diff) < 1 ? "same" : diff < 0 ? "km" : "date";
  }
  return { kmByDueDate, daysToKmLimit, kmLimitDate, first };
}

/**
 * Distance left to a km limit now: the report's figure less what was driven since the report
 * (newest odometer reading minus the report's odometer). The report's figure when either odometer
 * is unknown or the reading is older than the report; null without a km limit.
 */
export function kmLeftNow(report: MaintenanceReport, dueInKm: number | null, latestOdometerKm: number | null): number | null {
  if (!isNum(dueInKm)) return null;
  if (!isNum(report.mileage_in_km) || !isNum(latestOdometerKm)) return dueInKm;
  const driven = latestOdometerKm - report.mileage_in_km;
  return driven > 0 ? dueInKm - driven : dueInKm;
}

/**
 * A projected distance (in display units) rounded so it reads no more precise than a projection
 * is: to 10, or to 100 from 1000 up; never below one step.
 */
export function roundProjected(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return 0;
  const step = distance >= 1000 ? 100 : 10;
  return Math.max(step, Math.round(distance / step) * step);
}

/**
 * When tracking began, if that was inside the pace window; null when it began before it or that
 * cannot be shown. The window's own readings never prove it: a car unpolled for weeks has its
 * first reading of the window late and would inflate the pace (review of #289). Only an empty
 * answer for "the newest reading before the window" does, and then the first reading of the
 * window is the start, provided that answer was not cut at the row limit.
 */
export function trackingStartInWindow(input: {
  /** Whether a reading exists before the window; null when that request failed. */
  readingBeforeWindow: boolean | null;
  /** Rows the window request returned; null when it failed. */
  windowReadings: number | null;
  limit: number;
  firstWindowReadingT: number | null;
}): Date | null {
  const { readingBeforeWindow, windowReadings, limit, firstWindowReadingT } = input;
  if (readingBeforeWindow !== false) return null;
  if (windowReadings == null || windowReadings >= limit || firstWindowReadingT == null) return null;
  return new Date(firstWindowReadingT);
}

/**
 * X domain of the mileage chart: the readings' span, widened to take in a marker (the overdue
 * inspection date) that falls outside it, so the marker is drawn rather than clipped (review of #289).
 */
export function chartTimeDomain(times: number[], markerT: number | null): [number, number] | ["dataMin", "dataMax"] {
  const finite = times.filter((t) => Number.isFinite(t));
  if (!finite.length) return ["dataMin", "dataMax"];
  let min = Math.min(...finite);
  let max = Math.max(...finite);
  if (markerT != null && Number.isFinite(markerT)) {
    min = Math.min(min, markerT);
    max = Math.max(max, markerT);
  }
  return [min, max];
}
