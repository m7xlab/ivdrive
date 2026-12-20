/**
 * Column spans that fill every row of a 12-track grid whatever number of cards is visible.
 * Presentation only.
 *
 * `count` cards with at most `maxCols` per row take the fewest rows possible, and the cards are
 * spread over those rows as evenly as they go (the earlier rows take the extra card): 5 cards at
 * 4 per row are 3 + 2, never 4 + 1. Every card in a row of k cards spans 12 / k tracks, so each row
 * is full and there is never an orphan or a gap. `maxCols` is 1 to 4, so 12 / k is whole.
 */
export function fillSpans(count: number, maxCols: 1 | 2 | 3 | 4): number[] {
  if (count <= 0) return [];
  const rows = Math.ceil(count / maxCols);
  const base = Math.floor(count / rows);
  const extra = count % rows;
  const spans: number[] = [];
  for (let r = 0; r < rows; r++) {
    const inRow = base + (r < extra ? 1 : 0);
    for (let i = 0; i < inRow; i++) spans.push(12 / inRow);
  }
  return spans;
}

/** Most cards per row at each breakpoint: phone, md, xl. */
export interface FillColumns {
  base: 1 | 2 | 3 | 4;
  md: 1 | 2 | 3 | 4;
  xl: 1 | 2 | 3 | 4;
}

// Written out in full so Tailwind sees every class it must generate.
const BASE: Record<number, string> = { 12: "col-span-12", 6: "col-span-6", 4: "col-span-4", 3: "col-span-3" };
const MD: Record<number, string> = { 12: "md:col-span-12", 6: "md:col-span-6", 4: "md:col-span-4", 3: "md:col-span-3" };
const XL: Record<number, string> = { 12: "xl:col-span-12", 6: "xl:col-span-6", 4: "xl:col-span-4", 3: "xl:col-span-3" };

/** One `col-span-*` class list per card, for a `grid grid-cols-12` container. */
export function fillSpanClasses(count: number, cols: FillColumns): string[] {
  const base = fillSpans(count, cols.base);
  const md = fillSpans(count, cols.md);
  const xl = fillSpans(count, cols.xl);
  return base.map((span, i) => `${BASE[span]} ${MD[md[i]]} ${XL[xl[i]]}`);
}
