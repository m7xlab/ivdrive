import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// Synthetic coordinates only (public repo).
const createTrip = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    createTrip: (...a: unknown[]) => createTrip(...a),
  },
}));

// The map-bearing PlacePicker has its own test; here it is a button reporting a fixed coordinate,
// so this test proves only the body the create dialog sends.
vi.mock("../PlacePicker", () => ({
  PlacePicker: ({ label, onChange }: { label: string; onChange: (lat: number, lon: number) => void }) => (
    <button type="button" data-testid={`pick-${label}`} onClick={() => onChange(1.5, 2.5)}>
      {label}
    </button>
  ),
}));

import { TripCreateDialog } from "../TripEditDialogs";
import type { TripGap } from "@/lib/api/statistics";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const GAP: TripGap = {
  prev_trip_id: 10,
  next_trip_id: 11,
  // Non-zero seconds + microseconds, as real telemetry boundaries carry: these must be sent
  // verbatim when the field is untouched, not truncated to the minute (which would overlap -> 409).
  start_date: "2026-12-10T08:20:37.412891Z",
  end_date: "2026-12-10T09:00:11.5Z",
  start_lat: 47.55,
  start_lon: 19.05,
  end_lat: 47.6,
  end_lon: 19.1,
  distance_km: 4,
  distance_from_odometer: true,
};

beforeEach(() => {
  createTrip.mockReset().mockResolvedValue({});
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function flush() {
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
}

const button = (text: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim().startsWith(text)) as HTMLButtonElement;

describe("TripCreateDialog (fill a gap, #298)", () => {
  it("submits the suggested trip with start/end/distance and the gap coordinates", async () => {
    const onDone = vi.fn();
    act(() => {
      root.render(<TripCreateDialog vehicleId="veh-1" gap={GAP} onClose={() => {}} onDone={onDone} />);
    });
    act(() => button("Add trip").click());
    await flush();

    expect(createTrip).toHaveBeenCalledTimes(1);
    const [vehicleId, body] = createTrip.mock.calls[0];
    expect(vehicleId).toBe("veh-1");
    expect(body.distance_km).toBe(4);
    // untouched times are sent exactly as the gap reported them — full precision, no minute rounding
    expect(body.start_date).toBe("2026-12-10T08:20:37.412891Z");
    expect(body.end_date).toBe("2026-12-10T09:00:11.5Z");
    // endpoints come from the gap suggestion (prev end -> next start)
    expect([body.start_lat, body.start_lon, body.end_lat, body.end_lon]).toEqual([47.55, 19.05, 47.6, 19.1]);
    expect(onDone).toHaveBeenCalled();
  });

  it("refuses to submit without a distance", async () => {
    const gap = { ...GAP, distance_km: null, distance_from_odometer: false };
    act(() => {
      root.render(<TripCreateDialog vehicleId="veh-1" gap={gap} onClose={() => {}} onDone={() => {}} />);
    });
    act(() => button("Add trip").click());
    await flush();
    expect(createTrip).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/distance/i);
  });

  it("refuses a zero distance (a gap fill must have driven some distance)", async () => {
    const gap = { ...GAP, distance_km: 0, distance_from_odometer: false };
    act(() => {
      root.render(<TripCreateDialog vehicleId="veh-1" gap={gap} onClose={() => {}} onDone={() => {}} />);
    });
    act(() => button("Add trip").click());
    await flush();
    expect(createTrip).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/distance/i);
  });
});
