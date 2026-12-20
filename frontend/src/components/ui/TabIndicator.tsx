"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

import { cn } from "@/lib/cn";
import { indicatorStyle, measureTab, NO_INDICATOR, nextIndicator, type IndicatorState } from "@/lib/motion/indicator";

// Measure before paint in the browser; the server has no layout (and would warn).
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function findTab(container: HTMLElement, key: string | null): HTMLElement | null {
  if (key == null) return null;
  for (const el of container.querySelectorAll<HTMLElement>("[data-tab-key]")) {
    if (el.dataset.tabKey === key) return el;
  }
  return null;
}

/**
 * The selection pill of a tab bar or segmented control. Render it as the first child of the bar
 * (which must be `position: relative`) and mark each tab `data-tab-key`; give the tabs `relative`
 * so they paint above the pill. It slides (spring easing; transform and size, out of flow) to the
 * tab whose key is `activeKey`. With no selected tab in this bar it fades out, and the first
 * placement is instant, so it never flies in from a corner. Under reduced motion it moves without
 * sliding (globals.css). Decorative only: tabs keep their own aria-selected/aria-current/aria-pressed.
 *
 * It measures inside its own parent element rather than taking a ref to the bar: a parent's ref is
 * attached only after its children's layout effects have run, so it would still be null on mount.
 */
export function TabIndicator({ activeKey, className }: { activeKey: string | null; className?: string }) {
  const pillRef = useRef<HTMLSpanElement>(null);
  const stateRef = useRef<IndicatorState>(NO_INDICATOR);
  const keyRef = useRef(activeKey);

  const place = useCallback(() => {
    const pill = pillRef.current;
    const bar = pill?.parentElement;
    if (!pill || !bar) return;
    const next = nextIndicator(stateRef.current, measureTab(findTab(bar, keyRef.current)));
    if (next === stateRef.current) return;
    stateRef.current = next;
    pill.dataset.animate = next.animate ? "true" : "false";
    Object.assign(pill.style, indicatorStyle(next));
  }, []);

  // Every commit: the selection, the list of tabs or their labels may have changed. Reading four
  // offsets is cheap, and nothing is written when the box is unchanged.
  useIsomorphicLayoutEffect(() => {
    keyRef.current = activeKey;
    place();
  });

  // Tabs also change size without a render (fonts loading, the viewport, wrapping); follow them.
  useEffect(() => {
    const bar = pillRef.current?.parentElement;
    if (!bar) return;
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => place()) : null;
    if (ro) {
      ro.observe(bar);
      for (const el of bar.querySelectorAll("[data-tab-key]")) ro.observe(el);
    }
    window.addEventListener("resize", place);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [place]);

  return (
    <span
      ref={pillRef}
      aria-hidden="true"
      data-testid="tab-indicator"
      data-animate="false"
      className={cn("iv-tab-indicator pointer-events-none absolute left-0 top-0", className)}
      style={{ opacity: 0 }}
    />
  );
}
