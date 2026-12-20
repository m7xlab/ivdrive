"use client";

import { useEffect, useState } from "react";

/**
 * Keeps an element mounted while it plays its exit. `open` flips to false → `state` becomes
 * "closed" (the CSS exit runs) and `mounted` stays true for `exitMs`, then false. Re-opening
 * during the exit cancels it: CSS transitions retarget from the current on-screen value, so the
 * element turns around mid-flight instead of finishing the exit first. `exitMs <= 0` unmounts at once.
 */
export function usePresence(open: boolean, exitMs: number): { mounted: boolean; state: "open" | "closed" } {
  const [mounted, setMounted] = useState(open);
  const [prevOpen, setPrevOpen] = useState(open);

  // Derived during render (not in an effect) so opening never paints a frame without the element.
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setMounted(true);
    else if (exitMs <= 0) setMounted(false);
  }

  useEffect(() => {
    if (open || !mounted) return;
    const timer = setTimeout(() => setMounted(false), exitMs);
    return () => clearTimeout(timer);
  }, [open, mounted, exitMs]);

  return { mounted: open || mounted, state: open ? "open" : "closed" };
}
