import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const getTripsAnalytics = vi.fn();
const getPositions = vi.fn();
const fitBounds = vi.fn();
const flyTo = vi.fn();
let mapZoom = 10;
const zoomHandlers = new Set<() => void>();
const leafletMap = {
  fitBounds: (...a: unknown[]) => fitBounds(...a),
  flyTo: (...a: unknown[]) => flyTo(...a),
  getZoom: () => mapZoom,
  on: (_event: string, cb: () => void) => zoomHandlers.add(cb),
  off: (_event: string, cb: () => void) => zoomHandlers.delete(cb),
};

vi.mock("@/lib/api", () => ({
  api: {
    getTripsAnalytics: (...a: unknown[]) => getTripsAnalytics(...a),
    getTripGaps: async () => [],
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
// Rendered once per list row: counts how often the trip list re-renders.
let badgeRenders = 0;
vi.mock("../TripEditDialogs", () => ({
  TripQualityBadge: () => {
    badgeRenders += 1;
    return null;
  },
  TripEditDialog: () => null,
  TripDeleteDialog: () => null,
}));
// The summary cards count up on their own animation frames; only the map's frames are under test.
vi.mock("@/components/ui/StatCard", () => ({
  StatGrid: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  StatCard: () => null,
}));

// Leaflet does not run in jsdom: each layer renders a div that records its props.
vi.mock("react-leaflet", () => ({
  MapContainer: ({ children }: { children: ReactNode }) => <div data-testid="map">{children}</div>,
  TileLayer: () => null,
  useMap: () => leafletMap,
  Tooltip: ({ children }: { children: ReactNode }) => <span data-testid="tooltip">{children}</span>,
  Polyline: ({ positions, pathOptions, eventHandlers }: { positions: [number, number][]; pathOptions: Record<string, unknown>; eventHandlers?: { click?: () => void } }) => (
    <div
      data-testid="polyline"
      onClick={() => eventHandlers?.click?.()}
      data-positions={JSON.stringify(positions)}
      data-color={String(pathOptions.color)}
      data-weight={String(pathOptions.weight)}
      data-opacity={String(pathOptions.opacity)}
      data-dash={pathOptions.dashArray ? String(pathOptions.dashArray) : ""}
    />
  ),
  CircleMarker: ({ center, radius, pathOptions, eventHandlers, children }: { center: [number, number]; radius: number; pathOptions: Record<string, unknown>; eventHandlers?: { click?: () => void }; children?: ReactNode }) => (
    <div data-testid="marker" data-center={JSON.stringify(center)} data-radius={String(radius)} data-fill={String(pathOptions.fillOpacity)} onClick={() => eventHandlers?.click?.()}>
      {children}
    </div>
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
  mapZoom = 10;
  zoomHandlers.clear();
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

describe("Trips map over a long period", () => {
  // 40 trips from one synthetic home, each to its own synthetic place 0.1 degrees further on: past
  // MANY_TRIPS, and a starburst of 40 dashed lines if each were drawn.
  const MANY = 40;
  const away = (i: number): [number, number] => [HOME[0] + 0.1 * (i + 1), HOME[1] + 0.1 * (i + 1)];
  const timedTrip = (id: number, i: number) => {
    const start = Date.UTC(2026, 11, 2) + i * 6 * 3600_000;
    const end = away(i);
    return {
      ...trip(id, 1, HOME, end),
      start_time: new Date(start).toISOString(),
      end_time: new Date(start + 3600_000).toISOString(),
    };
  };
  // Newest first, ids 1..40 with trip 1 the oldest.
  const manyTrips = () => Array.from({ length: MANY }, (_, i) => timedTrip(i + 1, i)).reverse();
  const placeAt = (p: [number, number]) => markers().find((m) => m.dataset.center === JSON.stringify(p));

  beforeEach(() => {
    getTripsAnalytics.mockResolvedValue(manyTrips());
  });

  it("does not draw a line per direct trip: it marks the places, sized by trips, with a note", async () => {
    stubMotion(false);
    await mount();

    expect(lines()).toHaveLength(0);
    // home plus one place per destination, not two markers per trip
    expect(markers()).toHaveLength(MANY + 1);
    const home = placeAt(HOME);
    expect(home?.textContent).toBe(`${MANY} trips start or end here`);
    expect(Number(home?.dataset.radius)).toBe(16);
    expect(Number(placeAt(away(0))?.dataset.radius)).toBe(4);
    expect(placeAt(away(0))?.textContent).toBe("1 trip starts or ends here");
    expect(host.querySelector('[data-testid="trip-map-places-note"]')?.textContent).toBe(
      `${MANY} trips: showing places and recorded routes; select a trip to see its line.`,
    );
    // fit-all still covers every trip
    const fitted = fitBounds.mock.calls.at(-1)?.[0] as [number, number][];
    expect(fitted).toEqual(expect.arrayContaining([HOME, away(0), away(MANY - 1)]));
  });

  it("draws recorded routes, faint and solid, and selects their trip on click", async () => {
    stubMotion(true);
    // trip 1 (HOME at 00:00 to away(0) at 01:00 on the 2nd) had a position during it
    getPositions.mockResolvedValue([{ captured_at: "2026-12-02T00:30:00Z", latitude: 12.05, longitude: 22.04 }]);
    await mount();

    const drawn = lines();
    expect(drawn).toHaveLength(1);
    expect(drawn[0].dataset.dash).toBe("");
    expect(Number(drawn[0].dataset.opacity)).toBeLessThan(0.45);
    expect(positionsOf(drawn[0])).toEqual([HOME, [12.05, 22.04], away(0)]);

    act(() => drawn[0].click());
    expect(positionsOf(activeLine())).toEqual([HOME, [12.05, 22.04], away(0)]);
  });

  it("the selected trip still draws its dashed line, fits to it and plays with Replay", async () => {
    stubMotion(false);
    await mount();
    fitBounds.mockClear();
    select(5);

    expect(fitBounds).toHaveBeenCalledWith([HOME, away(4)], expect.objectContaining({ maxZoom: 15 }));
    expect(lines()).toHaveLength(1);
    expect(activeLine()?.dataset.dash).not.toBe("");
    act(() => runFrame(1000));
    expect(positionsOf(activeLine())).toEqual([HOME, HOME]);
    act(() => runFrame(1000 + PLAYBACK_MS));
    expect(positionsOf(activeLine())).toEqual([HOME, away(4)]);
    expect(replayButton()).not.toBeNull();
    expect(host.textContent).toContain("Selected trip: direct line from start to end");
  });

  it("clicking a place lists only its trips until Show all", async () => {
    stubMotion(false);
    await mount();
    const rows = () => host.querySelectorAll('[aria-label^="Trip "]');
    expect(rows()).toHaveLength(MANY);

    act(() => placeAt(away(2))!.click());
    expect(rows()).toHaveLength(1);
    expect(host.querySelector('[aria-label="Trip 3"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="trip-place-filter"]')?.textContent).toContain("1 trip to or from the place selected on the map");

    act(() => placeAt(HOME)!.click());
    expect(rows()).toHaveLength(MANY);

    act(() => (host.querySelector('[data-testid="trip-place-filter"] button') as HTMLElement).click());
    expect(host.querySelector('[data-testid="trip-place-filter"]')).toBeNull();
    expect(rows()).toHaveLength(MANY);
  });

  it("zooming out merges nearby places and re-renders only the places, not the trip list", async () => {
    stubMotion(false);
    await mount();
    expect(markers()).toHaveLength(MANY + 1);
    badgeRenders = 0;
    mapZoom = 2;
    act(() => zoomHandlers.forEach((h) => h()));
    expect(markers().length).toBeLessThan(5);
    expect(badgeRenders).toBe(0);
  });

  it("in the month view a place's trips page like the full list", async () => {
    stubMotion(false);
    act(() => root.render(<TripsDashboard vehicleId="v1" />));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const rows = () => host.querySelectorAll('[aria-label^="Trip "]');
    const more = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Show More"));
    expect(host.querySelector('[data-testid="trip-map-places-note"]')).not.toBeNull();
    expect(rows()).toHaveLength(10);

    act(() => placeAt(HOME)!.click());
    expect(rows()).toHaveLength(10);
    expect(more()?.textContent).toContain(`(${MANY - 10} remaining)`);
    // the banner counts the place's trips, not the page shown
    const banner = () => host.querySelector('[data-testid="trip-place-filter"]')?.textContent;
    expect(banner()).toContain(`${MANY} trips to or from the place selected on the map`);
    act(() => more()!.click());
    expect(rows()).toHaveLength(20);
    expect(banner()).toContain(`${MANY} trips to or from the place selected on the map`);

    act(() => placeAt(away(2))!.click());
    expect(rows()).toHaveLength(1);
    expect(more()).toBeUndefined();
  });
});
