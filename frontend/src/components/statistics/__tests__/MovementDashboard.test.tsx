import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

// Synthetic positions and names only (public repo).
const getTimeBudget = vi.fn();
const getVisitedLocations = vi.fn();
const getTopPlaces = vi.fn();
const fitBounds = vi.fn();
const invalidateSize = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    getTimeBudget: (...a: unknown[]) => getTimeBudget(...a),
    getVisitedLocations: (...a: unknown[]) => getVisitedLocations(...a),
    getTopPlaces: (...a: unknown[]) => getTopPlaces(...a),
    getGeofences: async () => [],
    coordKey: (lat: number, lon: number) => `${lat.toFixed(5)},${lon.toFixed(5)}`,
    peekReverseGeocode: () => null,
    reverseGeocode: async () => ({ display_name: "Sample Street 1, Testville" }),
  },
}));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
vi.mock("leaflet/dist/leaflet.css", () => ({}));
const map = { fitBounds, invalidateSize };
vi.mock("react-leaflet", () => ({
  MapContainer: ({ children }: { children: ReactNode }) => <div data-testid="map">{children}</div>,
  TileLayer: () => null,
  ZoomControl: () => null,
  Popup: ({ children }: { children: ReactNode }) => <div data-testid="popup">{children}</div>,
  useMap: () => map,
  CircleMarker: ({ radius, children }: { radius: number; children?: ReactNode }) => (
    <div data-testid={children ? "stay-marker" : "trail-marker"} data-radius={String(radius)}>{children}</div>
  ),
}));

import { MovementDashboard } from "../MovementDashboard";
import { STAY_RADIUS_MAX, STAY_RADIUS_MIN } from "@/lib/movementPlaces";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const HOUR = 3600;
const budget = {
  driving_seconds: 8.5 * HOUR,
  charging_seconds: 1.4 * HOUR,
  ignition_seconds: 15 * 60,
  offline_seconds: 0,
  total_seconds: 8.5 * HOUR + 1.4 * HOUR + 15 * 60,
  window_seconds: 7 * 24 * HOUR,
};

/** Two polls ten minutes apart at one spot make one stay. */
function stayAt(lat: number, lon: number, startIso: string) {
  const t0 = new Date(startIso).getTime();
  return [0, 5, 10].map((m) => ({ latitude: lat, longitude: lon, timestamp: new Date(t0 + m * 60_000).toISOString(), source: "parked" }));
}

const week1 = [
  ...stayAt(10.0, 20.0, "2026-12-14T08:00:00Z"),
  ...stayAt(10.0, 20.0, "2026-12-14T18:00:00Z"),
  ...stayAt(10.03, 20.04, "2026-12-15T09:00:00Z"),
  // A far position while driving (no stay there): not part of the frame.
  { latitude: 11.5, longitude: 22.5, timestamp: "2026-12-15T12:00:00Z", source: "driving" },
];
const week2 = [...stayAt(10.2, 20.2, "2026-12-07T08:00:00Z"), ...stayAt(10.25, 20.3, "2026-12-08T08:00:00Z")];

