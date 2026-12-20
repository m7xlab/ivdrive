import type { CSSProperties } from "react";

/**
 * Position maths for the sliding tab indicator: one pill per tab bar that moves to the selected
 * tab instead of the selection jumping. Layout boxes come from offsetLeft/Top/Width/Height, which
 * ignore transforms, so a tab that is still scaled down from a press is measured at full size.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface IndicatorState {
  box: Box | null;
  /** Slide from the previous box. False on first placement and when appearing from nowhere. */
  animate: boolean;
}

export const NO_INDICATOR: IndicatorState = { box: null, animate: false };

type Measurable = Pick<HTMLElement, "offsetLeft" | "offsetTop" | "offsetWidth" | "offsetHeight">;

/** The tab's box inside its bar (the bar must be the tab's offsetParent: `position: relative`). */
export function measureTab(tab: Measurable | null | undefined): Box | null {
  if (!tab || tab.offsetWidth <= 0 || tab.offsetHeight <= 0) return null;
  return { x: tab.offsetLeft, y: tab.offsetTop, width: tab.offsetWidth, height: tab.offsetHeight };
}

export function sameBox(a: Box | null, b: Box | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * Next indicator state for a newly measured box. It slides only when it was already visible
 * somewhere else; the first placement (page load, a tab group that just got the selection) is
 * instant, so the pill never flies in from the corner. Returns `prev` itself when nothing moved.
 */
export function nextIndicator(prev: IndicatorState, box: Box | null): IndicatorState {
  if (sameBox(prev.box, box)) return prev;
  return { box, animate: prev.box != null && box != null };
}

/**
 * Inline style for the indicator element. With no selected tab only the opacity changes: the
 * pill keeps its last box and fades out where it was, instead of collapsing to a 0×0 box at
 * the bar's corner in the first frame.
 */
export function indicatorStyle(state: IndicatorState): CSSProperties {
  if (!state.box) return { opacity: 0 };
  const { x, y, width, height } = state.box;
  return {
    opacity: 1,
    width: `${width}px`,
    height: `${height}px`,
    transform: `translate3d(${x}px, ${y}px, 0)`,
  };
}
