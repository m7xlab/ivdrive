import { describe, expect, it } from "vitest";
import { PLAYBACK_MS, cumulativeLengths, easeInOutCubic, pathUpTo, playbackProgress, pointAlong } from "../tripPlayback";
import type { LatLng } from "../tripRoutes";

// Synthetic coordinates on the equator, where a degree of longitude equals a degree of latitude.
const P0: LatLng = [0, 10];
const P1: LatLng = [0, 11];
const P2: LatLng = [0, 14];

const close = (a: LatLng | null, b: LatLng) => {
  expect(a).not.toBeNull();
  expect(a![0]).toBeCloseTo(b[0], 9);
  expect(a![1]).toBeCloseTo(b[1], 9);
};

describe("cumulativeLengths", () => {
  it("adds segment lengths from the start", () => {
    const l = cumulativeLengths([P0, P1, P2]);
    expect(l[0]).toBe(0);
    expect(l[1]).toBeCloseTo(1, 9);
    expect(l[2]).toBeCloseTo(4, 9);
    expect(cumulativeLengths([])).toEqual([]);
  });

  it("scales longitude by latitude, so a degree east at 60° is half a degree north", () => {
    const l = cumulativeLengths([[60, 10], [60, 11]]);
    expect(l[1]).toBeCloseTo(0.5, 6);
  });
});

describe("pointAlong / pathUpTo", () => {
  it("moves by distance, not by vertex count", () => {
    // Segments 1 and 3 long: a quarter of the way is the first vertex, half is a third into the second.
    close(pointAlong([P0, P1, P2], 0.25), P1);
    close(pointAlong([P0, P1, P2], 0.5), [0, 12]);
    close(pointAlong([P0, P1, P2], 0), P0);
    close(pointAlong([P0, P1, P2], 1), P2);
  });

  it("the drawn part ends at the dot and keeps the vertices passed", () => {
    const part = pathUpTo([P0, P1, P2], 0.5);
    expect(part).toHaveLength(3);
    expect(part[0]).toEqual(P0);
    expect(part[1]).toEqual(P1);
    close(part[2], [0, 12]);
    expect(pathUpTo([P0, P1, P2], 1)).toEqual([P0, P1, P2]);
    expect(pathUpTo([P0, P1, P2], 0)).toEqual([P0, P0]);
  });

  it("a straight line interpolates between its two ends", () => {
    close(pointAlong([P0, P2], 0.5), [0, 12]);
  });

  it("clamps t and copes with degenerate paths", () => {
    close(pointAlong([P0, P2], -1), P0);
    close(pointAlong([P0, P2], 2), P2);
    close(pointAlong([P0, P2], Number.NaN), P0);
    expect(pointAlong([], 0.5)).toBeNull();
    expect(pathUpTo([P0], 0.5)).toEqual([P0]);
    expect(pathUpTo([P0, P0], 0.5)).toEqual([P0]);
  });
});

describe("easing and progress", () => {
  it("eases in and out from 0 to 1", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5, 9);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.1)).toBeLessThan(0.1);
    expect(easeInOutCubic(0.9)).toBeGreaterThan(0.9);
  });

  it("finishes after the playback length, within 1.5 to 2.5 s", () => {
    expect(PLAYBACK_MS).toBeGreaterThanOrEqual(1500);
    expect(PLAYBACK_MS).toBeLessThanOrEqual(2500);
    expect(playbackProgress(0)).toBe(0);
    expect(playbackProgress(PLAYBACK_MS / 2)).toBeCloseTo(0.5, 9);
    expect(playbackProgress(PLAYBACK_MS)).toBe(1);
    expect(playbackProgress(PLAYBACK_MS * 3)).toBe(1);
    expect(playbackProgress(100, 0)).toBe(1);
  });
});
