import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const getIceTco = vi.fn();

vi.mock("@/lib/api", () => ({ api: { getIceTco: (...a: unknown[]) => getIceTco(...a) } }));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: null }) }));

import { IceTcoDashboard } from "../IceTcoDashboard";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let host: HTMLDivElement;
let root: Root;
const range = { from: new Date("2026-06-01T00:00:00Z"), to: new Date("2026-06-30T23:59:59Z") };

// Synthetic amounts only.
const tco = (summary: Record<string, unknown>) => ({
  trips: [{
    trip_id: 1, start_date: "2026-06-04T10:00:00Z", distance_km: 50, kwh_consumed: 10, ev_cost_eur: 3.5,
    ice_cost_eur: 6, savings_eur: 2.5, cumulative_ev_cost_eur: 3.5, cumulative_ice_cost_eur: 6,
  }],
  summary: {
    total_trips: 1, total_distance_km: 50, total_ev_cost_eur: 3.5, total_ice_cost_eur: 6, total_savings_eur: 2.5,
    petrol_price_eur_l: 1.5, ice_l_per_100km: 8, ...summary,
  },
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
  getIceTco.mockReset();
});

async function bannerFor(summary: Record<string, unknown>): Promise<string> {
  getIceTco.mockResolvedValue(tco(summary));
  act(() => root.render(<IceTcoDashboard vehicleId="v1" dateRange={range} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const banner = host.querySelector("[data-ice-tco-rate]");
  expect(banner).not.toBeNull();
  return (banner?.textContent ?? "").replace(/\s+/g, " ").trim();
}

describe("EV vs ICE savings banner says where the electricity price comes from", () => {
  it("the average paid in the period, with the number of priced sessions", async () => {
    const text = await bannerFor({ electricity_price_eur_kwh: 0.35, electricity_price_source: "paid_in_period", priced_sessions: 2, priced_kwh: 20 });
    expect(text).toMatch(/your average .*0\.350\/kWh from 2 priced charging sessions vs .*1\.50\/L/);
  });

  it("the last 90 days when the period has too few prices", async () => {
    const text = await bannerFor({ electricity_price_eur_kwh: 0.48, electricity_price_source: "paid_last_90_days", priced_sessions: 1, priced_kwh: 10 });
    expect(text).toMatch(/your last 90 days' average .*0\.480\/kWh from 1 priced charging session vs/);
  });

  it("the country average, with a pointer to adding prices", async () => {
    const text = await bannerFor({ electricity_price_eur_kwh: 0.2, electricity_price_source: "country_average", priced_sessions: 0, priced_kwh: 0 });
    expect(text).toMatch(/country average .*0\.200\/kWh vs .*1\.50\/L: add charging prices to use what you pay/);
    expect(text).not.toContain("your average");
  });

  it("driving that cost more than petrol is said as more, in red, never as saved (review of #290)", async () => {
    const text = await bannerFor({
      electricity_price_eur_kwh: 0.65, electricity_price_source: "paid_in_period", priced_sessions: 3, priced_kwh: 30,
      total_ev_cost_eur: 6.5, total_ice_cost_eur: 6, total_savings_eur: -0.5,
    });
    expect(text).toMatch(/^more than ICE \(your average .*0\.650\/kWh/);
    expect(text).not.toContain("saved");
    const amount = host.querySelector("[data-ice-tco-savings]");
    expect(amount?.className).toContain("text-iv-red");
    expect(amount?.textContent).toMatch(/0\.50/);
    expect(amount?.textContent).not.toContain("-");
  });

  it("a saving stays green and says saved", async () => {
    await bannerFor({ electricity_price_eur_kwh: 0.35, electricity_price_source: "paid_in_period", priced_sessions: 2, priced_kwh: 20 });
    expect(host.querySelector("[data-ice-tco-savings]")?.className).toContain("text-iv-green");
  });

  it("no known price: the saving is unknown, never a full ICE cost saved at 0 €/kWh (review of #290)", async () => {
    getIceTco.mockResolvedValue({
      trips: [{
        trip_id: 1, start_date: "2026-06-04T10:00:00Z", distance_km: 50, kwh_consumed: 10, ev_cost_eur: null,
        ice_cost_eur: 6, savings_eur: null, cumulative_ev_cost_eur: null, cumulative_ice_cost_eur: 6,
      }],
      summary: {
        total_trips: 1, total_distance_km: 50, total_ev_cost_eur: null, total_ice_cost_eur: 6, total_savings_eur: null,
        electricity_price_eur_kwh: null, electricity_price_source: "unavailable", petrol_price_eur_l: 1.5,
        priced_sessions: 0, priced_kwh: 0,
      },
    });
    act(() => root.render(<IceTcoDashboard vehicleId="v1" dateRange={range} />));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const banner = (host.querySelector("[data-ice-tco-rate]")?.textContent ?? "").replace(/\s+/g, " ");
    expect(banner).toContain("Savings vs ICE unknown");
    expect(banner).toMatch(/no electricity price known for your country vs .*1\.50\/L: add charging prices to compare/);
    expect(banner).not.toContain("saved vs ICE");
    expect(host.textContent).not.toMatch(/0\.000\/kWh/);
  });
});
