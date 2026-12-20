import { describe, expect, it } from "vitest";

import { fillSpanClasses, fillSpans } from "@/lib/gridFill";

/** Rows of a 12-track grid laid out left to right; each must sum to exactly 12. */
function rows(spans: number[]): number[][] {
  const out: number[][] = [];
  let row: number[] = [];
  let used = 0;
  for (const s of spans) {
    if (used + s > 12) {
      out.push(row);
      row = [];
      used = 0;
    }
    row.push(s);
    used += s;
  }
  if (row.length) out.push(row);
  return out;
}

describe("fillSpans", () => {
  it("is empty for no cards", () => {
    expect(fillSpans(0, 4)).toEqual([]);
  });

  it("fills every row for every count and column limit", () => {
    for (const max of [1, 2, 3, 4] as const) {
      for (let n = 1; n <= 17; n++) {
        const spans = fillSpans(n, max);
        expect(spans).toHaveLength(n);
        for (const row of rows(spans)) {
          expect(row.reduce((a, b) => a + b, 0)).toBe(12);
          expect(row.length).toBeLessThanOrEqual(max);
        }
      }
    }
  });

  it("balances the rows instead of leaving an orphan", () => {
    expect(fillSpans(5, 4)).toEqual([4, 4, 4, 6, 6]);
    expect(fillSpans(2, 4)).toEqual([6, 6]);
    expect(fillSpans(4, 3)).toEqual([6, 6, 6, 6]);
    expect(fillSpans(7, 4)).toEqual([3, 3, 3, 3, 4, 4, 4]);
  });

  it("puts one card on the full row only when one card is all there is in that row", () => {
    expect(fillSpans(1, 4)).toEqual([12]);
    expect(fillSpans(3, 2)).toEqual([6, 6, 12]);
  });
});

describe("fillSpanClasses", () => {
  it("gives every card one class per breakpoint", () => {
    expect(fillSpanClasses(5, { base: 2, md: 3, xl: 4 })).toEqual([
      "col-span-6 md:col-span-4 xl:col-span-4",
      "col-span-6 md:col-span-4 xl:col-span-4",
      "col-span-6 md:col-span-4 xl:col-span-4",
      "col-span-6 md:col-span-6 xl:col-span-6",
      "col-span-12 md:col-span-6 xl:col-span-6",
    ]);
    expect(fillSpanClasses(4, { base: 1, md: 2, xl: 4 })).toEqual([
      "col-span-12 md:col-span-6 xl:col-span-3",
      "col-span-12 md:col-span-6 xl:col-span-3",
      "col-span-12 md:col-span-6 xl:col-span-3",
      "col-span-12 md:col-span-6 xl:col-span-3",
    ]);
  });
});
