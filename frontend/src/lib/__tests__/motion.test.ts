import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

import { springEasing, springProgress, springSettleTime, UI_SPRING } from "@/lib/motion/spring";
import { COUNT_UP_MS, countUpText, formatLike, parseDisplayNumber } from "@/lib/motion/countUp";
import { indicatorStyle, measureTab, NO_INDICATOR, nextIndicator, sameBox } from "@/lib/motion/indicator";
import { allowsDecorativeMotion, exitDurationMs, readMotionPreference, REDUCED_FADE_MS } from "@/lib/motion/preference";

describe("spring", () => {
  it("starts at rest at 0 and settles on 1", () => {
    expect(springProgress(0, UI_SPRING)).toBe(0);
    expect(springProgress(-1, UI_SPRING)).toBe(0);
    expect(springProgress(2, UI_SPRING)).toBeCloseTo(1, 6);
  });

  it("critically damped never overshoots and only moves forward", () => {
    let prev = 0;
    for (let t = 0.005; t < 1; t += 0.005) {
      const p = springProgress(t, { damping: 1, response: 0.35 });
      expect(p).toBeGreaterThanOrEqual(prev);
      expect(p).toBeLessThanOrEqual(1);
      prev = p;
    }
  });

  it("matches the closed form 1 - (1 + wt)e^-wt at damping 1", () => {
    const w = (2 * Math.PI) / 0.35;
    const t = 0.1;
    expect(springProgress(t, UI_SPRING)).toBeCloseTo(1 - (1 + w * t) * Math.exp(-w * t), 10);
  });

  it("under-damped overshoots; over-damped is slower than critical", () => {
    const peak = Math.max(...Array.from({ length: 400 }, (_, i) => springProgress(i / 400, { damping: 0.5, response: 0.35 })));
    expect(peak).toBeGreaterThan(1.05);
    expect(springProgress(0.15, { damping: 2, response: 0.35 })).toBeLessThan(springProgress(0.15, UI_SPRING));
  });

  it("a lower response is snappier", () => {
    expect(springSettleTime({ damping: 1, response: 0.2 })).toBeLessThan(springSettleTime({ damping: 1, response: 0.5 }));
  });

  it("settle time is when it stays within epsilon of the target", () => {
    const t = springSettleTime(UI_SPRING);
    expect(Math.abs(1 - springProgress(t, UI_SPRING))).toBeLessThanOrEqual(0.002);
    expect(Math.abs(1 - springProgress(t - 0.01, UI_SPRING))).toBeGreaterThan(0.002);
  });

  it("zero response degenerates to an instant jump", () => {
    expect(springProgress(0.01, { damping: 1, response: 0 })).toBe(1);
  });

  it("springEasing samples the curve into a CSS linear() that ends exactly at 1", () => {
    const { easing, durationMs } = springEasing(UI_SPRING, 4);
    expect(easing).toMatch(/^linear\(0, [\d.]+, [\d.]+, [\d.]+, 1\)$/);
    expect(durationMs).toBe(Math.round(springSettleTime(UI_SPRING) * 1000));
  });

  it("globals.css carries exactly the spring the code describes", () => {
    const css = readFileSync(resolve(__dirname, "../../app/globals.css"), "utf8");
    const { easing, durationMs } = springEasing();
    expect(css).toContain(`--iv-spring: ${easing};`);
    expect(css).toContain(`--iv-spring-ms: ${durationMs}ms;`);
  });
});

