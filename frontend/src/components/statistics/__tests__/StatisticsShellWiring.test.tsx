import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// Every page is replaced by a stub that records the period the shell hands it.
const { seen, stub } = vi.hoisted(() => {
  const seen = new Map<string, { from: Date; to: Date }>();
  const stub = (name: string) => ({
    [name]: ({ dateRange }: { dateRange: { from: Date; to: Date } }) => {
      seen.set(name, dateRange);
      return <p>{name}</p>;
    },
  });
  return { seen, stub };
});
vi.mock("../CarOverviewDashboard", () => stub("CarOverviewDashboard"));
vi.mock("../TripsDashboard", () => stub("TripsDashboard"));
vi.mock("../MovementDashboard", () => stub("MovementDashboard"));
vi.mock("../DrivingDashboard", () => stub("DrivingDashboard"));
vi.mock("../ChargingDashboard", () => stub("ChargingDashboard"));
vi.mock("../BatterySoHDashboard", () => stub("BatterySoHDashboard"));
vi.mock("../ClimateDashboard", () => stub("ClimateDashboard"));
vi.mock("../EfficiencyDashboard", () => stub("EfficiencyDashboard"));
vi.mock("../IceTcoDashboard", () => stub("IceTcoDashboard"));
vi.mock("../PredictiveSocDashboard", () => stub("PredictiveSocDashboard"));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

import { StatisticsShell } from "../StatisticsShell";
import { VALID_TABS } from "@/lib/statisticsTabs";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE: Record<(typeof VALID_TABS)[number], string> = {
  "car-overview": "CarOverviewDashboard",
  trips: "TripsDashboard",
  movement: "MovementDashboard",
  driving: "DrivingDashboard",
  charging: "ChargingDashboard",
  "battery-soh": "BatterySoHDashboard",
  climate: "ClimateDashboard",
  efficiency: "EfficiencyDashboard",
  "ice-tco": "IceTcoDashboard",
  "predictive-soc": "PredictiveSocDashboard",
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  seen.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("StatisticsShell wiring", () => {
  it("hands every one of the ten pages the same period", async () => {
    const periods: Array<[number, number]> = [];
    for (const tab of VALID_TABS) {
      await act(async () => root.render(<StatisticsShell key={tab} vehicleId="v1" initialTab={tab} />));
      const got = seen.get(PAGE[tab]);
      expect(got, tab).toBeDefined();
      expect(host.textContent).toContain(PAGE[tab]);
      periods.push([got!.from.getTime(), got!.to.getTime()]);
    }
    expect(new Set(periods.map((p) => p.join("|"))).size).toBe(1);
  });
});
