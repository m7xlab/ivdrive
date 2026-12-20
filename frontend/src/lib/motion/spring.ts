/**
 * A tiny spring, in Apple's two designer parameters instead of mass/stiffness/damping:
 *
 *   damping  — damping ratio. 1 is critically damped (no overshoot, the house default);
 *              below 1 overshoots. Only use < 1 where a gesture carried momentum.
 *   response — seconds for the undamped spring to complete one period. Lower is snappier.
 *              It is not a duration: the settle time emerges from both parameters.
 *
 * The app animates with CSS, so the main use is `springEasing()`: it samples the spring into a
 * CSS `linear()` easing that a transition or keyframe animation can use. CSS transitions start
 * from the element's current value when they are re-targeted, so they stay interruptible.
 */

export interface SpringParams {
  damping: number;
  response: number;
}

/** The default UI spring: critically damped, 0.35 s response. */
export const UI_SPRING: SpringParams = { damping: 1, response: 0.35 };

/** Progress (0 → 1, may overshoot when damping < 1) of a spring at rest at 0 heading to 1, `t` seconds in. */
export function springProgress(t: number, { damping, response }: SpringParams): number {
  if (t <= 0) return 0;
  if (!(response > 0)) return 1;
  const w0 = (2 * Math.PI) / response;
  const zeta = Math.max(0, damping);
  if (zeta >= 1) {
    if (zeta === 1) return 1 - (1 + w0 * t) * Math.exp(-w0 * t);
    // Over-damped: two real roots.
    const s = Math.sqrt(zeta * zeta - 1);
    const r1 = -w0 * (zeta - s);
    const r2 = -w0 * (zeta + s);
    const c2 = r1 / (r2 - r1);
    const c1 = -1 - c2;
    return 1 + c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t);
  }
  const wd = w0 * Math.sqrt(1 - zeta * zeta);
  const decay = Math.exp(-zeta * w0 * t);
  return 1 - decay * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
}

/**
 * Seconds until the spring stays within `epsilon` of its target for good. Sampled at 1 ms, so the
 * answer is exact to the millisecond; capped at 3 s for degenerate parameters.
 */
export function springSettleTime(params: SpringParams, epsilon = 0.002): number {
  const step = 0.001;
  const cap = 3;
  let lastOutside = 0;
  for (let t = 0; t <= cap; t += step) {
    if (Math.abs(1 - springProgress(t, params)) > epsilon) lastOutside = t;
  }
  return Math.min(cap, Math.round((lastOutside + step) * 1000) / 1000);
}

/**
 * The spring as a CSS `linear()` easing plus the duration it needs, e.g.
 * `{ easing: "linear(0, 0.12, …, 1)", durationMs: 470 }`. `points` is the number of samples.
 */
export function springEasing(params: SpringParams = UI_SPRING, points = 24): { easing: string; durationMs: number } {
  const duration = springSettleTime(params);
  const stops: string[] = [];
  for (let i = 0; i <= points; i += 1) {
    const p = i === points ? 1 : springProgress((duration * i) / points, params);
    stops.push(String(Math.round(p * 1000) / 1000));
  }
  return { easing: `linear(${stops.join(", ")})`, durationMs: Math.round(duration * 1000) };
}