describe("count-up", () => {
  it.each([
    ["1,234", 1234, 0, ",", "."],
    ["1,234.56", 1234.56, 2, ",", "."],
    ["1.234,5", 1234.5, 1, ".", ","],
    ["1 234", 1234, 0, " ", "."],
    ["12.5", 12.5, 1, "", "."],
    ["0,25", 0.25, 2, "", ","],
    ["0.125", 0.125, 3, "", "."],
    ["1234.567", 1234.567, 3, "", "."],
    ["-3.2", -3.2, 1, "", "."],
    ["87", 87, 0, "", "."],
  ])("parses %s", (text, value, decimals, group, decimal) => {
    const p = parseDisplayNumber(text)!;
    expect(p.value).toBeCloseTo(value, 6);
    expect(p.decimals).toBe(decimals);
    expect(p.group).toBe(group);
    expect(p.decimal).toBe(decimal);
    expect(formatLike(p.value, p)).toBe(text);
  });

  it("keeps a prefix and suffix", () => {
    const p = parseDisplayNumber("€12.40 /kWh")!;
    expect(p.prefix).toBe("€");
    expect(p.suffix).toBe(" /kWh");
    expect(formatLike(6.2, p)).toBe("€6.20 /kWh");
  });

  it.each(["2024-05-01", "12:30", "1h 20m", "A3", "—", "n/a", ""])("leaves %s alone", (text) => {
    expect(parseDisplayNumber(text)).toBeNull();
  });

  it("writes intermediate values the same way and ends on the original text", () => {
    const p = parseDisplayNumber("12,345.6 km")!;
    expect(countUpText(p, 0)).toBe("0.0 km");
    const mid = countUpText(p, COUNT_UP_MS / 4);
    expect(mid).toMatch(/^\d{1,2},?\d{0,3}\.\d km$/);
    expect(countUpText(p, COUNT_UP_MS)).toBe("12,345.6 km");
    expect(countUpText(p, COUNT_UP_MS * 3)).toBe("12,345.6 km");
  });

  it("never shows -0", () => {
    const p = parseDisplayNumber("-4.0")!;
    expect(formatLike(-0.01, p)).toBe("0.0");
  });

  it("only rises (critically damped)", () => {
    const p = parseDisplayNumber("1000")!;
    let prev = -1;
    for (let t = 0; t <= COUNT_UP_MS; t += 16) {
      const v = Number(countUpText(p, t));
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe("tab indicator maths", () => {
  const tab = (x: number, w: number) => ({ offsetLeft: x, offsetTop: 4, offsetWidth: w, offsetHeight: 32 });

  it("measures layout boxes and ignores hidden or missing tabs", () => {
    expect(measureTab(tab(10, 80))).toEqual({ x: 10, y: 4, width: 80, height: 32 });
    expect(measureTab(tab(10, 0))).toBeNull();
    expect(measureTab(null)).toBeNull();
  });

  it("places instantly the first time, then slides", () => {
    const first = nextIndicator(NO_INDICATOR, measureTab(tab(0, 80)));
    expect(first.animate).toBe(false);
    const second = nextIndicator(first, measureTab(tab(90, 120)));
    expect(second).toEqual({ box: { x: 90, y: 4, width: 120, height: 32 }, animate: true });
  });

  it("disappears without sliding and reappears in place", () => {
    const shown = nextIndicator(NO_INDICATOR, measureTab(tab(0, 80)));
    const gone = nextIndicator(shown, null);
    expect(gone).toEqual({ box: null, animate: false });
    expect(nextIndicator(gone, measureTab(tab(200, 80))).animate).toBe(false);
  });

  it("returns the same state when nothing moved (no style write)", () => {
    const s = nextIndicator(NO_INDICATOR, measureTab(tab(0, 80)));
    expect(nextIndicator(s, measureTab(tab(0, 80)))).toBe(s);
    expect(sameBox(null, null)).toBe(true);
  });

  it("styles with a transform, never left/top", () => {
    const style = indicatorStyle({ box: { x: 90, y: 4, width: 120, height: 32 }, animate: true });
    expect(style).toEqual({ opacity: 1, width: "120px", height: "32px", transform: "translate3d(90px, 4px, 0)" });
    expect(indicatorStyle(NO_INDICATOR).opacity).toBe(0);
  });

  it("hiding touches only the opacity, so the pill fades out in place (review of #280)", () => {
    expect(indicatorStyle(NO_INDICATOR)).toEqual({ opacity: 0 });
  });
});

describe("reduced-motion switch", () => {
  const mm = (reduce: boolean) => (q: string) => ({ matches: q.includes("reduce") ? reduce : !reduce });

  it("reads the OS preference; unknown without matchMedia", () => {
    expect(readMotionPreference(mm(false))).toBe("full");
    expect(readMotionPreference(mm(true))).toBe("reduce");
    expect(readMotionPreference(undefined)).toBe("unknown");
  });

  it("exits: full length, a short cross-fade, or at once", () => {
    expect(exitDurationMs("full", 160)).toBe(160);
    expect(exitDurationMs("reduce", 160)).toBe(REDUCED_FADE_MS);
    expect(exitDurationMs("reduce", 80)).toBe(80);
    expect(exitDurationMs("unknown", 160)).toBe(0);
  });

  it("decorative motion (count-ups) only with full motion", () => {
    expect(allowsDecorativeMotion("full")).toBe(true);
    expect(allowsDecorativeMotion("reduce")).toBe(false);
    expect(allowsDecorativeMotion("unknown")).toBe(false);
  });
});
