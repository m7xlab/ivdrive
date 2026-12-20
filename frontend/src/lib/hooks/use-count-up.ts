"use client";

import { useEffect, useMemo, useState } from "react";

import { COUNT_UP_MS, countUpText, parseDisplayNumber, type DisplayNumber } from "@/lib/motion/countUp";
import { allowsDecorativeMotion } from "@/lib/motion/preference";
import { useMotionPreference } from "@/lib/hooks/use-reduced-motion";

/**
 * Counts a formatted figure up from zero the first time it appears, then never again: a data
 * refresh swaps the text in place. Off under reduced motion and wherever the preference cannot
 * be read. Returns the text to show and whether a count is running (callers hide the moving
 * digits from screen readers and expose the final value instead).
 */
export function useCountUp(text: string | null, enabled = true): { text: string | null; counting: boolean } {
  const pref = useMotionPreference();
  const target = useMemo(() => (text != null ? parseDisplayNumber(text) : null), [text]);
  const [decided, setDecided] = useState(false);
  const [run, setRun] = useState<{ target: DisplayNumber; elapsed: number } | null>(null);

  // Decide once, on the first real value, and only when the preference is known.
  if (!decided && enabled && text != null && pref !== "unknown") {
    setDecided(true);
    if (target && target.value !== 0 && allowsDecorativeMotion(pref)) setRun({ target, elapsed: 0 });
  }
  // A new value while counting (a refresh landed) or reduced motion switched on: show it as is.
  if (run && (run.target.original !== text || pref === "reduce")) setRun(null);

  const runTarget = run?.target;
  useEffect(() => {
    if (!runTarget) return;
    let frame = 0;
    let start: number | null = null;
    const tick = (now: number) => {
      if (start == null) start = now;
      const elapsed = now - start;
      setRun((r) => (r && r.target === runTarget ? { target: r.target, elapsed } : r));
      if (elapsed < COUNT_UP_MS) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [runTarget]);

  if (run && run.elapsed < COUNT_UP_MS) return { text: countUpText(run.target, run.elapsed), counting: true };
  return { text, counting: false };
}
