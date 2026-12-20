/**
 * The Advanced statistics period: one range per vehicle, shared by every statistics tab.
 *
 * It lives in the URL as `?from=YYYY-MM-DD&to=YYYY-MM-DD` (local calendar dates, both ends
 * inclusive) and is remembered in sessionStorage per vehicle. On load the URL wins, then the
 * stored value, then the default of the last 7 days.
 *
 * Presets ("Last 30 Days", "This Month", ...) are stored as the concrete dates they produced
 * when picked. The picker hands back dates only, and a link has to show the same days to
 * whoever opens it.
 *
 * Everything here is pure: callers pass `now` and the raw strings.
 */
import { differenceInCalendarDays, endOfDay, startOfDay, subDays } from "date-fns";

export interface StatsPeriod {
  from: Date;
  to: Date;
}

/** Years outside this window are typos or hand-edited links, not a real driving history. */
export const MIN_PERIOD_YEAR = 2000;
export const MAX_PERIOD_YEAR = 2100;

/**
 * Longest period, in calendar days (both ends counted): ten years. The /statistics endpoint
 * caps its buckets anyway (`MAX_STATISTICS_LIMIT` in lib/periodLimit.ts), and a hand-edited
 * link should not make every dashboard ask for decades of rows. A longer range keeps its `to`
 * and is shortened at the start.
 */
export const MAX_PERIOD_DAYS = 3653;

/** Default period: the last 7 days, as the page always opened with. */
export const DEFAULT_PERIOD_DAYS = 7;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` -> local midnight of that day, or null when it is not a real date. */
export function parseLocalDate(value: string | null | undefined): Date | null {
  if (typeof value !== "string") return null;
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < MIN_PERIOD_YEAR || y > MAX_PERIOD_YEAR) return null;
  const date = new Date(y, mo - 1, d);
  // new Date rolls 2026-02-30 over to March 2; a real date round-trips its parts.
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return startOfDay(date);
}

/** Local calendar date of `date` as `YYYY-MM-DD` (never the UTC date of toISOString). */
export function formatLocalDate(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Validate a from/to pair of local dates. Returns the period from the start of `from` to the
 * end of `to`, or null when either is missing or not a real date, or `from` is after `to`.
 * A period longer than MAX_PERIOD_DAYS is shortened at the start.
 */
export function parsePeriod(
  from: string | null | undefined,
  to: string | null | undefined,
): StatsPeriod | null {
  const f = parseLocalDate(from);
  const t = parseLocalDate(to);
  if (!f || !t || f.getTime() > t.getTime()) return null;
  const start = differenceInCalendarDays(t, f) + 1 > MAX_PERIOD_DAYS
    ? startOfDay(subDays(t, MAX_PERIOD_DAYS - 1))
    : f;
  return { from: start, to: endOfDay(t) };
}

/** The period as its two local dates. */
export function serializePeriod(period: StatsPeriod): { from: string; to: string } {
  return { from: formatLocalDate(period.from), to: formatLocalDate(period.to) };
}

/** The last 7 days up to the end of today, as the statistics page has always opened. */
export function defaultPeriod(now: Date): StatsPeriod {
  return { from: startOfDay(subDays(now, DEFAULT_PERIOD_DAYS)), to: endOfDay(now) };
}

/** True when both periods cover the same local dates. */
export function samePeriod(a: StatsPeriod | null, b: StatsPeriod | null): boolean {
  if (!a || !b) return a === b;
  const sa = serializePeriod(a);
  const sb = serializePeriod(b);
  return sa.from === sb.from && sa.to === sb.to;
}

/** sessionStorage key: one remembered period per vehicle. */
export function periodStorageKey(vehicleId: string): string {
  return `ivdrive:statistics-period:${vehicleId}`;
}

export function serializeStoredPeriod(period: StatsPeriod): string {
  return JSON.stringify(serializePeriod(period));
}

/** Parse what serializeStoredPeriod wrote; anything else (old format, junk) is null. */
export function parseStoredPeriod(raw: string | null | undefined): StatsPeriod | null {
  if (typeof raw !== "string" || raw === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const { from, to } = value as { from?: unknown; to?: unknown };
  return parsePeriod(typeof from === "string" ? from : null, typeof to === "string" ? to : null);
}

export type PeriodSource = "url" | "stored" | "default";

/** URL first, then the stored value, then the last 7 days. An invalid value is skipped. */
export function resolvePeriod(input: {
  urlFrom: string | null | undefined;
  urlTo: string | null | undefined;
  stored: string | null | undefined;
  now: Date;
}): { period: StatsPeriod; source: PeriodSource } {
  const fromUrl = parsePeriod(input.urlFrom, input.urlTo);
  if (fromUrl) return { period: fromUrl, source: "url" };
  const fromStore = parseStoredPeriod(input.stored);
  if (fromStore) return { period: fromStore, source: "stored" };
  return { period: defaultPeriod(input.now), source: "default" };
}

/**
 * `search` with `from`/`to` set to the period, other parameters kept. Returns the query
 * string without the leading `?`.
 */
export function withPeriodQuery(search: string, period: StatsPeriod): string {
  const params = new URLSearchParams(search);
  const { from, to } = serializePeriod(period);
  params.set("from", from);
  params.set("to", to);
  return params.toString();
}

/** `search` without `from`/`to`, other parameters kept; no leading `?`. */
export function withoutPeriodQuery(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("from");
  params.delete("to");
  return params.toString();
}

/**
 * `?from=..&to=..` copied from a request's search params, for server redirects between
 * statistics URLs (alias tab names, the bare /statistics route). Only the two period keys
 * travel; the shell validates them. Empty when neither is a single string.
 */
export function periodQuerySuffix(
  searchParams: Record<string, string | string[] | undefined> | undefined,
): string {
  const params = new URLSearchParams();
  for (const key of ["from", "to"] as const) {
    const value = searchParams?.[key];
    if (typeof value === "string") params.set(key, value);
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}
