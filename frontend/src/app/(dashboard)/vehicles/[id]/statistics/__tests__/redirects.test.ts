import { describe, expect, it, vi } from "vitest";

// next/navigation's redirect throws to stop rendering; record the target the same way.
class Redirect extends Error {
  constructor(public readonly target: string) {
    super(`redirect ${target}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    throw new Redirect(target);
  },
}));
vi.mock("@/components/statistics/StatisticsShell", () => ({ StatisticsShell: () => null }));

import StatisticsIndexPage from "../page";
import StatisticsTabPage from "../[tab]/page";

type Search = Record<string, string | string[] | undefined>;

async function redirectTarget(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (e) {
    if (e instanceof Redirect) return e.target;
    throw e;
  }
}

const period: Search = { from: "2025-12-20", to: "2026-12-20" };
const idx = (searchParams?: Search) =>
  redirectTarget(() => StatisticsIndexPage({ params: Promise.resolve({ id: "veh-test-1" }), searchParams: Promise.resolve(searchParams ?? {}) }));
const tab = (name: string, searchParams?: Search) =>
  redirectTarget(() =>
    StatisticsTabPage({ params: Promise.resolve({ id: "veh-test-1", tab: name }), searchParams: Promise.resolve(searchParams ?? {}) }),
  );

describe("statistics redirects keep the period", () => {
  it("the bare /statistics route forwards from/to to Car Overview", async () => {
    expect(await idx(period)).toBe("/vehicles/veh-test-1/statistics/car-overview?from=2025-12-20&to=2026-12-20");
  });

  it("the bare /statistics route without a period adds no query", async () => {
    expect(await idx()).toBe("/vehicles/veh-test-1/statistics/car-overview");
  });

  it("an alias tab forwards from/to to its canonical tab", async () => {
    expect(await tab("elevation", period)).toBe("/vehicles/veh-test-1/statistics/efficiency?from=2025-12-20&to=2026-12-20");
  });

  it("a page merged into another forwards from/to to the page that now holds it", async () => {
    expect(await tab("mileage", period)).toBe("/vehicles/veh-test-1/statistics/driving?from=2025-12-20&to=2026-12-20");
    expect(await tab("charging-curve-integrals", period)).toBe("/vehicles/veh-test-1/statistics/charging?from=2025-12-20&to=2026-12-20");
    expect(await tab("hvac-isolation")).toBe("/vehicles/veh-test-1/statistics/climate");
  });

  it("an unknown tab forwards from/to to the bare route", async () => {
    expect(await tab("no-such-tab", period)).toBe("/vehicles/veh-test-1/statistics?from=2025-12-20&to=2026-12-20");
  });

  it("only from/to travel", async () => {
    expect(await tab("ice-vs-ev", { ...period, other: "x" })).toBe("/vehicles/veh-test-1/statistics/ice-tco?from=2025-12-20&to=2026-12-20");
  });

  it("a known tab renders without redirecting", async () => {
    expect(await tab("movement", period)).toBeNull();
  });
});
