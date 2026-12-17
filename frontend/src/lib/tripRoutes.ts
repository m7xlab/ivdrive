/**
 * Trip geometry for the Trips map.
 *
 * A straight line from start to end is not a route. When the vehicle reported positions during
 * the trip, the route is drawn through them; when it did not, the map shows the two endpoints
 * and no line. Positions come from one request for the visible period, matched to trips here.
 */

export type LatLng = [number, number];

export interface PositionPoint {
  captured_at: string;
  latitude: number | null;
  longitude: number | null;
}

export interface TripLike {
  trip_id: number;
  start_time: string;
  end_time: string | null;
  start_latitude: number | null;
  start_longitude: number | null;
  destination_latitude: number | null;
  destination_longitude: number | null;
}

export type TripGeometry =
  /** Start, the positions reported during the trip, end. */
  | { kind: "route"; path: LatLng[] }
  /** No positions during the trip: endpoints only (either may be missing). */
  | { kind: "endpoints"; start: LatLng | null; end: LatLng | null };

function isCoord(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function point(lat: unknown, lon: unknown): LatLng | null {
  if (!isCoord(lat) || !isCoord(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // 0,0 is what a missing fix looks like, not a place anyone drove to.
  if (lat === 0 && lon === 0) return null;
  return [lat, lon];
}

const same = (a: LatLng | null, b: LatLng | null) => !!a && !!b && a[0] === b[0] && a[1] === b[1];

interface TimedPoint {
  t: number;
  p: LatLng;
}

/** Valid positions sorted by time. */
export function sortPositions(positions: PositionPoint[]): TimedPoint[] {
  const out: TimedPoint[] = [];
  for (const pos of positions) {
    const t = Date.parse(pos.captured_at);
    const p = point(pos.latitude, pos.longitude);
    if (Number.isFinite(t) && p) out.push({ t, p });
  }
  return out.sort((a, b) => a.t - b.t);
}

function firstAtOrAfter(points: TimedPoint[], t: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Geometry for one trip. Positions strictly inside the trip's time window that differ from both
 * endpoints make it a route; consecutive duplicates are dropped. A trip without an end time
 * (still open) uses only its start.
 */
export function tripGeometry(trip: TripLike, sorted: TimedPoint[]): TripGeometry {
  const start = point(trip.start_latitude, trip.start_longitude);
  const end = point(trip.destination_latitude, trip.destination_longitude);
  const t0 = Date.parse(trip.start_time);
  const t1 = trip.end_time ? Date.parse(trip.end_time) : NaN;

  const inner: LatLng[] = [];
  if (Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0) {
    for (let i = firstAtOrAfter(sorted, t0); i < sorted.length && sorted[i].t <= t1; i++) {
      const p = sorted[i].p;
      if (same(p, start) || same(p, end)) continue;
      if (inner.length > 0 && same(inner[inner.length - 1], p)) continue;
      inner.push(p);
    }
  }
  if (inner.length === 0) return { kind: "endpoints", start, end };

  const path: LatLng[] = [];
  if (start) path.push(start);
  path.push(...inner);
  if (end) path.push(end);
  return path.length >= 2 ? { kind: "route", path } : { kind: "endpoints", start, end };
}

export function tripGeometries(trips: TripLike[], positions: PositionPoint[]): Map<number, TripGeometry> {
  const sorted = sortPositions(positions);
  const out = new Map<number, TripGeometry>();
  for (const trip of trips) out.set(trip.trip_id, tripGeometry(trip, sorted));
  return out;
}

/** Every point a geometry draws, for fitting the map. */
export function geometryPoints(g: TripGeometry | undefined): LatLng[] {
  if (!g) return [];
  if (g.kind === "route") return g.path;
  return [g.start, g.end].filter((p): p is LatLng => p != null);
}

/** The window to ask positions for: earliest start to latest end of the given trips. */
export function positionsWindow(trips: TripLike[]): { from: string; to: string } | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const t of trips) {
    const a = Date.parse(t.start_time);
    const b = t.end_time ? Date.parse(t.end_time) : NaN;
    if (Number.isFinite(a)) lo = Math.min(lo, a);
    if (Number.isFinite(b)) hi = Math.max(hi, b);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return null;
  return { from: new Date(lo).toISOString(), to: new Date(hi).toISOString() };
}
