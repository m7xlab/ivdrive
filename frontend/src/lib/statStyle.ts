/**
 * Shared look for stat figures (ui/StatCard and inline stat rows). Presentation only.
 */

export type StatTone = "neutral" | "driving" | "charging" | "heating" | "cooling" | "good" | "warning" | "danger";

export interface ToneStyle {
  /** Text colour for the small icon and, unless overridden, the value. */
  text: string;
  /** Optional faint tint over the card for tones that call for attention. */
  tint: string | null;
}

const TONES: Record<StatTone, ToneStyle> = {
  neutral: { text: "text-iv-text", tint: null },
  driving: { text: "text-iv-cyan", tint: null },
  charging: { text: "text-iv-green", tint: null },
  heating: { text: "text-[#f97316]", tint: null },
  cooling: { text: "text-[#00D4FF]", tint: null },
  good: { text: "text-iv-green", tint: null },
  warning: { text: "text-iv-warning", tint: "bg-iv-warning/[0.06] ring-1 ring-inset ring-iv-warning/25" },
  danger: { text: "text-iv-danger", tint: "bg-iv-danger/[0.06] ring-1 ring-inset ring-iv-danger/25" },
};

export function toneStyle(tone: StatTone | undefined): ToneStyle {
  return TONES[tone ?? "neutral"] ?? TONES.neutral;
}

export type StatSize = "sm" | "md" | "lg";

/** Value type scale: weight and tracking come from `.iv-stat-value`; size steps here. */
export const STAT_VALUE_SIZE: Record<StatSize, string> = {
  sm: "text-xl",
  md: "text-[1.75rem]",
  lg: "text-4xl",
};

/** Unit sits on the value's baseline, one step quieter. */
export const STAT_UNIT_SIZE: Record<StatSize, string> = {
  sm: "text-xs",
  md: "text-sm",
  lg: "text-base",
};

/**
 * True when a stat has something to show. null/undefined, an empty string and NaN mean
 * "no data" and the card says so; 0 is a value. A caller's own placeholder ("—" for a zero
 * duration) is shown exactly as given, so restyling never changes the text on a page.
 */
export function hasStatValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (typeof value === "number") return Number.isFinite(value);
  return true;
}
