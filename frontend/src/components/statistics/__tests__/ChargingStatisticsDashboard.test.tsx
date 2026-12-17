import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const getStatistics = vi.fn();
const getChargingEconomics = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    getStatistics: (...a: unknown[]) => getStatistics(...a),
    getChargingEconomics: (...a: unknown[]) => getChargingEconomics(...a),
  },
}));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { ChargingStatisticsDashboard } from "../ChargingStatisticsDashboard";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let host: HTMLDivElement;
let root: Root;
const range = { from: new Date("2026-12-09T00:00:00Z"), to: new Date("2026-12-16T23:59:59Z") };

const economics = (byPlan: unknown[], sessions: unknown[]) => ({
  total_paid_eur: 69.69, subscription_fees_eur: 0, subscription_savings_eur: null, total_cost_with_fees_eur: 69.69,
  by_type: {}, by_plan: byPlan, by_place: [], kwh_split: { priced_kwh: 0, estimated_kwh: 0, unpriced_kwh: 0 },
  subscription_usage: [], sessions,
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  getStatistics.mockResolvedValue([]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  getStatistics.mockReset();
  getChargingEconomics.mockReset();
});

async function renderWith(econ: unknown) {
  getChargingEconomics.mockResolvedValue(econ);
  act(() => root.render(<ChargingStatisticsDashboard vehicleId="v1" dateRange={range} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

describe("Charging Stats energy panel", () => {
  it("one 100 % Untagged plan: no donut, an AC/DC split and a pointer to Settings", async () => {
    await renderWith(economics(
      [{ plan_id: null, plan_name: "Untagged", plan_type: "unknown", sessions_count: 3, total_kwh: 194.3, total_paid: 69.69 }],
      [{ charging_type: "AC", energy_kwh: 130 }, { charging_type: "DC", energy_kwh: 64.3 }],
    ));
    expect(host.textContent).not.toContain("Energy by charging plan");
    expect(host.textContent).toContain("Energy by charger type");
    expect(host.textContent).toContain("130.0 kWh");
    expect(host.textContent).toContain("64.3 kWh");
    expect(host.querySelector('a[href="/settings"]')).not.toBeNull();
  });

  it("two plans keep the donut", async () => {
    await renderWith(economics(
      [
        { plan_id: "p1", plan_name: "Home", plan_type: "home", sessions_count: 2, total_kwh: 100, total_paid: 20 },
        { plan_id: null, plan_name: "Untagged", plan_type: "unknown", sessions_count: 1, total_kwh: 50, total_paid: 10 },
      ],
      [{ charging_type: "AC", energy_kwh: 100 }, { charging_type: "DC", energy_kwh: 50 }],
    ));
    expect(host.textContent).toContain("Energy by charging plan");
    expect(host.textContent).not.toContain("Energy by charger type");
  });
});
