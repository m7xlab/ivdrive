import { describe, expect, it } from "vitest";
import { geometryLine, geometryLineKey, geometryPoints, positionsWindow, sortPositions, tripGeometries, tripGeometry } from "../tripRoutes";

const trip = (id: number, start: string, end: string | null, s: [number, number] | null, e: [number, number] | null) => ({
  trip_id: id,
  start_time: start,
  end_time: end,
  start_latitude: s?.[0] ?? null,
  start_longitude: s?.[1] ?? null,
  destination_latitude: e?.[0] ?? null,
  destination_longitude: e?.[1] ?? null,
});
const pos = (at: string, lat: number | null, lon: number | null) => ({ captured_at: at, latitude: lat, longitude: lon });

const A: [number, number] = [54.68, 25.28];
const B: [number, number] = [54.9, 23.9];

describe("tripGeometry", () => {
  it("draws the route through positions reported during the trip, in time order", () => {
    const sorted = sortPositions([
      pos("2026-12-10T08:40:00Z", 54.8, 24.5),
      pos("2026-12-10T08:20:00Z", 54.7, 25.0),
      pos("2026-12-10T07:00:00Z", 1, 1), // before the trip
      pos("2026-12-10T10:00:00Z", 2, 2), // after it
    ]);
    const g = tripGeometry(trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", A, B), sorted);
    expect(g).toEqual({ kind: "route", path: [A, [54.7, 25.0], [54.8, 24.5], B] });
  });

  it("without positions inside the trip, two known ends make a direct line (drawn dashed)", () => {
    const sorted = sortPositions([pos("2026-12-10T07:00:00Z", 54.7, 25.0)]);
    expect(tripGeometry(trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", A, B), sorted)).toEqual({
      kind: "direct", start: A, end: B,
    });
  });

  it("a trip that ends where it started, or misses an end, is only marked", () => {
    expect(tripGeometry(trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", A, [A[0], A[1]]), [])).toEqual({
      kind: "endpoints", start: A, end: A,
    });
    expect(tripGeometry(trip(2, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", null, B), [])).toEqual({
      kind: "endpoints", start: null, end: B,
    });
    expect(tripGeometry(trip(3, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", [0, 0], B), [])).toEqual({
      kind: "endpoints", start: null, end: B,
    });
  });

  it("editing endpoint coordinates with no positions keeps a direct trip dashed (#298 invariant)", () => {
    // Correcting start/destination coordinates must never fabricate a route: with an empty positions
    // array and two distinct ends, the geometry stays `direct` (the dashed line), only moved.
    const C: [number, number] = [55.0, 24.0];
    const D: [number, number] = [55.5, 23.0];
    expect(tripGeometry(trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", C, D), [])).toEqual({
      kind: "direct", start: C, end: D,
    });
  });

  it("positions that only repeat the endpoints (parked polls) do not make a route", () => {
    const sorted = sortPositions([pos("2026-12-10T08:00:00Z", A[0], A[1]), pos("2026-12-10T09:00:00Z", B[0], B[1])]);
    expect(tripGeometry(trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", A, B), sorted).kind).toBe("direct");
  });

  it("drops consecutive duplicates, invalid fixes and 0,0", () => {
    const sorted = sortPositions([
      pos("2026-12-10T08:10:00Z", 54.7, 25.0),
      pos("2026-12-10T08:15:00Z", 54.7, 25.0),
      pos("2026-12-10T08:20:00Z", 0, 0),
      pos("2026-12-10T08:25:00Z", null, 25),
      pos("2026-12-10T08:30:00Z", 95, 25),
      pos("bad", 54.75, 24.9),
    ]);
    expect(tripGeometry(trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", A, B), sorted)).toEqual({
      kind: "route", path: [A, [54.7, 25.0], B],
    });
  });

  it("an open trip or one with missing coordinates never invents a line", () => {
    const sorted = sortPositions([pos("2026-12-10T08:30:00Z", 54.7, 25.0)]);
    expect(tripGeometry(trip(1, "2026-12-10T08:00:00Z", null, A, null), sorted)).toEqual({ kind: "endpoints", start: A, end: null });
    expect(tripGeometry(trip(2, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", null, null), [])).toEqual({
      kind: "endpoints", start: null, end: null,
    });
  });

  it("a route with unknown endpoints is drawn through the positions alone when there are two", () => {
    const sorted = sortPositions([pos("2026-12-10T08:10:00Z", 54.7, 25.0), pos("2026-12-10T08:20:00Z", 54.8, 24.5)]);
    expect(tripGeometry(trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", null, null), sorted)).toEqual({
      kind: "route", path: [[54.7, 25.0], [54.8, 24.5]],
    });
    const one = sortPositions([pos("2026-12-10T08:10:00Z", 54.7, 25.0)]);
    expect(tripGeometry(trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", null, null), one).kind).toBe("endpoints");
  });
});

describe("tripGeometries / geometryPoints / positionsWindow", () => {
  const trips = [
    trip(1, "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", A, B),
    trip(2, "2026-12-11T08:00:00Z", "2026-12-11T09:30:00Z", B, A),
  ];

  it("matches one batch of positions to every trip", () => {
    const g = tripGeometries(trips, [pos("2026-12-11T08:45:00Z", 54.8, 24.5)]);
    expect(g.get(1)?.kind).toBe("direct");
    expect(g.get(2)).toEqual({ kind: "route", path: [B, [54.8, 24.5], A] });
    expect(geometryPoints(g.get(1))).toEqual([A, B]);
    expect(geometryPoints(g.get(2))).toHaveLength(3);
    expect(geometryPoints(undefined)).toEqual([]);
  });

  it("geometryLine is the path a route or direct line draws, and nothing for markers only", () => {
    expect(geometryLine({ kind: "route", path: [A, [54.8, 24.5], B] })).toEqual([A, [54.8, 24.5], B]);
    expect(geometryLine({ kind: "direct", start: A, end: B })).toEqual([A, B]);
    expect(geometryLine({ kind: "endpoints", start: A, end: null })).toEqual([]);
    expect(geometryLine(undefined)).toEqual([]);
  });

  it("geometryLineKey changes with the drawn line, not with a rebuilt but equal geometry", () => {
    const direct = geometryLineKey({ kind: "direct", start: A, end: B });
    expect(geometryLineKey({ kind: "direct", start: [A[0], A[1]], end: [B[0], B[1]] })).toBe(direct);
    expect(geometryLineKey({ kind: "route", path: [A, [54.8, 24.5], B] })).not.toBe(direct);
    expect(geometryLineKey({ kind: "endpoints", start: A, end: null })).toBe("");
  });

  it("asks for positions from the first start to the last end", () => {
    expect(positionsWindow(trips)).toEqual({ from: "2026-12-10T08:00:00.000Z", to: "2026-12-11T09:30:00.000Z" });
    expect(positionsWindow([])).toBeNull();
    expect(positionsWindow([trip(3, "2026-12-10T08:00:00Z", null, A, null)])).toBeNull();
  });
});
