import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const getTripsAnalytics = vi.fn();
const getPositions = vi.fn();
const fitBounds = vi.fn();
const flyTo = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    getTripsAnalytics: (...a: unknown[]) => getTripsAnalytics(...a),
    getPositions: (...a: unknown[]) => getPositions(...a),
    coordKey: (lat: number, lon: number) => `${lat},${lon}`,
    peekReverseGeocode: () => "Somewhere",
    reverseGeocode: async () => "Somewhere",
  },
}));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));
vi.mock("@/lib/locale", () => ({
  useLocale: () => ({
    formatDistance: (v: number) => `${v} km`,
    formatConsumption: (v: number) => `${v}`,
    consumptionLabel: "kWh/100 km",
    kwhPer100ToDisplay: (v: number) => v,
  }),
}));
vi.mock("leaflet/dist/leaflet.css", () => ({}));
vi.mock("../TripElevationCard", () => ({ TripElevationCard: () => null }));
// The summary cards count up on their own animation frames; only the map's frames are under test.
vi.mock("@/components/ui/StatCard", () => ({
  StatGrid: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  StatCard: () => null,
}));

// Leaflet does not run in jsdom: each layer renders a div that records its props.
vi.mock("react-leaflet", () => ({
  MapContainer: ({ children }: { children: ReactNode }) => <div data-testid="map">{children}</div>,
  TileLayer: () => null,
  useMap: () => ({ fitBounds, flyTo }),
  Polyline: ({ positions, pathOptions }: { positions: [number, number][]; pathOptions: Record<string, unknown> }) => (
    <div
      data-testid="polyline"
      data-positions={JSON.stringify(positions)}
      data-color={String(pathOptions.color)}
      data-weight={String(pathOptions.weight)}
      data-opacity={String(pathOptions.opacity)}
      data-dash={pathOptions.dashArray ? String(pathOptions.dashArray) : ""}
    />
  ),
  CircleMarker: ({ center, radius, pathOptions }: { center: [number, number]; radius: number; pathOptions: Record<string, unknown> }) => (
    <div data-testid="marker" data-center={JSON.stringify(center)} data-radius={String(radius)} data-fill={String(pathOptions.fillOpacity)} />
  ),
}));

import { TripsDashboard } from "../TripsDashboard";
import { PLAYBACK_MS } from "@/lib/tripPlayback";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Synthetic coordinates, not anyone's places.
const S1: [number, number] = [10, 20];
const E1: [number, number] = [10.5, 20.5];
const S2: [number, number] = [11, 21];
const E2: [number, number] = [11.4, 21.4];
const HOME: [number, number] = [12, 22];

const trip = (id: number, day: number, s: [number, number], e: [number, number]) => ({
  trip_id: id,
  start_time: `2026-12-${String(day).padStart(2, "0")}T08:00:00Z`,
  end_time: `2026-12-${String(day).padStart(2, "0")}T09:00:00Z`,
  start_latitude: s[0],
  start_longitude: s[1],
  destination_latitude: e[0],
  destination_longitude: e[1],
  distance_km: 12,
  duration_minutes: 60,
  average_speed_kmh: 12,
  kwh_used: 2,
  efficiency_kwh_100km: 16,
});

// Newest first, as the API sends it. Trip 3 ends where it started.
const TRIPS = [trip(3, 12, HOME, HOME), trip(2, 11, S2, E2), trip(1, 10, S1, E1)];
const range = { from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-31T23:59:59Z") };

/** requestAnimationFrame under test control. */
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
const cancelled: number[] = [];
function runFrame(now: number) {
  const pending = [...frames.entries()];
  frames.clear();
  for (const [, cb] of pending) cb(now);
}

function stubMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: reduce && q.includes("reduce"),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  frames = new Map();
  nextFrame = 1;
  cancelled.length = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelled.push(id);
    frames.delete(id);
  });
  getTripsAnalytics.mockResolvedValue(TRIPS);
  getPositions.mockResolvedValue([]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  getTripsAnalytics.mockReset();
  getPositions.mockReset();
  fitBounds.mockReset();
  flyTo.mockReset();
});

