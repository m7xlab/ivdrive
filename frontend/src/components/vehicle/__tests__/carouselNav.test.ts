import { describe, expect, it } from "vitest";

import { carouselStep, viewTypeLabel } from "../carouselNav";

describe("carouselStep", () => {
  it("wraps at both ends and survives an empty gallery", () => {
    expect(carouselStep(0, 1, 5)).toBe(1);
    expect(carouselStep(4, 1, 5)).toBe(0);
    expect(carouselStep(0, -1, 5)).toBe(4);
    expect(carouselStep(2, -7, 5)).toBe(0);
    expect(carouselStep(0, 1, 0)).toBe(0);
  });
});

describe("viewTypeLabel", () => {
  it("turns the API view type into a short sentence-case caption", () => {
    expect(viewTypeLabel("UNMODIFIED_EXTERIOR_FRONT")).toBe("Exterior front");
    expect(viewTypeLabel("INTERIOR_SIDE")).toBe("Interior side");
    expect(viewTypeLabel("")).toBe("");
    expect(viewTypeLabel(null)).toBe("");
  });
});
