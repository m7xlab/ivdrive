/**
 * What the Trips map draws for a long period.
 *
 * Almost every trip without recorded positions is a dashed start-to-end line, and most of them leave
 * from the same place (home), so hundreds of them draw a starburst that hides everything else. Past
 * MANY_TRIPS the map stops drawing a line per trip: it shows the places trips start and end at,
 * merged on a screen grid and sized by how many trips touch them, plus the recorded routes (real
 * roads). The selected trip still draws its own line.
 */

import type { LatLng, TripGeometry } from "./tripRoutes";

/**
 * Up to this many trips every trip draws its line. About two weeks of daily driving (two to three
 * trips a day): a fan of that size from one place stays readable and each line can still be told
 * apart and clicked. A month or longer is past it, which is where the lines start to cover each
 * other and the map turns into a starburst.
 */
export const MANY_TRIPS = 30;

export type TripMapMode = "lines" | "places";

export function tripMapMode(tripCount: number): TripMapMode {
  return tripCount > MANY_TRIPS ? "places" : "lines";
}

/** Grid cell, in screen pixels at the current zoom, inside which trip ends merge into one place. */
export const PLACE_CELL_PX = 32;

export interface TripPlace {
  /** Grid cell at the zoom it was built for; stable only for that zoom. */
  key: string;
  /** Mean of the trip ends merged here, so the marker sits on them, not on the cell's corner. */
  center: LatLng;
  /** Trips starting or ending here, each once (a round trip counts once). */
  tripIds: number[];
}

const MAX_LAT = 85.05112878;

/** Web Mercator pixel position at a zoom level (256 px tiles), as Leaflet places it. */
function toPixel(p: LatLng, zoom: number): [number, number] {
  const scale = 256 * 2 ** zoom;
  const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, p[0]));
  const s = Math.sin((lat * Math.PI) / 180);
  const x = ((p[1] + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
  return [x, y];
}

/** Where a trip starts and ends, whichever of them is known. */
export function geometryEnds(g: TripGeometry): LatLng[] {
  const ends = g.kind === "route" ? [g.path[0], g.path[g.path.length - 1]] : [g.start, g.end];
  return ends.filter((p): p is LatLng => p != null);
}

/**
 * The places trips start and end at, merged by a PLACE_CELL_PX grid at `zoom`: ends that would draw
 * within one cell of each other on screen become one place. Zooming in splits a place, zooming out
 * merges neighbours. Busiest first, so callers can draw the small ones on top.
 */
export function aggregatePlaces(geometries: Map<number, TripGeometry>, zoom: number, cellPx = PLACE_CELL_PX): TripPlace[] {
  const z = Number.isFinite(zoom) ? Math.max(0, Math.min(22, Math.floor(zoom))) : 0;
  const cells = new Map<string, { lat: number; lon: number; n: number; trips: Set<number> }>();
  for (const [tripId, g] of geometries) {
    for (const p of geometryEnds(g)) {
      const [x, y] = toPixel(p, z);
      const key = `${z}:${Math.floor(x / cellPx)}:${Math.floor(y / cellPx)}`;
      let cell = cells.get(key);
      if (!cell) {
        cell = { lat: 0, lon: 0, n: 0, trips: new Set() };
        cells.set(key, cell);
      }
      cell.lat += p[0];
      cell.lon += p[1];
      cell.n += 1;
      cell.trips.add(tripId);
    }
  }
  const places: TripPlace[] = [];
  for (const [key, c] of cells) {
    places.push({ key, center: [c.lat / c.n, c.lon / c.n], tripIds: [...c.trips] });
  }
  return places.sort((a, b) => b.tripIds.length - a.tripIds.length || a.key.localeCompare(b.key));
}

export const PLACE_MIN_RADIUS = 4;
export const PLACE_MAX_RADIUS = 16;

/** Marker radius: the busiest place is the largest, a place seen once the smallest; area grows with trips. */
export function placeRadius(count: number, maxCount: number): number {
  if (maxCount <= 1 || count <= 1) return PLACE_MIN_RADIUS;
  const share = Math.min(1, (count - 1) / (maxCount - 1));
  return PLACE_MIN_RADIUS + (PLACE_MAX_RADIUS - PLACE_MIN_RADIUS) * Math.sqrt(share);
}
