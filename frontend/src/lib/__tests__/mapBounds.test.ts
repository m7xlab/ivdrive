import { describe, expect, it } from "vitest";

import { boundsKey, pointsBounds } from "../mapBounds";

const p = (latitude: number, longitude: number) => ({ latitude, longitude });

describe("pointsBounds / boundsKey (review of #271)", () => {
  it("frames every point, not their mean", () => {
    expect(pointsBounds([p(54.68, 25.28), p(55.93, 23.31), p(54.70, 25.26)])).toEqual([[54.68, 23.31], [55.93, 25.28]]);
    expect(pointsBounds([])).toBeNull();
  });

  it("keeps the key for the same extent and changes it when the points move", () => {
    const week1 = pointsBounds([p(54.68, 25.28), p(54.70, 25.26)])!;
    const sameWeek = pointsBounds([p(54.70, 25.26), p(54.68, 25.28), p(54.69, 25.27)])!;
    const week2 = pointsBounds([p(54.68, 25.28), p(55.93, 23.31)])!;
    expect(boundsKey(week1)).toBe(boundsKey(sameWeek));
    expect(boundsKey(week2)).not.toBe(boundsKey(week1));
  });
});
