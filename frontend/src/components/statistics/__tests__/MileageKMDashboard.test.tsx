import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const getOdometer = vi.fn();
const getStatistics = vi.fn();

vi.mock("@/lib/api", () => ({ api: { getOdometer: (...a: unknown[]) => getOdometer(...a), getStatistics: (...a: unknown[]) => getStatistics(...a) } }));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: null }) }));

import { MileageKMDashboard } from "../MileageKMDashboard";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no ResizeObserver; Recharts' ResponsiveContainer subscribes to one. This stub never
// reports a size, exactly like a tab the browser is throttling.
class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let host: HTMLDivElement;
let root: Root;

const odometer = [
  { captured_at: "2026-12-10T08:00:00Z", mileage_in_km: 44000 },
  { captured_at: "2026-12-12T08:00:00Z", mileage_in_km: 44150 },
  { captured_at: "2026-12-16T08:00:00Z", mileage_in_km: 44500 },
];
const days = [80, 0, 70, 0, 75, 60, 90].map((km, i) => ({ period: `2026-12-1${i}T00:00:00Z`, total_distance_km: km }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  getOdometer.mockResolvedValue(odometer);
  getStatistics.mockResolvedValue(days);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  getOdometer.mockReset();
  getStatistics.mockReset();
});

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe("MileageKMDashboard live refresh", () => {
  it("keeps the same chart mounted across the 60 s refresh (it used to unmount and stay blank)", async () => {
    const range = { from: new Date("2026-12-09T00:00:00Z"), to: new Date("2026-12-17T00:00:00Z") };
    act(() => root.render(<MileageKMDashboard vehicleId="v1" dateRange={range} />));
    await flush();

    const chart = host.querySelector(".recharts-responsive-container");
    expect(chart).not.toBeNull();
    expect(getOdometer).toHaveBeenCalledTimes(1);

    // The refresh is still in flight: the chart must stay as it is, not fall back to a spinner.
    let answer: (v: unknown) => void = () => {};
    getOdometer.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.querySelector(".recharts-responsive-container")).toBe(chart);

    await act(async () => { answer(odometer); await vi.advanceTimersByTimeAsync(0); });
    expect(getOdometer).toHaveBeenCalledTimes(2);
    expect(host.querySelector(".recharts-responsive-container")).toBe(chart);
    expect(chart!.isConnected).toBe(true);
  });

  it("a failed refresh keeps the chart on screen", async () => {
    const range = { from: new Date("2026-12-09T00:00:00Z"), to: new Date("2026-12-17T00:00:00Z") };
    act(() => root.render(<MileageKMDashboard vehicleId="v1" dateRange={range} />));
    await flush();
    const chart = host.querySelector(".recharts-responsive-container");
    expect(chart).not.toBeNull();

    let fail: (e: Error) => void = () => {};
    getOdometer.mockReturnValueOnce(new Promise((_, rej) => { fail = rej; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await act(async () => { fail(new Error("network")); await vi.advanceTimersByTimeAsync(0); });
    expect(host.querySelector(".recharts-responsive-container")).toBe(chart);
    expect(host.querySelector("[data-section-collapsed]")).toBeNull();
  });
});
