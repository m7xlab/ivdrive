import { describe, expect, it } from "vitest";

import {
  formatKm,
  groupStaysByPlace,
  movementMapBounds,
  plural,
  STAY_RADIUS_MAX,
  STAY_RADIUS_MIN,
  stayMarkerRadius,
  topPlaceLabels,
} from "../movementPlaces";

// Synthetic coordinates and names only (public repo).
const place = (place_name: string | null, latitude: number, longitude: number) => ({ place_name, latitude, longitude });

describe("plural", () => {
  it("uses the singular for exactly one", () => {
    expect(plural(1, "stay")).toBe("1 stay");
    expect(plural(0, "stay")).toBe("0 stays");
    expect(plural(2, "stay")).toBe("2 stays");
    expect(plural(3, "city", "cities")).toBe("3 cities");
  });
});

describe("topPlaceLabels", () => {
  it("shows a named place by its name only, with no coordinates", () => {
    expect(topPlaceLabels([place("Home", 10, 20), place("Testville, Exampleland", 10.1, 20.1)])).toEqual([
      { name: "Home", detail: null },
      { name: "Testville, Exampleland", detail: null },
    ]);
  });

  it("shows coordinates only for an unnamed place", () => {
    const [a, b] = topPlaceLabels([place(null, 10.123456, 20.654321), place("Location", 11, 21)]);
    expect(a).toEqual({ name: "Unnamed place", detail: "10.12346, 20.65432" });
    expect(b.name).toBe("Unnamed place");
  });

  it("tells a second place with the same name apart by its street from the geocode cache", () => {
    const peek = (lat: number) => (lat === 10.02 ? "Sample Street 5, Testville, Exampleland" : null);
    const labels = topPlaceLabels([place("Testville, Exampleland", 10, 20), place("Testville, Exampleland", 10.02, 20)], peek);
    expect(labels[0]).toEqual({ name: "Testville, Exampleland", detail: null });
    expect(labels[1]).toEqual({ name: "Testville, Exampleland", detail: "Sample Street 5" });
  });

  it("without a street, gives the duplicate's distance from the first place of that name", () => {
    // 0.02° of latitude is about 2.2 km.
    const labels = topPlaceLabels([
      place("Testville, Exampleland", 10, 20),
      place("Home", 10.5, 20.5),
      place("testville, exampleland", 10.02, 20),
    ], () => "Testville, Exampleland");
    expect(labels[1]).toEqual({ name: "Home", detail: null });
    expect(labels[2].detail).toBe("2.2 km from the first");
  });

  it("formats short and long distances", () => {
    expect(formatKm(0.34)).toBe("340 m");
    expect(formatKm(0.001)).toBe("10 m");
    expect(formatKm(2.24)).toBe("2.2 km");
    expect(formatKm(18.4)).toBe("18 km");
  });
});

describe("stay markers", () => {
  const stay = (lat: number, lon: number, geofenceId: string | null = null, durationMs = 600_000, isCharging = false) => ({
    label: geofenceId ? "Home" : "Location", geofenceId, latitude: lat, longitude: lon, durationMs, isCharging,
  });

  it("keeps the radius within sane pixel limits and grows it with visits", () => {
    expect(stayMarkerRadius(1, 1)).toBe(STAY_RADIUS_MAX);
    expect(stayMarkerRadius(50, 50)).toBe(STAY_RADIUS_MAX);
    expect(stayMarkerRadius(1, 50)).toBeGreaterThanOrEqual(STAY_RADIUS_MIN);
    expect(stayMarkerRadius(1, 50)).toBeLessThan(stayMarkerRadius(10, 50));
    expect(stayMarkerRadius(0, 0)).toBe(STAY_RADIUS_MIN);
    expect(stayMarkerRadius(Number.NaN, 5)).toBe(STAY_RADIUS_MIN);
  });

  it("draws one marker per place, counting its visits, instead of one circle per stay", () => {
    const places = groupStaysByPlace([
      stay(10.0001, 20.0001, "gf-home"),
      stay(10.0003, 20.0002, "gf-home"),
      stay(10.5001, 20.5001),
      stay(10.5002, 20.5002, null, 1_200_000, true),
      stay(11, 21),
    ]);
    expect(places.map((p) => [p.key, p.visits])).toEqual([["gf:gf-home", 2], ["10.500,20.500", 2], ["11.000,21.000", 1]]);
    expect(places[1].totalMs).toBe(1_800_000);
    expect(places[1].isCharging).toBe(true);
    expect(places[0].latitude).toBeCloseTo(10.0002, 6);
  });

  it("frames the stays, not a far position of the trail; every position when there is no stay", () => {
    const stays = [{ latitude: 10, longitude: 20 }, { latitude: 10.05, longitude: 20.08 }];
    const trail = [{ latitude: 10, longitude: 20 }, { latitude: 12, longitude: 23 }];
    expect(movementMapBounds(stays, trail)).toEqual([[10, 20], [10.05, 20.08]]);
    expect(movementMapBounds([], trail)).toEqual([[10, 20], [12, 23]]);
    expect(movementMapBounds([], [])).toBeNull();
  });
});
