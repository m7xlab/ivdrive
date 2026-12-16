/**
 * Map framing for the Movement page. The map fits every point of the period (centring on their
 * mean put a week with one out-of-town trip in an empty field), and react-leaflet reads `bounds`
 * only at mount, so the key changes whenever the points' extent changes and the map remounts.
 */
export type LatLngBounds = [[number, number], [number, number]];

export function pointsBounds(points: Array<{ latitude: number; longitude: number }>): LatLngBounds | null {
  if (points.length === 0) return null;
  const lats = points.map((p) => p.latitude);
  const lons = points.map((p) => p.longitude);
  return [[Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)]];
}

export function boundsKey(b: LatLngBounds): string {
  return b.flat().map((v) => v.toFixed(4)).join(":");
}
