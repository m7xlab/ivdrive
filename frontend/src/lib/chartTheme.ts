/**
 * One chart theme for every statistics page (Recharts).
 *
 * Colours are CSS variables where the app already has one, so light and dark themes follow
 * `globals.css`. Heating and cooling are fixed hexes on purpose: the colour says what the
 * climate system does and must be identical on every page (see ClimatePenalty / HVAC / Car
 * Overview).
 *
 * Usage: spread the prop objects onto the Recharts element,
 *   <CartesianGrid {...chartGrid} />
 *   <XAxis dataKey="x" {...chartAxis} />
 *   <YAxis {...chartAxis} label={axisLabel("kWh", "y")} />
 *   <Tooltip {...chartTooltip} />
 *   <Legend {...chartLegend} />
 *   <Line ... {...seriesMotion(reducedMotion)} />
 * Presentation only: nothing here changes a value.
 */

/** Semantic series colours. */
export const CHART_COLORS = {
  driving: "var(--iv-cyan)",
  charging: "var(--iv-green)",
  heating: "#f97316",
  cooling: "#00D4FF",
  warning: "var(--iv-warning)",
  danger: "var(--iv-danger)",
  accent: "var(--iv-purple)",
  neutral: "var(--iv-text-muted)",
  reference: "var(--iv-text-muted)",
} as const;

export type ChartColorRole = keyof typeof CHART_COLORS;

/** Categorical order for series that carry no meaning of their own (e.g. one line per bucket). */
export const SERIES_PALETTE: readonly string[] = [
  "var(--iv-cyan)",
  "var(--iv-green)",
  "var(--iv-purple)",
  "var(--iv-warning)",
  "#f97316",
  "var(--iv-red)",
] as const;

/** The n-th categorical colour; wraps around, negative or non-integer indices are clamped. */
export function seriesColor(index: number): string {
  const n = SERIES_PALETTE.length;
  const i = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
  return SERIES_PALETTE[i % n];
}

export const CHART_FONT_SIZE = 11;

const TICK = {
  fontSize: CHART_FONT_SIZE,
  fill: "var(--iv-text-muted)",
  // Recharts spreads tick props onto <text>; a CSS property must travel in `style`, an unknown
  // camelCase attribute would be dropped with a React warning.
  style: { fontVariantNumeric: "tabular-nums" },
} as const;

/** Horizontal hairlines only; vertical grid lines add noise without helping to read a value. */
export const chartGrid = {
  strokeDasharray: "3 3",
  stroke: "var(--iv-border)",
  strokeOpacity: 0.7,
  vertical: false,
} as const;

/** Axis props for both X and Y: muted small ticks, no tick marks, a quiet baseline. */
export const chartAxis = {
  tick: TICK,
  tickLine: false,
  axisLine: { stroke: "var(--iv-border)" },
  tickMargin: 8,
  minTickGap: 16,
} as const;

/** Same as chartAxis without the axis line, for value axes where the grid already gives scale. */
export const chartValueAxis = {
  ...chartAxis,
  axisLine: false,
} as const;

export type AxisLabelSide = "x" | "y" | "y-right";

/**
 * Axis title in the theme's style. X titles sit under the ticks, Y titles are rotated and sit
 * inside the axis band so they never collide with tick text.
 */
export function axisLabel(value: string, side: AxisLabelSide) {
  const style = { fill: "var(--iv-text-muted)", fontSize: CHART_FONT_SIZE, fontWeight: 500 };
  if (side === "x") {
    return { value, position: "insideBottom" as const, offset: -4, style };
  }
  return {
    value,
    angle: side === "y" ? -90 : 90,
    position: side === "y" ? ("insideLeft" as const) : ("insideRight" as const),
    style: { ...style, textAnchor: "middle" as const },
  };
}

/** Tooltip: a solid surface with a soft shadow; numbers are tabular so columns line up. */
export const chartTooltip = {
  contentStyle: {
    backgroundColor: "var(--iv-charcoal)",
    border: "1px solid var(--iv-border)",
    borderRadius: 12,
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.18)",
    padding: "8px 12px",
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
  },
  labelStyle: { color: "var(--iv-text)", fontWeight: 600, marginBottom: 4 },
  itemStyle: { color: "var(--iv-text)", padding: "1px 0" },
  cursor: { stroke: "var(--iv-border)", strokeWidth: 1 },
} as const;

/** Tooltip for bar charts: a soft band instead of a line cursor. */
export const chartBarTooltip = {
  ...chartTooltip,
  cursor: { fill: "var(--iv-border)", fillOpacity: 0.35 },
} as const;

export const chartLegend = {
  iconType: "circle" as const,
  iconSize: 8,
  wrapperStyle: { fontSize: 12, color: "var(--iv-text-muted)", paddingTop: 12 },
} as const;

/** Default plot margins; leave room on the side that carries an axis title. */
export function chartMargin(opts: { yLabel?: boolean; rightAxis?: boolean; xLabel?: boolean } = {}) {
  return {
    top: 8,
    right: opts.rightAxis ? 8 : 16,
    left: opts.yLabel ? 8 : 0,
    bottom: opts.xLabel ? 16 : 0,
  };
}

/** Series animation props; with reduced motion the chart appears in place. */
export function seriesMotion(reducedMotion: boolean) {
  return reducedMotion
    ? { isAnimationActive: false as const }
    : { isAnimationActive: true as const, animationDuration: 500, animationEasing: "ease-out" as const };
}

/** Stroke props for line/area series. */
export const lineSeries = {
  strokeWidth: 2,
  dot: false,
  activeDot: { r: 4, strokeWidth: 0 },
} as const;

/** Bar corner radius: rounded at the top only. */
export const BAR_RADIUS: [number, number, number, number] = [4, 4, 0, 0];
