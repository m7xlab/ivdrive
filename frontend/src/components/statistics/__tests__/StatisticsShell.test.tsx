import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

// The router: `replace` records the URL and, like Next, the new search params become what
// useSearchParams returns on the next render.
let currentSearch = "";
const replace = vi.fn((url: string) => {
  currentSearch = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(currentSearch),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// The picker: one button per range the test picks.
vi.mock("@/components/ui/DateRangePicker", () => ({
  DateRangePicker: ({ onChange }: { onChange: (r: { from: Date; to: Date }) => void }) => (
    <button
      type="button"
      data-testid="pick-year"
      onClick={() => onChange({ from: new Date(2025, 11, 20), to: new Date(2026, 11, 20, 23, 59, 59, 999) })}
    >
      pick
    </button>
  ),
}));

// Every dashboard is a stub that prints the range it was given.
function stub(name: string) {
  return {
    [name]: ({ dateRange }: { dateRange: { from: Date; to: Date } }) => {
      const f = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      return <p data-testid="range">{`${f(dateRange.from)}..${f(dateRange.to)}`}</p>;
    },
  };
}
vi.mock("../CarOverviewDashboard", () => stub("CarOverviewDashboard"));
vi.mock("../TripsDashboard", () => stub("TripsDashboard"));
vi.mock("../MovementDashboard", () => stub("MovementDashboard"));
vi.mock("../DrivingStatisticsDashboard", () => stub("DrivingStatisticsDashboard"));
vi.mock("../ChargingStatisticsDashboard", () => stub("ChargingStatisticsDashboard"));
vi.mock("../MileageKMDashboard", () => stub("MileageKMDashboard"));
vi.mock("../ChargingCurveDashboard", () => stub("ChargingCurveDashboard"));
vi.mock("../HVACIsolationDashboard", () => stub("HVACIsolationDashboard"));
vi.mock("../ClimatePenaltyDashboard", () => stub("ClimatePenaltyDashboard"));
vi.mock("../ChargingCurveIntegralsDashboard", () => stub("ChargingCurveIntegralsDashboard"));
vi.mock("../ElevationPenaltyDashboard", () => stub("ElevationPenaltyDashboard"));
vi.mock("../SpeedTempMatrixDashboard", () => stub("SpeedTempMatrixDashboard"));
vi.mock("../BatterySoHDashboard", () => stub("BatterySoHDashboard"));
vi.mock("../IceTcoDashboard", () => stub("IceTcoDashboard"));
vi.mock("../RouteEfficiencyDashboard", () => stub("RouteEfficiencyDashboard"));
vi.mock("../PredictiveSocDashboard", () => stub("PredictiveSocDashboard"));

import { StatisticsShell } from "../StatisticsShell";
import { periodStorageKey } from "@/lib/statsPeriod";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VEHICLE = "veh-test-1";
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 20, 12, 0));
  currentSearch = "";
  replace.mockClear();
  window.sessionStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function render(tab: string) {
  act(() => root.render(<StatisticsShell vehicleId={VEHICLE} initialTab={tab} />));
}
function remount(tab: string) {
  act(() => root.unmount());
  root = createRoot(host);
  render(tab);
}
const shownRange = () => host.querySelector('[data-testid="range"]')?.textContent;
function clickTab(id: string) {
  const btn = host.querySelector<HTMLButtonElement>(`[data-tab-key="${id}"]`);
  expect(btn).not.toBeNull();
  act(() => btn!.click());
}
const lastUrl = () => replace.mock.calls.at(-1)?.[0];

