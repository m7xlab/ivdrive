/**
 * Map framing for the Movement page. The map fits every point of the period (centring on their
 * mean put a week with one out-of-town trip in an empty field), and react-leaflet reads `bounds`
 * only at mount, so the key changes whenever the points' extent changes and the map remounts.
 */
export type LatLngBounds = [[number, number], [number, number]];

export function pointsBounds(points: Array<{ latitude: number; longitude: number }>): LatLngBounds | null {
  if (points.length === 0) return null;
  // A loop, not Math.min(...array): spreading a long position trail overflows the call stack.
  let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
  for (const p of points) {
    if (p.latitude < minLat) minLat = p.latitude;
    if (p.longitude < minLon) minLon = p.longitude;
    if (p.latitude > maxLat) maxLat = p.latitude;
    if (p.longitude > maxLon) maxLon = p.longitude;
  }
  return [[minLat, minLon], [maxLat, maxLon]];
}

export function boundsKey(b: LatLngBounds): string {
  return b.flat().map((v) => v.toFixed(4)).join(":");
}
