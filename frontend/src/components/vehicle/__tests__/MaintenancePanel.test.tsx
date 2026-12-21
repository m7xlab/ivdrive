import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const getMaintenance = vi.fn();
const getOdometer = vi.fn();
const getStatistics = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    getMaintenance: (...a: unknown[]) => getMaintenance(...a),
    getOdometer: (...a: unknown[]) => getOdometer(...a),
    getStatistics: (...a: unknown[]) => getStatistics(...a),
  },
}));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: null }) }));

import { MaintenancePanel, MaintenanceView, type MaintenanceData } from "../MaintenancePanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// Synthetic figures only; local dates so the tests hold in every time zone.
const at = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h);
const NOW = at(2026, 12, 16, 12);

const odometerRows = Array.from({ length: 40 }, (_, i) => ({
  captured_at: new Date(NOW.getTime() - (39 - i) * 86_400_000).toISOString(),
  mileage_in_km: 20_000 + i * 40,
}));
const statsRows = Array.from({ length: 30 }, (_, i) => ({ period: `d${i}`, total_distance_km: 40 }));
const reportRow = {
  captured_at: at(2026, 12, 16, 8).toISOString(),
  mileage_in_km: 21_560,
  inspection_due_in_days: 100,
  inspection_due_in_km: null,
  oil_service_due_in_days: null,
  oil_service_due_in_km: null,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  getMaintenance.mockResolvedValue([reportRow]);
  // limit 1 is the "newest reading before the pace window" request; tracking began long ago.
  getOdometer.mockImplementation(async (_id: string, limit: number) => (limit === 1 ? [odometerRows[0]] : odometerRows));
  getStatistics.mockResolvedValue(statsRows);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  getMaintenance.mockReset();
  getOdometer.mockReset();
  getStatistics.mockReset();
});

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

const data = (over: Partial<MaintenanceData> = {}): MaintenanceData => ({
  report: reportRow,
  odometer: odometerRows.map((r) => ({ t: new Date(r.captured_at).getTime(), km: r.mileage_in_km })),
  pace: { kmPerDay: 40, days: 30, drivingDays: 30 },
  fetchedAt: NOW.getTime(),
  ...over,
});

const view = (d: MaintenanceData | null, loading = false) =>
  act(() => root.render(<MaintenanceView vehicleId="veh-1" data={d} loading={loading} />));

describe("MaintenanceView", () => {
  it("shows a loading placeholder, never the empty state, while loading", () => {
    view(null, true);
    expect(host.querySelector('[data-testid="maintenance-loading"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid="panel-skeleton"]').length).toBeGreaterThan(0);
    expect(host.textContent).not.toContain("No maintenance data");
  });

  it("has no daily table: the chart and the status only", () => {
    view(data());
    expect(host.querySelector("table")).toBeNull();
    expect(host.querySelector('[data-testid="maintenance-chart"] .recharts-responsive-container')).not.toBeNull();
    expect(host.querySelector('[data-testid="maintenance-status"]')).not.toBeNull();
  });

  it("links to Advanced statistics, Driving for the odometer history and forecast", () => {
    view(data());
    const link = host.querySelector<HTMLAnchorElement>('[data-testid="maintenance-driving-link"]');
    expect(link?.getAttribute("href")).toBe("/vehicles/veh-1/statistics/driving");
    expect(link?.textContent).toContain("Odometer history and forecast");
  });

  it("hides the unknown tiles and fills the row with the known ones", () => {
    view(data());
    const tiles = Array.from(host.querySelectorAll<HTMLElement>("[data-tile]"));
    expect(tiles.map((t) => t.dataset.tile)).toEqual(["odometer", "inspectionDays"]);
    tiles.forEach((t) => expect(t.className).toContain("col-span-6"));
    expect(host.textContent).not.toContain("—");
  });

  it("shows the inspection date and the projection at the recent pace", () => {
    view(data());
    expect(host.querySelector('[data-tile="inspectionDays"]')?.textContent).toContain("on 26 Mar 2027");
    const projection = host.querySelector('[data-testid="maintenance-projection"]')?.textContent ?? "";
    expect(projection).toContain("At your recent pace (~40 km/day) you'll have driven ~4,000 km by the inspection date (26 Mar 2027)");
  });

  it("says which limit comes first when there is a km limit", () => {
    view(data({ report: { ...reportRow, inspection_due_in_km: 2000 } }));
    const projection = host.querySelector('[data-testid="maintenance-projection"]')?.textContent ?? "";
    expect(projection).toContain("The inspection km limit comes first: around 4 Feb 2027, before the inspection date");
  });

  it("names the service in every sentence, so inspection and oil lines never read the same", () => {
    view(data({ report: { ...reportRow, inspection_due_in_km: 2000, oil_service_due_in_days: 100, oil_service_due_in_km: 2000 } }));
    const lines = Array.from(host.querySelectorAll('[data-testid="maintenance-projection"] p.text-iv-text')).map((p) => p.textContent);
    expect(lines).toHaveLength(4);
    expect(new Set(lines).size).toBe(4);
    expect(lines).toContain("The oil service km limit comes first: around 4 Feb 2027, before the oil service date.");
  });

  it("skips the projection when there is too little data", () => {
    view(data({ pace: null }));
    expect(host.querySelector('[data-testid="maintenance-projection"]')).toBeNull();
    expect(host.querySelector('[data-tile="inspectionDays"]')).not.toBeNull();
  });

  it("shows the empty state only when there is nothing at all", () => {
    view(data({ report: null, odometer: [] }));
    expect(host.textContent).toContain("No maintenance data yet");
  });
});

