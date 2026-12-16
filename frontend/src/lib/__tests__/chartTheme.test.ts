import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  axisLabel,
  CHART_COLORS,
  chartAxis,
  chartGrid,
  chartMargin,
  chartTooltip,
  chartValueAxis,
  SERIES_PALETTE,
  seriesColor,
  seriesMotion,
} from "@/lib/chartTheme";

describe("CHART_COLORS", () => {
  it("keeps heating orange and cooling cyan fixed on every page", () => {
    expect(CHART_COLORS.heating).toBe("#f97316");
    expect(CHART_COLORS.cooling).toBe("#00D4FF");
  });

  it("uses theme variables for driving and charging so light and dark follow globals.css", () => {
    expect(CHART_COLORS.driving).toBe("var(--iv-cyan)");
    expect(CHART_COLORS.charging).toBe("var(--iv-green)");
  });
});

describe("seriesColor", () => {
  it("walks the palette in order and wraps around", () => {
    expect(seriesColor(0)).toBe(SERIES_PALETTE[0]);
    expect(seriesColor(1)).toBe(SERIES_PALETTE[1]);
    expect(seriesColor(SERIES_PALETTE.length)).toBe(SERIES_PALETTE[0]);
    expect(seriesColor(SERIES_PALETTE.length + 2)).toBe(SERIES_PALETTE[2]);
  });

  it("clamps negative, fractional and non-finite indices", () => {
    expect(seriesColor(-3)).toBe(SERIES_PALETTE[0]);
    expect(seriesColor(1.9)).toBe(SERIES_PALETTE[1]);
    expect(seriesColor(Number.NaN)).toBe(SERIES_PALETTE[0]);
    expect(seriesColor(Number.POSITIVE_INFINITY)).toBe(SERIES_PALETTE[0]);
  });
});

describe("axisLabel", () => {
  it("puts the x title under the ticks, unrotated", () => {
    const l = axisLabel("Outside °C", "x");
    expect(l.value).toBe("Outside °C");
    expect(l.position).toBe("insideBottom");
    expect("angle" in l).toBe(false);
  });

  it("rotates the left y title -90° and the right one +90°", () => {
    expect(axisLabel("kWh", "y")).toMatchObject({ angle: -90, position: "insideLeft" });
    expect(axisLabel("km", "y-right")).toMatchObject({ angle: 90, position: "insideRight" });
  });
});

describe("chartMargin", () => {
  it("is tight by default and makes room for axis titles", () => {
    expect(chartMargin()).toEqual({ top: 8, right: 16, left: 0, bottom: 0 });
    expect(chartMargin({ yLabel: true, xLabel: true })).toEqual({ top: 8, right: 16, left: 8, bottom: 16 });
    expect(chartMargin({ rightAxis: true }).right).toBe(8);
  });
});

describe("seriesMotion", () => {
  it("turns series animation off when the user prefers reduced motion", () => {
    expect(seriesMotion(true)).toEqual({ isAnimationActive: false });
  });

  it("keeps a short ease-out draw otherwise", () => {
    expect(seriesMotion(false)).toMatchObject({ isAnimationActive: true, animationEasing: "ease-out" });
    expect(seriesMotion(false).animationDuration).toBeLessThanOrEqual(600);
  });
});

describe("shared props", () => {
  it("draws horizontal grid lines only", () => {
    expect(chartGrid.vertical).toBe(false);
  });

  it("uses tabular figures on ticks and in the tooltip", () => {
    // In `style`, not as a bare prop: Recharts spreads tick props onto <text> as attributes.
    expect(chartAxis.tick.style.fontVariantNumeric).toBe("tabular-nums");
    expect("fontVariantNumeric" in chartAxis.tick).toBe(false);
    expect(chartTooltip.contentStyle.fontVariantNumeric).toBe("tabular-nums");
  });

  it("value axis drops the axis line but keeps the tick style", () => {
    expect(chartValueAxis.axisLine).toBe(false);
    expect(chartValueAxis.tick).toBe(chartAxis.tick);
  });
});

describe("theme variables", () => {
  const root = resolve(__dirname, "../..");
  const css = readFileSync(resolve(root, "app/globals.css"), "utf8");
  const theme = readFileSync(resolve(root, "lib/chartTheme.ts"), "utf8");
  /** Body of the first `selector {…}` block (the theme blocks hold only declarations). */
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    return start < 0 ? "" : css.slice(start, css.indexOf("}", start));
  };

  it("every var(--…) the chart theme uses is defined in both the light and the dark theme", () => {
    const used = [...new Set([...theme.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]))];
    expect(used).toContain("--iv-text-muted");
    for (const name of used) {
      expect(block(":root"), `${name} missing in :root`).toContain(`${name}:`);
      expect(block(".dark"), `${name} missing in .dark`).toContain(`${name}:`);
    }
  });

  it("does not use --iv-muted, which is a Tailwind colour name and not a CSS variable", () => {
    expect(block(":root")).not.toContain("--iv-muted:");
    expect(theme).not.toContain("var(--iv-muted)");
  });
});
