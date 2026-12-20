/**
 * The reduced-motion switch. Three states, because "we could not ask" is not "the user is fine
 * with motion":
 *
 *   full    — the OS reports no preference: springs, slides, count-ups.
 *   reduce  — the user asked for less motion: short cross-fades only, nothing moves or counts.
 *   unknown — no matchMedia (server render, tests, very old browsers): nothing animates at all.
 */
export type MotionPreference = "full" | "reduce" | "unknown";

type MatchMedia = ((query: string) => { matches: boolean }) | undefined;

export function readMotionPreference(matchMedia: MatchMedia): MotionPreference {
  if (typeof matchMedia !== "function") return "unknown";
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return "reduce";
  return "full";
}

/** Cross-fade length used instead of any movement under reduced motion. */
export const REDUCED_FADE_MS = 120;

/**
 * How long an exiting element must stay mounted. Full motion plays the whole exit; reduced motion
 * a short cross-fade (globals.css turns the exit keyframes into opacity only); unknown unmounts at once.
 */
export function exitDurationMs(pref: MotionPreference, fullMs: number): number {
  if (pref === "full") return fullMs;
  if (pref === "reduce") return Math.min(fullMs, REDUCED_FADE_MS);
  return 0;
}

/** Count-ups and other decorative motion run only when the user is known to accept motion. */
export function allowsDecorativeMotion(pref: MotionPreference): boolean {
  return pref === "full";
}
