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

// Synthetic providers and amounts only.
const provider = (key: string, over: Record<string, unknown> = {}) => ({
  provider_key: key, provider_name: key === "__unspecified__" ? "Unspecified" : key,
  sessions_count: 4, total_kwh: 80, total_paid: 20, priced_sessions: 4, rated_sessions: 4, priced_kwh: 80,
  avg_eur_per_kwh: 0.25, min_eur_per_kwh: 0.2, max_eur_per_kwh: 0.3,
  ac_kwh: 80, dc_kwh: 0, unknown_type_kwh: 0, dc_priced_kwh: 0, dc_paid: 0, dc_priced_sessions: 0,
  first_seen: null, last_seen: null, ...over,
});

const withProviders = (byProvider: unknown[], byPlace: unknown[] = [], periods: unknown[] = []) => ({
  ...economics(
    [{ plan_id: null, plan_name: "Untagged", plan_type: "unknown", sessions_count: 3, total_kwh: 100, total_paid: 30 }],
    [{ charging_type: "AC", energy_kwh: 100 }],
  ),
  by_place: byPlace,
  by_provider: byProvider,
  provider_periods: periods,
  provider_period_unit: "month",
});

describe("Spend by provider", () => {
  it("ranks providers with spend, share, prices, coverage and chips", async () => {
    await renderWith(withProviders(
      [
        provider("ProviderA", { total_paid: 60, sessions_count: 6, avg_eur_per_kwh: 0.5, min_eur_per_kwh: 0.4, max_eur_per_kwh: 0.6, ac_kwh: 0, dc_kwh: 120, priced_sessions: 5, rated_sessions: 5 }),
        provider("Home", { total_paid: 20, avg_eur_per_kwh: 0.2, min_eur_per_kwh: 0.2, max_eur_per_kwh: 0.2 }),
        provider("__unspecified__", { total_paid: 0, priced_sessions: 0, rated_sessions: 0, sessions_count: 2, avg_eur_per_kwh: null, min_eur_per_kwh: null, max_eur_per_kwh: null }),
      ],
      [],
      [
        { period: "2026-11-01", provider_key: "ProviderA", total_paid: 60, total_kwh: 120 },
        { period: "2026-12-01", provider_key: "Home", total_paid: 20, total_kwh: 80 },
      ],
    ));
    const section = host.querySelector("[data-provider-spend]");
    expect(section).not.toBeNull();
    const text = section!.textContent ?? "";
    expect(text).toContain("Spend by provider");
    expect(text).toContain("Prices from 9 of 12 sessions");
    const rows = [...section!.querySelectorAll("[data-provider-row]")].map((r) => r.getAttribute("data-provider-row"));
    expect(rows).toEqual(["ProviderA", "Home", "__unspecified__"]);
    const a = section!.querySelector('[data-provider-row="ProviderA"]')!.textContent ?? "";
    expect(a).toContain("75% of spend");
    expect(a).toContain("5 of 6 priced");
    expect(a).toContain("DC");
    expect(text).toContain("Cheapest per kWh");
    expect(text).toContain("Most used");
    expect(text).toContain("Spend over time by provider");
  });

  it("collapses to one line when no session names a provider", async () => {
    await renderWith(withProviders([provider("__unspecified__")]));
    expect(host.querySelector("[data-provider-spend]")).toBeNull();
    expect(host.querySelector('[data-section-collapsed="Spend by provider"]')?.textContent).toContain("needs a provider name");
  });

  it("collapses to one line when providers have no paid amount", async () => {
    await renderWith(withProviders([provider("ProviderA", { total_paid: 0, priced_sessions: 0 })]));
    expect(host.querySelector("[data-provider-spend]")).toBeNull();
    expect(host.querySelector('[data-section-collapsed="Spend by provider"]')?.textContent).toContain("needs a paid amount");
  });

  it("per-kWh rates keep 3 decimals, so close min and max stay apart (review of #288)", async () => {
    await renderWith(withProviders([
      provider("ProviderA", { avg_eur_per_kwh: 0.25, min_eur_per_kwh: 0.249, max_eur_per_kwh: 0.251 }),
      provider("ProviderB", { avg_eur_per_kwh: 0.3, min_eur_per_kwh: 0.3, max_eur_per_kwh: 0.3 }),
    ]));
    const a = host.querySelector('[data-provider-row="ProviderA"]')?.textContent ?? "";
    expect(a).toContain("€0.250");
    expect(a).toContain("€0.249–€0.251");
    const b = host.querySelector('[data-provider-row="ProviderB"]')?.textContent ?? "";
    expect(b).not.toContain("–");
  });

  it("free charging (priced at 0) still shows the table, without empty share charts (review of #288)", async () => {
    await renderWith(withProviders([
      provider("ProviderF", { total_paid: 0, priced_sessions: 4, avg_eur_per_kwh: 0, min_eur_per_kwh: 0, max_eur_per_kwh: 0 }),
    ]));
    const section = host.querySelector("[data-provider-spend]");
    expect(section).not.toBeNull();
    expect(section!.querySelector('[data-provider-row="ProviderF"]')?.textContent).toContain("€0.00");
    expect(section!.textContent).not.toContain("Share of spend");
    expect(host.querySelector('[data-section-collapsed="Spend by provider"]')).toBeNull();
  });

  it("the place table collapses to one line when every place is Unknown", async () => {
    await renderWith(withProviders(
      [provider("ProviderA")],
      [{ geofence_id: null, place_name: "Unknown", sessions_count: 3, total_kwh: 100, billing_kwh: 100, total_cost: 30, priced_sessions: 3 }],
    ));
    expect(host.textContent).not.toContain("Cost by charging place");
    expect(host.querySelector("[data-places-unknown]")?.textContent).toContain("Link sessions to charging places in Settings → Energy");
  });

  it("the place table stays when a session has a known place", async () => {
    await renderWith(withProviders(
      [provider("ProviderA")],
      [
        { geofence_id: "g1", place_name: "Home", sessions_count: 1, total_kwh: 50, billing_kwh: 55, total_cost: 10, priced_sessions: 1 },
        { geofence_id: null, place_name: "Unknown", sessions_count: 2, total_kwh: 50, billing_kwh: 50, total_cost: 20, priced_sessions: 2 },
      ],
    ));
    expect(host.textContent).toContain("Cost by charging place");
    expect(host.querySelector("[data-places-unknown]")).toBeNull();
  });
});