describe("MaintenancePanel fetching", () => {
  const mount = (client: QueryClient) =>
    act(() => root.render(<QueryClientProvider client={client}><MaintenancePanel vehicleId="veh-1" /></QueryClientProvider>));

  it("asks for the latest report only and the odometer for the chart window", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(client);
    expect(host.querySelector('[data-testid="maintenance-loading"]')).not.toBeNull();
    await flush();
    expect(getMaintenance).toHaveBeenCalledWith("veh-1", 1);
    expect(getOdometer.mock.calls[0][0]).toBe("veh-1");
    expect(new Date(getOdometer.mock.calls[0][2] as string)).toEqual(at(2026, 9, 18, 0));
    expect(getStatistics.mock.calls[0][1]).toBe("day");
    expect(host.querySelector('[data-testid="maintenance-chart"]')).not.toBeNull();
    // 40 days tracked, 40 km a day over the last 30 complete days.
    expect(host.querySelector('[data-testid="maintenance-projection"]')?.textContent).toContain("~40 km/day");
  });

  it("does not fetch again when the tab is opened again while the data is fresh", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(client);
    await flush();
    act(() => root.render(<QueryClientProvider client={client}><div /></QueryClientProvider>));
    mount(client);
    await flush();
    expect(getMaintenance).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="maintenance-loading"]')).toBeNull();
    expect(host.querySelector('[data-testid="maintenance-chart"]')).not.toBeNull();
  });

  it("does not count a polling gap as the start of tracking (the pace stays over 30 days)", async () => {
    // Readings before the window exist, but none in the 90-day answer until 10 days ago.
    getOdometer.mockImplementation(async (_id: string, limit: number) => (limit === 1 ? [{ captured_at: "2026-01-01T00:00:00Z", mileage_in_km: 15_000 }] : odometerRows.slice(-10)));
    getStatistics.mockResolvedValue(Array.from({ length: 9 }, () => ({ total_distance_km: 40 })));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(client);
    await flush();
    // 9 days x 40 km over 30 calendar days = 12 km/day, not 40.
    expect(host.querySelector('[data-testid="maintenance-projection"]')?.textContent).toContain("~12 km/day");
  });

  it("does not project from a short tracking history", async () => {
    getOdometer.mockImplementation(async (_id: string, limit: number) => (limit === 1 ? [] : odometerRows.slice(-4)));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(client);
    await flush();
    expect(host.querySelector('[data-testid="maintenance-chart"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="maintenance-projection"]')).toBeNull();
  });
});
