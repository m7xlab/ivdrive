import { describe, expect, it } from "vitest";

import { hasStatValue, STAT_VALUE_SIZE, toneStyle } from "@/lib/statStyle";

describe("hasStatValue", () => {
  it("treats null, undefined, empty and NaN as no data", () => {
    expect(hasStatValue(null)).toBe(false);
    expect(hasStatValue(undefined)).toBe(false);
    expect(hasStatValue("")).toBe(false);
    expect(hasStatValue("  ")).toBe(false);
    expect(hasStatValue(Number.NaN)).toBe(false);
  });

  it("keeps zero and formatted strings as values", () => {
    expect(hasStatValue(0)).toBe(true);
    expect(hasStatValue("0")).toBe(true);
    expect(hasStatValue("17.0")).toBe(true);
    expect(hasStatValue("€0.74")).toBe(true);
  });

  it("shows a caller's own dash placeholder as given instead of adding 'no data'", () => {
    expect(hasStatValue("—")).toBe(true);
  });
});

describe("toneStyle", () => {
  it("tints only the tones that ask for attention", () => {
    expect(toneStyle("neutral").tint).toBeNull();
    expect(toneStyle("heating").tint).toBeNull();
    expect(toneStyle("danger").tint).toContain("iv-danger");
    expect(toneStyle("warning").tint).toContain("iv-warning");
  });

  it("uses the fixed climate colours", () => {
    expect(toneStyle("heating").text).toContain("#f97316");
    expect(toneStyle("cooling").text).toContain("#00D4FF");
  });

  it("falls back to neutral", () => {
    expect(toneStyle(undefined)).toEqual(toneStyle("neutral"));
  });
});

describe("STAT_VALUE_SIZE", () => {
  it("grows from sm to lg", () => {
    expect(Object.keys(STAT_VALUE_SIZE)).toEqual(["sm", "md", "lg"]);
  });
});
