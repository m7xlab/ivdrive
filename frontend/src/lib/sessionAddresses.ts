/**
 * Address lookup for charging sessions without a charging place (the Charging Sessions list).
 *
 * Pure: the list component owns the resolved map (state) and the failed set (a ref that outlives
 * refetches), and passes the geocode client in. One run walks the sessions once; the caller
 * schedules another run only when `retryMs > 0`, i.e. the server asked for it with an explicit
 * `retry_after_seconds`. A lookup that throws, or answers without a usable name and without a
 * retry hint, marks the coordinate failed and is never asked again while the list is mounted. A
 * rate-limited coordinate gets a deadline in `nextAttemptAt`; no run asks for it before that.
 */

export interface AddressSession {
  place_name?: string | null;
  place_manual?: boolean;
  latitude?: number | null;
  longitude?: number | null;
}

export interface GeocodeAnswer {
  display_name: string;
  retry_after_seconds?: number | null;
}

export interface GeocodeClient {
  coordKey: (lat: number, lon: number) => string;
  peek: (lat: number, lon: number) => string | null;
  lookup: (lat: number, lon: number) => Promise<GeocodeAnswer>;
}

/** A session whose position should be reverse-geocoded: no charging place, not a manual "Unknown", has a position. */
export function needsAddress(s: AddressSession): boolean {
  return !s.place_name && !s.place_manual && s.latitude != null && s.longitude != null;
}

const MAX_WAIT_MS = 2 ** 31 - 1;

/** The next run goes at the earliest pending deadline, not the latest. */
function earliest(retryMs: number, waitMs: number): number {
  return retryMs > 0 ? Math.min(retryMs, waitMs) : waitMs;
}

/**
 * What a place label shows once the resolver has run: the name; else the terminal fallback when the
 * lookup is known failed (it never comes back); else null, meaning "still resolving" (the caller
 * draws a placeholder). Shared by the Trips list and the Movement timeline so neither can pulse
 * "resolving" forever after a failure.
 */
export function settledPlaceLabel(name: string | null | undefined, failed: boolean, fallback = "Unknown place"): string | null {
  if (name) return name;
  return failed ? fallback : null;
}

/**
 * State copy of the failed-lookup ref, by contents: returns `prev` when it already holds every key
 * (no re-render), else a fresh Set. A size delta is not enough: a run cancelled by a period change
 * can write into the ref and return before mirroring, and the next run then sees no size change.
 */
export function syncFailedSet(prev: Set<string>, current: Set<string>): Set<string> {
  if (prev.size === current.size && [...current].every((k) => prev.has(k))) return prev;
  return new Set(current);
}

function usable(name: string | null | undefined): name is string {
  return typeof name === "string" && name !== "" && name !== "Location" && name !== "Unknown Location";
}

export async function resolveSessionAddresses(
  sessions: AddressSession[],
  resolved: Map<string, string>,
  failed: Set<string>,
  geo: GeocodeClient,
  isMounted: () => boolean = () => true,
  nextAttemptAt: Map<string, number> = new Map(),
  now: () => number = Date.now,
): Promise<{ changed: boolean; retryMs: number }> {
  let changed = false;
  let retryMs = 0;
  for (const s of sessions) {
    if (!isMounted()) break;
    if (!needsAddress(s) || s.latitude == null || s.longitude == null) continue;
    const key = geo.coordKey(s.latitude, s.longitude);
    if (resolved.has(key) || failed.has(key)) continue;
    const due = nextAttemptAt.get(key);
    if (due != null) {
      if (now() < due) {   // the server's rate limit has not elapsed: wait, do not ask
        retryMs = earliest(retryMs, due - now());
        continue;
      }
      nextAttemptAt.delete(key);
    }
    const cached = geo.peek(s.latitude, s.longitude);
    if (usable(cached)) {   // the app client filters placeholders already; any other client must not slip one in
      resolved.set(key, cached);
      changed = true;
      continue;
    }
    let answer: GeocodeAnswer;
    try {
      answer = await geo.lookup(s.latitude, s.longitude);
    } catch {
      failed.add(key);   // geocoder unreachable or blocked: no retry loop
      continue;
    }
    if (!isMounted()) break;
    if (usable(answer.display_name)) {
      resolved.set(key, answer.display_name);
      changed = true;
    } else if (answer.retry_after_seconds != null && answer.retry_after_seconds > 0) {
      // Only an explicit rate limit is retried, and not before it elapses. setTimeout clamps delays over
      // 2^31-1 ms to ~0, which would fire at once and loop; a hint that large is capped instead.
      const waitMs = Math.min(answer.retry_after_seconds * 1000, MAX_WAIT_MS);
      nextAttemptAt.set(key, now() + waitMs);
      retryMs = earliest(retryMs, waitMs);
    } else {
      failed.add(key);
    }
  }
  return { changed, retryMs };
}
