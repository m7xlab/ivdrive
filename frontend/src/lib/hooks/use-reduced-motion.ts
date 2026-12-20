"use client";

import { useSyncExternalStore } from "react";

import { readMotionPreference, type MotionPreference } from "@/lib/motion/preference";

const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function getSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(QUERY).matches;
}

/**
 * True when the user asked the OS for reduced motion. Charts pass it to `seriesMotion()` so the
 * series appear in place instead of drawing in. Server render assumes no preference.
 */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

function getPreferenceSnapshot(): MotionPreference {
  if (typeof window === "undefined") return "unknown";
  return readMotionPreference(
    typeof window.matchMedia === "function" ? (q: string) => window.matchMedia(q) : undefined,
  );
}

/**
 * "full" | "reduce" | "unknown" (see lib/motion/preference). Exit timings and count-ups use this,
 * so nothing animates where the preference cannot be read (server render, jsdom).
 */
export function useMotionPreference(): MotionPreference {
  return useSyncExternalStore(subscribe, getPreferenceSnapshot, () => "unknown" as const);
}