async function mount() {
  act(() => root.render(<TripsDashboard vehicleId="v1" dateRange={range} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

const lines = () => [...host.querySelectorAll<HTMLElement>('[data-testid="polyline"]')];
const markers = () => [...host.querySelectorAll<HTMLElement>('[data-testid="marker"]')];
const activeLine = () => lines().find((l) => l.dataset.color === "#00f3ff");
const positionsOf = (el: HTMLElement | undefined) => JSON.parse(el?.dataset.positions ?? "[]") as [number, number][];
const select = (id: number) =>
  act(() => (host.querySelector(`[aria-label="Trip ${id}"]`) as HTMLElement).click());
const replayButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Replay trip"]');

describe("Trips map", () => {
  it("draws every trip with known, distinct ends as a dashed direct line; a round trip is only marked", async () => {
    stubMotion(false);
    await mount();

    const drawn = lines();
    expect(drawn).toHaveLength(2);
    for (const l of drawn) expect(l.dataset.dash).not.toBe("");
    expect(drawn.map(positionsOf)).toEqual(expect.arrayContaining([[S1, E1], [S2, E2]]));
    // hollow start and filled end on each direct line, plus the round trip's two markers
    const home = markers().filter((m) => m.dataset.center === JSON.stringify(HOME));
    expect(home).toHaveLength(2);
    for (const m of markers()) expect(Number(m.dataset.radius)).toBeLessThanOrEqual(4);
    expect(host.querySelector('[data-testid="trip-map-legend"]')?.textContent).toContain("Direct line, not the road");
  });

  it("a trip with positions during it is drawn solid through them", async () => {
    stubMotion(false);
    getPositions.mockResolvedValue([{ captured_at: "2026-12-10T08:30:00Z", latitude: 10.2, longitude: 20.3 }]);
    await mount();
    const route = lines().find((l) => positionsOf(l).length === 3);
    expect(route).toBeDefined();
    expect(route?.dataset.dash).toBe("");
    expect(positionsOf(route)).toEqual([S1, [10.2, 20.3], E1]);
  });

  it("selecting a trip highlights it on top, dims the rest, fits to it and plays it start to end", async () => {
    stubMotion(false);
    await mount();
    fitBounds.mockClear();
    select(1);

    // fitted to the selected trip
    expect(fitBounds).toHaveBeenCalledWith([S1, E1], expect.objectContaining({ maxZoom: 15 }));
    // the selected line is mounted last (on top); the other line is dimmed
    const all = lines();
    const other = all.find((l) => l.dataset.color !== "#00f3ff");
    expect(Number(other?.dataset.opacity)).toBeLessThan(0.45);
    expect(host.textContent).toContain("Selected trip: direct line from start to end");

    // first frame: the dot sits at the start, the line has not grown yet
    act(() => runFrame(1000));
    expect(positionsOf(activeLine())).toEqual([S1, S1]);
    const dot = () => markers().find((m) => m.dataset.radius === "6");
    expect(dot()).toBeDefined();

    // halfway: the line reaches the dot, which is between the ends
    act(() => runFrame(1000 + PLAYBACK_MS / 2));
    const mid = positionsOf(activeLine());
    expect(mid).toHaveLength(2);
    expect(mid[1][0]).toBeCloseTo(10.25, 6);
    expect(mid[1][1]).toBeCloseTo(20.25, 6);
    expect(lines().at(-1)?.dataset.color).toBe("#00f3ff");

    // done: the whole line, no dot, no more frames
    act(() => runFrame(1000 + PLAYBACK_MS));
    expect(positionsOf(activeLine())).toEqual([S1, E1]);
    expect(dot()).toBeUndefined();
    expect(frames.size).toBe(0);

    // replay starts over
    act(() => replayButton()!.click());
    act(() => runFrame(5000));
    expect(positionsOf(activeLine())).toEqual([S1, S1]);
    expect(dot()).toBeDefined();
  });

  it("the legend's dashed sample uses the dash the map draws", async () => {
    stubMotion(false);
    await mount();
    const sample = host.querySelectorAll('[data-testid="trip-map-legend"] line')[1];
    const drawnDash = lines()[0].dataset.dash;
    expect(drawnDash).not.toBe("");
    expect(sample?.getAttribute("stroke-dasharray")).toBe(drawnDash);
  });

  it("a positions response that redraws the selected trip mid-playback starts it over on the new line", async () => {
    stubMotion(false);
    let respond: (v: unknown) => void = () => {};
    getPositions.mockReturnValue(new Promise((r) => { respond = r; }));
    await mount();
    select(1);
    act(() => runFrame(1000));
    act(() => runFrame(1000 + PLAYBACK_MS / 2));
    expect(positionsOf(activeLine())).toHaveLength(2);

    // the route arrives: trip 1 had a position during it
    await act(async () => {
      respond([{ captured_at: "2026-12-10T08:30:00Z", latitude: 10.2, longitude: 20.3 }]);
      await new Promise((r) => setTimeout(r, 0));
    });
    // back at the start of the route, not halfway along it
    expect(positionsOf(activeLine())).toEqual([S1, S1]);
    act(() => runFrame(9000));
    expect(positionsOf(activeLine())).toEqual([S1, S1]);
    act(() => runFrame(9000 + PLAYBACK_MS));
    expect(positionsOf(activeLine())).toEqual([S1, [10.2, 20.3], E1]);
    expect(activeLine()?.dataset.dash).toBe("");
  });

  it("reselecting or unmounting cancels the running playback", async () => {
    stubMotion(false);
    await mount();
    select(1);
    act(() => runFrame(1000));
    const pending = [...frames.keys()];
    expect(pending).toHaveLength(1);
    select(2);
    expect(cancelled).toContain(pending[0]);

    act(() => runFrame(2000));
    const next = [...frames.keys()];
    expect(next).toHaveLength(1);
    act(() => root.unmount());
    expect(cancelled).toContain(next[0]);
    root = createRoot(host);
  });

  it("under reduced motion the selected trip shows its whole line at once, with no dot and no replay", async () => {
    stubMotion(true);
    await mount();
    select(2);
    expect(frames.size).toBe(0);
    expect(positionsOf(activeLine())).toEqual([S2, E2]);
    expect(markers().find((m) => m.dataset.radius === "6")).toBeUndefined();
    expect(replayButton()).toBeNull();
  });
});