describe("Average price and subscription savings tiles", () => {
  const tileEls = () => Array.from(host.querySelectorAll("[data-charging-tiles] > [data-tile]"));
  const base = (over: Record<string, unknown>) => ({
    ...economics(
      [{ plan_id: null, plan_name: "Untagged", plan_type: "unknown", sessions_count: 3, total_kwh: 50, total_paid: 14 }],
      [{ charging_type: "DC", energy_kwh: 12.5 }, { charging_type: "DC", energy_kwh: 30 }, { charging_type: "AC", energy_kwh: 7.5 }],
    ),
    ...over,
  });

  it("shows the kWh-weighted average paid with its coverage", async () => {
    await renderWith(base({ avg_paid_eur_per_kwh: 0.3294, rated_sessions: 2, rated_kwh: 42.5, rated_paid_eur: 14 }));
    const tile = host.querySelector('[data-testid="charging-average-price"]');
    expect(tile?.textContent).toContain("Average price");
    expect(tile?.textContent).toMatch(/0\.329/);
    expect(tile?.textContent).toContain("/kWh");
    expect(tile?.textContent).toContain("from 2 of 3 sessions");
    // The tooltip names the EV vs ICE coverage rule instead of claiming that page always uses it (review of #290).
    const how = tile?.querySelector("[title]")?.getAttribute("title") ?? "";
    expect(how).toContain("weighted by kWh");
    expect(how).toContain("when at least 2 priced sessions cover half the period's energy");
  });

  it("a failed economics load is said as unavailable, never as missing prices (review of #290)", async () => {
    getStatistics.mockResolvedValue([
      { period: "2026-12-10T00:00:00Z", drives_count: 1, total_distance_km: 10, charging_sessions_count: 2, total_energy_kwh: 30, avg_energy_per_session_kwh: 15 },
    ]);
    getChargingEconomics.mockRejectedValue(new Error("network"));
    act(() => root.render(<ChargingStatisticsDashboard vehicleId="v1" dateRange={range} />));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const tile = host.querySelector('[data-testid="charging-average-price"]');
    expect(tile?.textContent).toContain("price data unavailable");
    expect(tile?.textContent).not.toContain("add a receipt");
  });

  it("says how to get a price when no session has one", async () => {
    await renderWith(base({ avg_paid_eur_per_kwh: null, rated_sessions: 0 }));
    const tile = host.querySelector('[data-testid="charging-average-price"]');
    expect(tile?.textContent).toContain("add a receipt or plan cost");
  });

  it("hides subscription savings without a subscription, and the four tiles fill one row", async () => {
    await renderWith(base({ avg_paid_eur_per_kwh: 0.33, rated_sessions: 2, subscription_savings_eur: 0, has_subscription_plan: false }));
    expect(host.textContent).not.toContain("Subscription savings");
    expect(tileEls().map((el) => el.getAttribute("data-tile"))).toEqual(["charges", "energy", "cost", "avg-price"]);
    expect(tileEls().every((el) => el.className.includes("xl:col-span-3"))).toBe(true);
  });

  it("hides subscription savings for a subscription with no savings and no usage", async () => {
    await renderWith(base({ subscription_savings_eur: 0, has_subscription_plan: true, subscription_usage: [] }));
    expect(host.textContent).not.toContain("Subscription savings");
  });

  it("shows subscription savings for a used subscription, and 5 tiles split 3 + 2", async () => {
    await renderWith(base({
      subscription_savings_eur: 4.2,
      has_subscription_plan: true,
      subscription_usage: [{
        plan_id: "s1", plan_name: "PlanX", allotment_kwh: 100, used_kwh: 40, remaining_kwh: 60, used_pct: 40,
        allocated_eur: 8, remaining_fee_eur: 12, period_fee_eur: 20, overage_kwh: 0, saved_vs_public_eur: 4.2,
        included_rate_eur: 0.2, overage_rate_eur: 0.4, sessions_count: 2,
      }],
    }));
    expect(host.textContent).toContain("Subscription savings");
    expect(tileEls().map((el) => el.getAttribute("data-tile"))).toEqual(["charges", "energy", "cost", "avg-price", "sub-savings"]);
    expect(tileEls().map((el) => el.className.match(/xl:col-span-(\d+)/)?.[1])).toEqual(["4", "4", "4", "6", "6"]);
  });
});
