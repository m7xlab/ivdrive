import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// Synthetic coordinates only (public repo).
const editTrip = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    editTrip: (...a: unknown[]) => editTrip(...a),
  },
}));

// The map-bearing PlacePicker is covered by its own test; here it is a button that reports a
// fixed corrected coordinate, so this test proves only the diff-only body the dialog sends.
vi.mock("../PlacePicker", () => ({
  PlacePicker: ({ label, onChange }: { label: string; onChange: (lat: number, lon: number) => void }) => (
    <button type="button" data-testid={`pick-${label}`} onClick={() => onChange(1.5, 2.5)}>
      {label}
    </button>
  ),
}));

import { TripEditDialog, type EditableTrip } from "../TripEditDialogs";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const TRIP: EditableTrip = {
  trip_id: 42,
  start_time: "2026-12-10T08:00:00Z",
  end_time: "2026-12-10T09:00:00Z",
  distance_km: 12,
  kwh_used: 3,
  start_lat: 54.68,
  start_lon: 25.28,
  end_lat: 54.9,
  end_lon: 23.9,
};

beforeEach(() => {
  editTrip.mockReset().mockResolvedValue({});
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

function render(onDone = vi.fn(), onClose = vi.fn()) {
  act(() => {
    root.render(<TripEditDialog vehicleId="veh-1" trip={TRIP} onClose={onClose} onDone={onDone} />);
  });
  return { onDone, onClose };
}

const button = (text: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === text) as HTMLButtonElement;

describe("TripEditDialog place editing", () => {
  it("sends only the changed endpoint coordinate, omitting unchanged fields", async () => {
    const { onDone } = render();
    act(() => (host.querySelector('[data-testid="pick-Start place"]') as HTMLButtonElement).click());
    act(() => button("Save").click());
    await flush();

    expect(editTrip).toHaveBeenCalledTimes(1);
    const [vehicleId, tripId, body] = editTrip.mock.calls[0];
    expect(vehicleId).toBe("veh-1");
    expect(tripId).toBe(42);
    expect(body).toEqual({ start_lat: 1.5, start_lon: 2.5 });
    expect(body).not.toHaveProperty("end_lat");
    expect(body).not.toHaveProperty("start_date");
    expect(body).not.toHaveProperty("distance_km");
    expect(onDone).toHaveBeenCalled();
  });

  it("saving without any change closes without calling editTrip", async () => {
    const { onClose } = render();
    act(() => button("Save").click());
    await flush();
    expect(editTrip).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("TripEditDialog fits the screen (#301)", () => {
  it("caps the panel to the viewport and scrolls the body", () => {
    act(() => root.render(<TripEditDialog vehicleId="v1" trip={TRIP} onClose={() => {}} onDone={() => {}} />));
    // the dialog panel is height-capped so it can't run off the top/bottom
    const panel = host.querySelector(".max-h-\\[90vh\\]") as HTMLElement | null;
    expect(panel).not.toBeNull();
    expect(panel!.className).toContain("flex-col");
    // and its content area scrolls within that cap
    const scrollBody = host.querySelector(".overflow-y-auto") as HTMLElement | null;
    expect(scrollBody).not.toBeNull();
  });
});
