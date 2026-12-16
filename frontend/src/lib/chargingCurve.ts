/**
 * Headline figures for the Charging Curve page. With no curve points the figures are unknown and
 * stay null (the card says "no data"); they are never reported as 0 kW.
 */

export interface CurvePoint {
  max_power_kw: number;
  avg_power_kw: number;
}

/** Highest power seen in any SoC bucket, one decimal; null without points. */
export function curvePeakKw(curve: readonly CurvePoint[]): string | null {
  if (curve.length === 0) return null;
  return Math.max(...curve.map((p) => p.max_power_kw)).toFixed(1);
}

/** Mean of the buckets' average power, one decimal; null without points. */
export function curveAvgKw(curve: readonly CurvePoint[]): string | null {
  if (curve.length === 0) return null;
  return (curve.reduce((s, p) => s + p.avg_power_kw, 0) / curve.length).toFixed(1);
}
