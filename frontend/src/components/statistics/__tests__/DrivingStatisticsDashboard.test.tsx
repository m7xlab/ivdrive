import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const getStatistics = vi.fn();

vi.mock("@/lib/api", () => ({ api: { getStatistics: (...a: unknown[]) => getStatistics(...a) } }));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: null }) }));

import { DrivingStatisticsDashboard } from "../DrivingStatisticsDashboard";
import { chartAxis, chartValueAxis } from "@/lib/chartTheme";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let host: HTMLDivElement;
let root: Root;
const range = { from: new Date(2026, 11, 9), to: new Date(2026, 11, 12, 23, 59, 59) };
const row = (day: string, km: number, kwh: number | null, drives = 2) => ({
  period: `${day}T00:00:00`, drives_count: drives, total_distance_km: km, time_driven_seconds: 3600,
  median_distance_km: null, charging_sessions_count: 0, total_energy_kwh: 0, total_kwh_consumed: kwh, time_charging_seconds: 0,
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  getStatistics.mockReset();
});

describe("Driving Stats", () => {
  it("unknown energy on the latest day reads '— no data' on the card and in the table, never blank or 0", async () => {
    // newest first, as the API sends it
    getStatistics.mockResolvedValue([row("2026-12-12", 52, null), row("2026-12-10", 35, null), row("2026-12-09", 30, 5.22)]);
    act(() => root.render(<DrivingStatisticsDashboard vehicleId="v1" dateRange={range} />));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

    const cards = [...host.querySelectorAll('[data-testid="stat-card"]')];
    const energy = cards.find((c) => c.textContent?.includes("Energy Used"));
    expect(energy?.textContent).toContain("no data");
    expect(energy?.textContent).not.toContain("0.00 kWh");

    const rows = [...host.querySelectorAll("tbody tr")].map((r) => r.textContent ?? "");
    expect(rows.find((r) => r.includes("December 10"))).toContain("— no data");
    expect(rows.find((r) => r.includes("December 9"))).toContain("5.22 kWh");

    // the daily chart sits above the history table, with its metric toggle
    expect(host.textContent).toContain("Per day");
    expect(host.querySelector('button[aria-pressed="true"]')?.textContent).toBe("Distance");
    expect(host.querySelector(".recharts-responsive-container")).not.toBeNull();
  });
});

describe("chart axis theme", () => {
  it("carries no axis-type keys, so spreading it can never turn a time axis back into a category axis", () => {
    for (const theme of [chartAxis, chartValueAxis]) {
      for (const key of ["type", "scale", "domain", "dataKey", "tickFormatter"]) {
        expect(Object.keys(theme)).not.toContain(key);
      }
    }
  });
});
