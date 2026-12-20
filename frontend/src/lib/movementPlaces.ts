/**
 * Presentation helpers for the Movement page: counts in words, Top Places labels, stay markers
 * and the map frame. Pure; the page passes the geocode cache in.
 */
import { pointsBounds, type LatLngBounds } from "./mapBounds";

/** "1 stay", "2 stays", "0 stays". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** "350 m", "2.4 km", "18 km". */
export function formatKm(km: number): string {
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

export interface PlaceInput {
  place_name: string | null | undefined;
  latitude: number;
  longitude: number;
}

export interface PlaceLabel {
  /** What the row shows in bold. */
  name: string;
  /** One quiet line under the name, or null when the name says enough. */
  detail: string | null;
}

const UNNAMED = new Set(["", "location", "unknown location", "unknown place"]);

function isUnnamed(name: string | null | undefined): boolean {
  return name == null || UNNAMED.has(name.trim().toLowerCase());
}

function firstPart(s: string): string {
  return s.split(",")[0].trim().toLowerCase();
}

/**
 * Labels for the Top Places list. A named place shows only its name. An unnamed place shows its
 * coordinates, because they are all there is. When two places share a name (the geocoder answered
 * "City, Country" for both), the later one is told apart by the street from the local geocode cache
 * when it has a different one, else by its distance from the first place with that name.
 */
export function topPlaceLabels(
  places: PlaceInput[],
  peekStreet: (lat: number, lon: number) => string | null = () => null,
): PlaceLabel[] {
  const firstByName = new Map<string, PlaceInput>();
  return places.map((p) => {
    if (isUnnamed(p.place_name)) {
      return { name: "Unnamed place", detail: `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}` };
    }
    const name = (p.place_name as string).trim();
    const key = name.toLowerCase();
    const first = firstByName.get(key);
    if (!first) {
      firstByName.set(key, p);
      return { name, detail: null };
    }
    const cached = peekStreet(p.latitude, p.longitude);
    if (cached && firstPart(cached) !== firstPart(name)) {
      return { name, detail: cached.split(",")[0].trim() };
    }
    return { name, detail: `${formatKm(haversineKm(first.latitude, first.longitude, p.latitude, p.longitude))} from the first` };
  });
}

/** Stay marker radius in pixels: grows with the square root of the visits, between 6 and 16 px. */
export const STAY_RADIUS_MIN = 6;
export const STAY_RADIUS_MAX = 16;
export function stayMarkerRadius(visits: number, maxVisits: number): number {
  if (!(visits > 0) || !(maxVisits > 0)) return STAY_RADIUS_MIN;
  const share = Math.min(1, Math.sqrt(visits / maxVisits));
  return Math.round(STAY_RADIUS_MIN + share * (STAY_RADIUS_MAX - STAY_RADIUS_MIN));
}

export interface StayLike {
  label: string;
  geofenceId: string | null;
  latitude: number;
  longitude: number;
  durationMs: number;
  isCharging: boolean;
}

export interface StayPlace<T extends StayLike = StayLike> {
  key: string;
  label: string;
  latitude: number;
  longitude: number;
  visits: number;
  totalMs: number;
  isCharging: boolean;
  /** The first stay at this place, for its name. */
  first: T;
}

/**
 * One marker per place instead of one per stay: stays at the same geofence, or within the same
 * ~100 m grid cell, become one marker that counts its visits. Fifty overlapping translucent
 * circles at home drew one solid blob.
 */
export function groupStaysByPlace<T extends StayLike>(stays: T[]): StayPlace<T>[] {
  const out = new Map<string, StayPlace<T> & { latSum: number; lonSum: number }>();
  for (const s of stays) {
    const key = s.geofenceId ? `gf:${s.geofenceId}` : `${s.latitude.toFixed(3)},${s.longitude.toFixed(3)}`;
    const cur = out.get(key);
    if (cur) {
      cur.visits += 1;
      cur.totalMs += s.durationMs;
      cur.latSum += s.latitude;
      cur.lonSum += s.longitude;
      cur.isCharging ||= s.isCharging;
    } else {
      out.set(key, {
        key, label: s.label, latitude: s.latitude, longitude: s.longitude, visits: 1, totalMs: s.durationMs,
        isCharging: s.isCharging, first: s, latSum: s.latitude, lonSum: s.longitude,
      });
    }
  }
  return [...out.values()].map(({ latSum, lonSum, ...p }) => ({
    ...p, latitude: latSum / p.visits, longitude: lonSum / p.visits,
  }));
}

/**
 * The map frame: the places where the car stayed, which is what this page is about; with no stay
 * in the period, every position. Null with nothing to show.
 */
export function movementMapBounds(
  stays: Array<{ latitude: number; longitude: number }>,
  positions: Array<{ latitude: number; longitude: number }>,
): LatLngBounds | null {
  return pointsBounds(stays.length > 0 ? stays : positions);
}
