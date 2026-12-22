import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

// Synthetic coordinates and place names only (public repo).
const searchPlaces = vi.fn();
const getGeofences = vi.fn();
const reverseGeocode = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    searchPlaces: (...a: unknown[]) => searchPlaces(...a),
    getGeofences: (...a: unknown[]) => getGeofences(...a),
    reverseGeocode: (...a: unknown[]) => reverseGeocode(...a),
    peekReverseGeocode: () => null,
    coordKey: (lat: number, lon: number) => `${lat.toFixed(5)},${lon.toFixed(5)}`,
  },
}));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
vi.mock("leaflet/dist/leaflet.css", () => ({}));

// Minimal react-leaflet stand-ins: a clickable Marker that fires its dragend with a fixed point,
// and a clickable map surface that fires the useMapEvents click handler. Real Leaflet interactivity
// is not unit-testable in jsdom, so these prove the onChange wiring, not Leaflet itself.
let clickHandler: ((e: { latlng: { lat: number; lng: number } }) => void) | null = null;
vi.mock("react-leaflet", () => ({
  MapContainer: ({ children }: { children: ReactNode }) => <div data-testid="map">{children}</div>,
  TileLayer: () => null,
  useMap: () => ({ setView: () => {}, getZoom: () => 6 }),
  useMapEvents: (handlers: { click?: (e: { latlng: { lat: number; lng: number } }) => void }) => {
    clickHandler = handlers.click ?? null;
    return {};
  },
  Marker: ({
    eventHandlers,
  }: {
    eventHandlers?: { dragend?: (e: { target: { getLatLng: () => { lat: number; lng: number } } }) => void };
  }) => (
    <button
      type="button"
      data-testid="marker"
      onClick={() => eventHandlers?.dragend?.({ target: { getLatLng: () => ({ lat: 11.5, lng: 22.5 }) } })}
    />
  ),
}));

import { PlacePicker } from "../PlacePicker";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const GEOFENCES = [
  { id: "gf-1", name: "Home base", latitude: 54.7, longitude: 25.3, radius_meters: 120 },
  { id: "gf-2", name: "Work lot", latitude: 55.1, longitude: 24.0, radius_meters: 80 },
];

beforeEach(() => {
  searchPlaces.mockReset().mockResolvedValue([
    { display_name: "Example Street 1, Testville", latitude: 12.25, longitude: 34.75 },
  ]);
  getGeofences.mockReset().mockResolvedValue(GEOFENCES);
  reverseGeocode.mockReset().mockResolvedValue({ display_name: "Resolved Street 2, Testville" });
  clickHandler = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function flush(times = 6) {
  for (let i = 0; i < times; i++) await act(async () => { await Promise.resolve(); });
}

async function render(props: Partial<React.ComponentProps<typeof PlacePicker>> = {}) {
  const onChange = props.onChange ?? vi.fn();
  await act(async () => {
    root.render(
      <PlacePicker
        label={props.label ?? "Start place"}
        lat={props.lat ?? null}
        lon={props.lon ?? null}
        onChange={onChange}
      />,
    );
  });
  await flush();
  return onChange as ReturnType<typeof vi.fn>;
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("PlacePicker", () => {
  it("a marker dragend reports the dropped coordinate via onChange", async () => {
    const onChange = await render({ lat: 10, lon: 20 });
    const marker = host.querySelector('[data-testid="marker"]') as HTMLButtonElement;
    expect(marker).not.toBeNull();
    act(() => marker.click());
    expect(onChange).toHaveBeenCalledWith(11.5, 22.5);
  });

  it("a map click drops the pin there via onChange", async () => {
    const onChange = await render({ lat: 10, lon: 20 });
    expect(clickHandler).toBeTypeOf("function");
    act(() => clickHandler!({ latlng: { lat: 1.25, lng: 2.5 } }));
    expect(onChange).toHaveBeenCalledWith(1.25, 2.5);
  });

  it("selecting a search result calls onChange with its coordinates", async () => {
    vi.useFakeTimers();
    try {
      const onChange = await render({ lat: 10, lon: 20 });
      const input = host.querySelector('input[type="text"]') as HTMLInputElement;
      typeInto(input, "Example");
      await act(async () => { vi.advanceTimersByTime(400); });
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await Promise.resolve(); });
      expect(searchPlaces).toHaveBeenCalledWith("Example", 5);
      const option = host.querySelector('[role="option"]') as HTMLButtonElement;
      expect(option).not.toBeNull();
      act(() => option.click());
      expect(onChange).toHaveBeenCalledWith(12.25, 34.75);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not search for queries under three characters", async () => {
    vi.useFakeTimers();
    try {
      await render({ lat: 10, lon: 20 });
      const input = host.querySelector('input[type="text"]') as HTMLInputElement;
      typeInto(input, "ab");
      await act(async () => { vi.advanceTimersByTime(400); });
      expect(searchPlaces).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("selecting a saved place (geofence) sets the coordinate", async () => {
    const onChange = await render({ lat: 10, lon: 20 });
    const select = host.querySelector("select") as HTMLSelectElement;
    expect(select).not.toBeNull();
    act(() => {
      select.value = "gf-2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith(55.1, 24.0);
  });
});