beforeEach(() => {
  getTimeBudget.mockReset().mockResolvedValue(budget);
  getVisitedLocations.mockReset().mockResolvedValue(week1);
  getTopPlaces.mockReset().mockResolvedValue([
    { geofence_id: null, place_name: "Testville, Exampleland", latitude: 10.0, longitude: 20.0, total_seconds: 20 * HOUR, stay_count: 4 },
    { geofence_id: null, place_name: "Testville, Exampleland", latitude: 10.03, longitude: 20.0, total_seconds: 2 * HOUR, stay_count: 1 },
    { geofence_id: null, place_name: null, latitude: 10.111111, longitude: 20.222222, total_seconds: HOUR, stay_count: 2 },
  ]);
  fitBounds.mockClear();
  invalidateSize.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const RANGE = { from: new Date("2026-12-14T00:00:00Z"), to: new Date("2026-12-20T23:59:59Z") };

async function render(range = RANGE) {
  await act(async () => {
    root.render(<MovementDashboard vehicleId="veh-test" dateRange={range} />);
  });
  // The map's dynamic import and the fetches settle over a few ticks.
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const count = (text: string, scope: ParentNode = host) =>
  (scope.textContent ?? "").split(text).length - 1;

describe("MovementDashboard layout", { timeout: 30_000 }, () => {
  it("lays the three time-budget figures out in three columns and shows each value once", async () => {
    await render();
    const figures = host.querySelector('[data-testid="budget-figures"]') as HTMLElement;
    expect(figures.className).toMatch(/\bgrid-cols-12\b/);
    const cells = [...figures.querySelectorAll<HTMLElement>('[data-testid="budget-figure"]')];
    expect(cells).toHaveLength(3);
    for (const c of cells) expect(c.className).toMatch(/\bxl:col-span-4\b/); // thirds: the row is full
    expect(host.querySelectorAll('[data-testid="budget-bar"] > div')).toHaveLength(3);

    const panel = figures.closest("section") as HTMLElement;
    expect(count("8.5 hr", panel)).toBe(1);
    expect(count("1.4 hr", panel)).toBe(1);
    expect(count("15 min", panel)).toBe(1);
    expect(panel.textContent).not.toMatch(/total/i);
    expect(panel.textContent).not.toMatch(/in the period/);
    expect(host.querySelector('[data-testid="active-time-line"]')?.textContent).toBe("10.2 hr active");
    // The floating "Selected period" heading is gone.
    expect(host.textContent).not.toMatch(/selected period/i);
  });

  it("follows the visible buckets: Offline makes four quarters, a period without ignition two halves", async () => {
    getTimeBudget.mockResolvedValue({ ...budget, offline_seconds: 2 * HOUR, total_seconds: budget.total_seconds + 2 * HOUR });
    await render();
    let cells = [...host.querySelectorAll<HTMLElement>('[data-testid="budget-figure"]')];
    expect(cells.map((c) => c.textContent?.split(/\d/)[0])).toEqual(["Driving", "Charging", "Ignition", "Offline"]);
    for (const c of cells) expect(c.className).toMatch(/\bxl:col-span-3\b/);
    expect(host.querySelectorAll('[data-testid="budget-bar"] > div')).toHaveLength(4);

    act(() => root.unmount());
    root = createRoot(host);
    getTimeBudget.mockResolvedValue({ ...budget, ignition_seconds: 0, total_seconds: budget.total_seconds - 15 * 60 });
    await render();
    cells = [...host.querySelectorAll<HTMLElement>('[data-testid="budget-figure"]')];
    expect(cells).toHaveLength(2);
    for (const c of cells) expect(c.className).toMatch(/\bxl:col-span-6\b/);
    expect(host.querySelectorAll('[data-testid="budget-bar"] > div')).toHaveLength(2);
  });

  it("a quiet period shows the empty line and no active-time badge (review of #287)", async () => {
    for (const quiet of [
      { ...budget, driving_seconds: 0, charging_seconds: 0, ignition_seconds: 40, total_seconds: 40 },
      { ...budget, driving_seconds: 0, charging_seconds: 0, ignition_seconds: 0, total_seconds: 0 },
    ]) {
      act(() => root.unmount());
      root = createRoot(host);
      getTimeBudget.mockResolvedValue(quiet);
      await render();
      expect(host.textContent).toContain("No driving, charging or ignition time in this period.");
      expect(host.querySelector('[data-testid="active-time-line"]')).toBeNull();
    }
  });

  it("a failed or empty time-budget load says so, never 'no time' (review of #287)", async () => {
    for (const load of [() => Promise.reject(new Error("offline")), () => Promise.resolve(null)]) {
      act(() => root.unmount());
      root = createRoot(host);
      getTimeBudget.mockImplementation(load);
      await render();
      expect(host.querySelector('[data-testid="budget-unavailable"]')?.textContent).toBe("The time budget could not be loaded for this period.");
      expect(host.textContent).not.toContain("No driving, charging or ignition time");
      expect(host.querySelector('[data-testid="active-time-line"]')).toBeNull();
    }
  });

  it("a failed load on a period change drops the previous period's figures (review of #287)", async () => {
    await render();
    expect(host.querySelectorAll('[data-testid="budget-figure"]')).toHaveLength(3);
    getTimeBudget.mockRejectedValue(new Error("offline"));
    await render({ from: new Date("2026-12-07T00:00:00Z"), to: new Date("2026-12-13T23:59:59Z") });
    expect(host.querySelectorAll('[data-testid="budget-figure"]')).toHaveLength(0);
    expect(host.querySelector('[data-testid="budget-unavailable"]')).not.toBeNull();
  });

  it("a slower response for a period already left writes nothing (review of #287)", async () => {
    // The first period's request settles last, once as a failure and once as a success.
    for (const settleOld of ["reject", "resolve"] as const) {
      act(() => root.unmount());
      root = createRoot(host);
      let settle!: { resolve: (v: unknown) => void; reject: (e: unknown) => void };
      getTimeBudget.mockImplementationOnce(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
      getTimeBudget.mockResolvedValueOnce(budget);
      await render();
      await render({ from: new Date("2026-12-07T00:00:00Z"), to: new Date("2026-12-13T23:59:59Z") });
      expect(host.querySelectorAll('[data-testid="budget-figure"]')).toHaveLength(3);

      await act(async () => {
        if (settleOld === "reject") settle.reject(new Error("aborted"));
        else settle.resolve({ ...budget, offline_seconds: 2 * HOUR, total_seconds: budget.total_seconds + 2 * HOUR });
      });
      for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(host.querySelectorAll('[data-testid="budget-figure"]')).toHaveLength(3);
      expect(host.querySelector('[data-testid="budget-unavailable"]')).toBeNull();
      expect(host.querySelector('[data-testid="active-time-line"]')?.textContent).toBe("10.2 hr active");
    }
  });

  it("lists places by name, coordinates only for an unnamed one, a duplicate by distance, and '1 stay'", async () => {
    await render();
    const list = host.querySelector('[data-testid="top-places"]') as HTMLElement;
    const rows = [...list.querySelectorAll("li")];
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelector('[data-testid="place-detail"]')).toBeNull();
    expect(rows[0].textContent).toContain("4 stays");
    expect(rows[1].querySelector('[data-testid="place-detail"]')?.textContent).toBe("3.3 km from the first");
    expect(rows[1].textContent).toContain("1 stay");
    expect(rows[1].textContent).not.toContain("1 stays");
    expect(rows[2].textContent).toContain("Unnamed place");
    expect(rows[2].querySelector('[data-testid="place-detail"]')?.textContent).toBe("10.11111, 20.22222");
    expect(rows[0].textContent).not.toMatch(/\d+\.\d{5}/);
  });

  it("fits the map to the period's stays, refits when the period changes, and sizes markers by visits", async () => {
    await render();
    expect(fitBounds).toHaveBeenCalled();
    expect(fitBounds.mock.calls.at(-1)![0]).toEqual([[10, 20], [10.03, 20.04]]);
    expect(invalidateSize).toHaveBeenCalled();

    const markers = [...host.querySelectorAll('[data-testid="stay-marker"]')];
    expect(markers).toHaveLength(2); // two stays at home make one marker, not two overlapping circles
    const radii = markers.map((m) => Number(m.getAttribute("data-radius")));
    for (const r of radii) {
      expect(r).toBeGreaterThanOrEqual(STAY_RADIUS_MIN);
      expect(r).toBeLessThanOrEqual(STAY_RADIUS_MAX);
    }
    expect(radii[0]).toBeGreaterThan(radii[1]);
    expect(markers[0].textContent).toContain("2 stays");

    // The map stays mounted across a period change; the child refits it to the new points.
    getVisitedLocations.mockResolvedValue(week2);
    await render({ from: new Date("2026-12-07T00:00:00Z"), to: new Date("2026-12-13T23:59:59Z") });
    expect(fitBounds.mock.calls.at(-1)![0]).toEqual([[10.2, 20.2], [10.25, 20.3]]);
  });
});
