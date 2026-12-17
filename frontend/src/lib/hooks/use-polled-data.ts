"use client";

import { useEffect, useRef, useState } from "react";

export interface PolledData<T> {
  /** Last successful result for the current key; null before it arrives or after a failed first load. */
  data: T | null;
  /** True only until the first answer for the current key (a new vehicle or period). */
  loading: boolean;
}

/**
 * Loads `fetcher()` whenever `key` changes and, while `live`, refreshes it every `intervalMs`
 * without going back to the loading state.
 *
 * A dashboard that set `loading` on every poll unmounted its chart once a minute. Recharts'
 * ResponsiveContainer draws nothing until its ResizeObserver reports a size, so the remounted
 * chart stayed blank in a tab the browser was throttling (the Mileage tab showed only its title
 * and caption) and flashed a spinner in a visible one. A refresh now swaps the data in place; a
 * failed refresh keeps what is on screen. Answers for an older key are dropped.
 */
export function usePolledData<T>(
  key: string,
  fetcher: () => Promise<T>,
  live: boolean,
  intervalMs = 60_000,
): PolledData<T> {
  const [state, setState] = useState<{ key: string | null; data: T | null }>({ key: null, data: null });
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    let cancelled = false;
    let seq = 0;   // a slow refresh that lands after a newer one must not overwrite it (review of #277)
    const run = async (refresh: boolean) => {
      const mine = ++seq;
      try {
        const data = await fetcherRef.current();
        if (!cancelled && mine === seq) setState({ key, data });
      } catch {
        if (!cancelled && mine === seq && !refresh) setState({ key, data: null });
      }
    };
    void run(false);
    if (!live) {
      return () => {
        cancelled = true;
      };
    }
    const id = setInterval(() => void run(true), intervalMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [key, live, intervalMs]);

  const current = state.key === key;
  return { data: current ? state.data : null, loading: !current };
}

/** A window that ends now or later is still filling up and worth refreshing. */
export function isLiveWindow(toISO: string | undefined, now: Date = new Date()): boolean {
  return !toISO || new Date(toISO).getTime() >= now.getTime();
}
