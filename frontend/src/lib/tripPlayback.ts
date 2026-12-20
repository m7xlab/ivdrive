/**
 * Playback of the selected trip on the Trips map: a dot travels the line from start to end and
 * the line grows behind it. Pure helpers; the component drives them from requestAnimationFrame.
 */

import type { LatLng } from "./tripRoutes";

/** Length of one playback, whatever the trip's length. */
export const PLAYBACK_MS = 2000;

/**
 * Planar distance between two points, in degrees of latitude. Longitude is scaled by the cosine
 * of the mean latitude, which is exact enough to space a dot evenly along one trip.
 */
function segmentLength(a: LatLng, b: LatLng): number {
  const k = Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180);
  return Math.hypot(b[0] - a[0], (b[1] - a[1]) * k);
}

/** Distance from the first point to each point; [0] is 0, the last is the total length. */
export function cumulativeLengths(path: LatLng[]): number[] {
  const out: number[] = [];
  let total = 0;
  for (let i = 0; i < path.length; i++) {
    if (i > 0) total += segmentLength(path[i - 1], path[i]);
    out.push(total);
  }
  return out;
}

const clamp01 = (t: number) => (Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0);

/** Ease in and out (cubic): slow start, slow arrival. */
export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/**
 * The part of the path from its start to the fraction t (0..1) of its length, ending at the
 * interpolated point. The last point is where the dot is. A path of zero length (or one point)
 * stays at its first point; an empty path gives an empty result.
 */
export function pathUpTo(path: LatLng[], t: number, lengths: number[] = cumulativeLengths(path)): LatLng[] {
  if (path.length === 0) return [];
  const total = lengths[lengths.length - 1];
  const f = clamp01(t);
  if (path.length === 1 || !(total > 0)) return [path[0]];
  if (f >= 1) return path.slice();
  const target = f * total;
  // First vertex at or beyond the target distance.
  let i = 1;
  while (i < path.length - 1 && lengths[i] < target) i++;
  const segLen = lengths[i] - lengths[i - 1];
  const u = segLen > 0 ? (target - lengths[i - 1]) / segLen : 0;
  const a = path[i - 1];
  const b = path[i];
  const head: LatLng = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  return [...path.slice(0, i), head];
}

/** The point at fraction t (0..1) of the path's length; null for an empty path. */
export function pointAlong(path: LatLng[], t: number, lengths?: number[]): LatLng | null {
  const part = pathUpTo(path, t, lengths);
  return part.length > 0 ? part[part.length - 1] : null;
}

/** Eased progress (0..1) after `elapsedMs` of a playback lasting `durationMs`. */
export function playbackProgress(elapsedMs: number, durationMs: number = PLAYBACK_MS): number {
  if (!(durationMs > 0)) return 1;
  return easeInOutCubic(elapsedMs / durationMs);
}