describe("StatisticsShell period", { timeout: 30_000 }, () => {
  it("switching tabs keeps the URL range in the replaced URL", () => {
    currentSearch = "from=2025-12-20&to=2026-12-20";
    render("car-overview");
    expect(shownRange()).toBe("2025-12-20..2026-12-20");

    clickTab("movement");
    expect(lastUrl()).toBe(`/vehicles/${VEHICLE}/statistics/movement?from=2025-12-20&to=2026-12-20`);

    // The route change remounts the shell on the new tab; it opens on the same period.
    remount("movement");
    expect(shownRange()).toBe("2025-12-20..2026-12-20");
  });

  it("a picked period goes into the URL and storage and survives a tab switch", () => {
    render("car-overview");
    expect(shownRange()).toBe("2026-12-13..2026-12-20"); // default: last 7 days

    act(() => host.querySelector<HTMLButtonElement>('[data-testid="pick-year"]')!.click());
    expect(lastUrl()).toBe(`/vehicles/${VEHICLE}/statistics/car-overview?from=2025-12-20&to=2026-12-20`);
    expect(JSON.parse(window.sessionStorage.getItem(periodStorageKey(VEHICLE))!)).toEqual({
      from: "2025-12-20",
      to: "2026-12-20",
    });
    expect(shownRange()).toBe("2025-12-20..2026-12-20");

    clickTab("driving-stats");
    expect(lastUrl()).toBe(`/vehicles/${VEHICLE}/statistics/driving-stats?from=2025-12-20&to=2026-12-20`);
  });

  it("opening Advanced again without a query restores the stored period", () => {
    window.sessionStorage.setItem(periodStorageKey(VEHICLE), JSON.stringify({ from: "2026-11-01", to: "2026-11-30" }));
    render("car-overview");
    expect(shownRange()).toBe("2026-11-01..2026-11-30");

    clickTab("trips");
    expect(lastUrl()).toBe(`/vehicles/${VEHICLE}/statistics/trips?from=2026-11-01&to=2026-11-30`);
  });

  it("the URL range beats the stored one, and is remembered", () => {
    window.sessionStorage.setItem(periodStorageKey(VEHICLE), JSON.stringify({ from: "2026-11-01", to: "2026-11-30" }));
    currentSearch = "from=2026-06-01&to=2026-06-30";
    render("mileage");
    expect(shownRange()).toBe("2026-06-01..2026-06-30");
    expect(JSON.parse(window.sessionStorage.getItem(periodStorageKey(VEHICLE))!)).toEqual({
      from: "2026-06-01",
      to: "2026-06-30",
    });
  });

  it("a period is per vehicle", () => {
    window.sessionStorage.setItem(periodStorageKey("veh-other"), JSON.stringify({ from: "2026-11-01", to: "2026-11-30" }));
    render("car-overview");
    expect(shownRange()).toBe("2026-12-13..2026-12-20");
  });

  it("an unchosen default does not travel or get remembered, so it stays the last 7 days", () => {
    render("car-overview");
    expect(shownRange()).toBe("2026-12-13..2026-12-20");

    clickTab("movement");
    expect(lastUrl()).toBe(`/vehicles/${VEHICLE}/statistics/movement`);
    expect(window.sessionStorage.getItem(periodStorageKey(VEHICLE))).toBeNull();

    // Days later, back through the Advanced button: a fresh last 7 days, not the frozen old week.
    vi.setSystemTime(new Date(2026, 11, 24, 9, 0));
    remount("movement");
    expect(shownRange()).toBe("2026-12-17..2026-12-24");
  });

  it("an invalid URL range falls back to the default and is dropped on the next tab switch", () => {
    currentSearch = "from=2026-12-20&to=2026-12-01";
    render("car-overview");
    expect(shownRange()).toBe("2026-12-13..2026-12-20");
    clickTab("trips");
    expect(lastUrl()).toBe(`/vehicles/${VEHICLE}/statistics/trips`);
  });

  it("an invalid URL range falls back to the default", () => {
    currentSearch = "from=2026-12-20&to=2026-12-01";
    render("car-overview");
    expect(shownRange()).toBe("2026-12-13..2026-12-20");
  });

  it("follows back/forward: a new URL range while mounted replaces the shown one", () => {
    currentSearch = "from=2026-06-01&to=2026-06-30";
    render("car-overview");
    currentSearch = "from=2026-01-01&to=2026-01-31";
    render("car-overview");
    expect(shownRange()).toBe("2026-01-01..2026-01-31");
  });
});
