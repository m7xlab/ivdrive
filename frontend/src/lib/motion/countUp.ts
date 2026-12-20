import { springProgress, type SpringParams } from "./spring";

/**
 * Count-up for a headline figure that is already formatted ("1,234.5", "€12.40", "87%").
 * The figure is parsed once; each frame re-formats a fraction of it the same way (same
 * decimals, same separators), and the last frame is the original text, untouched. Anything
 * that is not exactly one number with an optional non-numeric prefix/suffix (a date, a time,
 * "1h 20m") is left alone.
 */

export interface DisplayNumber {
  prefix: string;
  suffix: string;
  value: number;
  decimals: number;
  /** Thousands separator as written ("" when none). */
  group: string;
  /** Decimal separator as written. */
  decimal: string;
  original: string;
}

const NUMBER_TOKEN = /-?\d(?:[\d,.\u00a0\u202f ]*\d)?/g;
const SEPARATORS = /[,.\u00a0\u202f ]/g;

export function parseDisplayNumber(text: string): DisplayNumber | null {
  const tokens = text.match(NUMBER_TOKEN);
  if (!tokens || tokens.length !== 1) return null;
  const token = tokens[0];
  const start = text.indexOf(token);
  const prefix = text.slice(0, start);
  const suffix = text.slice(start + token.length);
  // A number glued to letters on the left ("A3") or a second number hidden by a word is not a figure.
  if (/[A-Za-z0-9]$/.test(prefix)) return null;

  const negative = token.startsWith("-");
  const body = negative ? token.slice(1) : token;
  const seps = body.match(SEPARATORS) ?? [];
  let decimal = ".";
  let group = "";
  let decimals = 0;
  let digits = body;

  if (seps.length > 0) {
    const last = seps[seps.length - 1];
    const lastIdx = body.lastIndexOf(last);
    const tail = body.slice(lastIdx + 1);
    const distinct = new Set(seps);
    // The last separator is the decimal point when it differs from the others, or when it is the
    // only one and cannot be a thousands separator: not followed by exactly three digits ("12.5"),
    // or after a lone zero ("0.125") or more than three digits ("1234.567"). Spaces never are.
    const head = body.slice(0, body.search(SEPARATORS));
    const isDecimal =
      (last === "." || last === ",") &&
      ((distinct.size > 1 && seps.filter((s) => s === last).length === 1) ||
        (seps.length === 1 && (tail.length !== 3 || head === "0" || head.length > 3)));
    if (isDecimal) {
      decimal = last;
      decimals = tail.length;
      const intPart = body.slice(0, lastIdx);
      group = intPart.match(SEPARATORS)?.[0] ?? "";
      digits = intPart.replace(SEPARATORS, "") + "." + tail;
    } else {
      if (distinct.size > 1) return null;
      group = last;
      decimal = last === "." ? "," : ".";
      digits = body.replace(SEPARATORS, "");
    }
  }

  const value = Number(digits) * (negative ? -1 : 1);
  if (!Number.isFinite(value)) return null;
  return { prefix, suffix, value, decimals, group, decimal, original: text };
}

/** `n` written the way `like` was written. */
export function formatLike(n: number, like: DisplayNumber): string {
  const fixed = Math.abs(n).toFixed(like.decimals);
  const [int, frac] = fixed.split(".");
  const grouped = like.group ? int.replace(/\B(?=(\d{3})+(?!\d))/g, like.group) : int;
  const sign = n < 0 && Number(fixed) !== 0 ? "-" : "";
  return `${like.prefix}${sign}${grouped}${frac != null ? like.decimal + frac : ""}${like.suffix}`;
}

/** A slower, still critically damped spring for numbers: they read better when they land softly. */
export const COUNT_UP_SPRING: SpringParams = { damping: 1, response: 0.6 };
/** Frames stop here; at this point the figure is within 0.2 % of its value. */
export const COUNT_UP_MS = 800;

/** Text to show `elapsedMs` into the count-up. The final frame is the original string. */
export function countUpText(target: DisplayNumber, elapsedMs: number): string {
  if (elapsedMs >= COUNT_UP_MS) return target.original;
  const p = Math.min(1, Math.max(0, springProgress(elapsedMs / 1000, COUNT_UP_SPRING)));
  return formatLike(target.value * p, target);
}
