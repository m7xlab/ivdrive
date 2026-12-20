import { describe, expect, it } from "vitest";
import {
  MANY_TRIPS,
  PLACE_MAX_RADIUS,
  PLACE_MIN_RADIUS,
  aggregatePlaces,
  geometryEnds,
  placeRadius,
  tripMapMode,
} from "../tripPlaces";
import type { LatLng, TripGeometry } from "../tripRoutes";

// Synthetic coordinates near the equator, not anyone's places.
const A: LatLng = [1, 10];
const A_NEAR: LatLng = [1.0001, 10.0001]; // ~15 m from A: one place at any city zoom
const B: LatLng = [1.5, 10.5];
const C: LatLng = [2, 11];

const direct = (start: LatLng, end: LatLng): TripGeometry => ({ kind: "direct", start, end });

describe("tripMapMode", () => {
  it("draws every trip's line up to MANY_TRIPS and places past it", () => {
    expect(MANY_TRIPS).toBe(30);
    expect(tripMapMode(0)).toBe("lines");
    expect(tripMapMode(1)).toBe("lines");
    expect(tripMapMode(MANY_TRIPS)).toBe("lines");
    expect(tripMapMode(MANY_TRIPS + 1)).toBe("places");
    expect(tripMapMode(570)).toBe("places");
  });
});

describe("geometryEnds", () => {
  it("takes a route's first and last point and the known ends of the rest", () => {
    expect(geometryEnds({ kind: "route", path: [A, [1.2, 10.2], B] })).toEqual([A, B]);
    expect(geometryEnds(direct(A, B))).toEqual([A, B]);
    expect(geometryEnds({ kind: "endpoints", start: A, end: null })).toEqual([A]);
    expect(geometryEnds({ kind: "endpoints", start: null, end: null })).toEqual([]);
  });
});

describe("aggregatePlaces", () => {
  it("counts each trip once per place and merges ends that fall close together", () => {
    const geometries = new Map<number, TripGeometry>([
      [1, direct(A, B)],
      [2, direct(B, A_NEAR)],
      [3, direct(A, C)],
      // a round trip: both ends at one place, counted once there
      [4, { kind: "endpoints", start: A, end: A }],
    ]);
    const places = aggregatePlaces(geometries, 12);
    expect(places).toHaveLength(3);
    // busiest first
    const [home, b, c] = places;
    expect(home.tripIds.sort()).toEqual([1, 2, 3, 4]);
    expect(b.tripIds.sort()).toEqual([1, 2]);
    expect(c.tripIds).toEqual([3]);
    // the merged marker sits on the ends it merged (their mean), not on a grid corner
    expect(home.center[0]).toBeCloseTo((A[0] * 4 + A_NEAR[0]) / 5, 9);
    expect(home.center[1]).toBeCloseTo((A[1] * 4 + A_NEAR[1]) / 5, 9);
    expect(c.center).toEqual(C);
  });

  it("splits places when zoomed in and merges them when zoomed out", () => {
    // ~1.1 km apart: one place at a country zoom, two at a street zoom
    const P: LatLng = [1, 10];
    const Q: LatLng = [1, 10.01];
    const geometries = new Map<number, TripGeometry>([
      [1, direct(P, B)],
      [2, direct(Q, B)],
    ]);
    const far = aggregatePlaces(geometries, 6);
    expect(far.map((p) => p.tripIds.length)).toEqual([2, 2]);
    const near = aggregatePlaces(geometries, 16);
    expect(near).toHaveLength(3);
    expect(near[0].tripIds.sort()).toEqual([1, 2]);
    expect(near.slice(1).map((p) => p.tripIds)).toEqual(expect.arrayContaining([[1], [2]]));
  });

  it("returns nothing for no trips and tolerates a non-finite zoom", () => {
    expect(aggregatePlaces(new Map(), 10)).toEqual([]);
    const places = aggregatePlaces(new Map([[1, direct(A, C)]]), Number.NaN);
    // zoom 0: the whole world is a few cells, both ends in one
    expect(places).toHaveLength(1);
    expect(places[0].tripIds).toEqual([1]);
  });

  it("keeps many trips from one place to a handful of markers", () => {
    const geometries = new Map<number, TripGeometry>();
    for (let i = 0; i < 600; i++) geometries.set(i, direct(A, i % 2 === 0 ? B : C));
    const places = aggregatePlaces(geometries, 12);
    expect(places).toHaveLength(3);
    expect(places[0].tripIds).toHaveLength(600);
    expect(places[0].center).toEqual(A);
  });
});

describe("placeRadius", () => {
  it("is smallest for a place seen once, largest for the busiest, and grows with trips", () => {
    expect(placeRadius(1, 1)).toBe(PLACE_MIN_RADIUS);
    expect(placeRadius(1, 50)).toBe(PLACE_MIN_RADIUS);
    expect(placeRadius(50, 50)).toBe(PLACE_MAX_RADIUS);
    const r10 = placeRadius(10, 50);
    const r25 = placeRadius(25, 50);
    expect(r10).toBeGreaterThan(PLACE_MIN_RADIUS);
    expect(r25).toBeGreaterThan(r10);
    expect(r25).toBeLessThan(PLACE_MAX_RADIUS);
  });
});
