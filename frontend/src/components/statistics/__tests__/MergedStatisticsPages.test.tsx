import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { m, proxy } = vi.hoisted(() => {
  const m = {
    getStatistics: vi.fn(),
    getOdometer: vi.fn(),
    getChargingEconomics: vi.fn(),
    getChargingCurveIntegralsV2: vi.fn(),
    getClimatePenalty: vi.fn(),
    getHVACIsolation: vi.fn(),
    getPredictiveSoc: vi.fn(),
    getSpeedTempMatrix: vi.fn(),
    getRouteEfficiency: vi.fn(),
    getElevationPenalty: vi.fn(),
  };
  const proxy = Object.fromEntries(Object.entries(m).map(([k, fn]) => [k, (...a: unknown[]) => fn(...a)]));
  return { m, proxy };
});

vi.mock("@/lib/api", () => ({ api: proxy }));
vi.mock("@/lib/api/statistics", () => ({ statisticsApi: proxy }));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
// The unchanged pages (maps and all) are not under test here; the shell only needs their names.
vi.mock("../TripsDashboard", () => ({ TripsDashboard: () => null }));
vi.mock("../MovementDashboard", () => ({ MovementDashboard: () => null }));
vi.mock("../CarOverviewDashboard", () => ({ CarOverviewDashboard: () => null }));
vi.mock("next/navigation",() => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

import { DrivingDashboard } from "../DrivingDashboard";
import { ChargingDashboard } from "../ChargingDashboard";
import { ClimateDashboard } from "../ClimateDashboard";
import { EfficiencyDashboard } from "../EfficiencyDashboard";
import { PredictiveSocDashboard } from "../PredictiveSocDashboard";
import { ALL_TABS } from "../StatisticsShell";
import { VALID_TABS } from "@/lib/statisticsTabs";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let host: HTMLDivElement;
let root: Root;
const range = { from: new Date("2026-12-09T00:00:00Z"), to: new Date("2026-12-16T23:59:59Z") };
const FROM = range.from.toISOString();
const TO = range.to.toISOString();

const dayRow = (day: string, km: number, kwhCharged: number, charges: number) => ({
  period: `${day}T00:00:00`, drives_count: 2, total_distance_km: km, time_driven_seconds: 3600, median_distance_km: null,
  charging_sessions_count: charges, total_energy_kwh: kwhCharged, total_kwh_consumed: km * 0.18, energy_drives_count: 2,
  time_charging_seconds: charges * 1800, avg_energy_per_session_kwh: charges ? kwhCharged / charges : 0,
});
const economics = (sessions: unknown[]) => ({
  total_paid_eur: 12.5, subscription_fees_eur: 0, subscription_savings_eur: null, total_cost_with_fees_eur: 12.5,
  by_type: {}, by_plan: [], by_place: [], kwh_split: { priced_kwh: 0, estimated_kwh: 0, unpriced_kwh: 0 },
  subscription_usage: [], sessions,
});
const curve = {
  curve: [
    { soc_pct: 20, avg_power_kw: 80, max_power_kw: 95, samples: 4 },
    { soc_pct: 90, avg_power_kw: 20, max_power_kw: 30, samples: 4 },
  ],
  brackets: [{ label: "80-100%", energy_kwh: 8, minutes: 25, samples: 4 }],
  wasted_minutes_80_100: 25, total_energy_kwh: 40, total_minutes: 60, wasted_pct: 41,
};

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
  Object.values(m).forEach((fn) => fn.mockReset());
});

async function render(node: React.ReactNode) {
  act(() => root.render(node));
  for (let i = 0; i < 4; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }
}

const text = () => host.textContent ?? "";
const count = (needle: string) => text().split(needle).length - 1;
const collapsed = () => [...host.querySelectorAll("[data-section-collapsed]")].map((e) => e.textContent);

describe("the shell lists the ten pages", () => {
  it("ALL_TABS matches VALID_TABS", () => {
    expect(ALL_TABS.map((t) => t.id)).toEqual([...VALID_TABS]);
  });
});

describe("Driving page", () => {
  it("summary and daily chart, then the odometer, then the history table; daily distance charted once", async () => {
    m.getStatistics.mockResolvedValue([dayRow("2026-12-12", 40, 0, 0), dayRow("2026-12-11", 30, 0, 0), dayRow("2026-12-10", 20, 0, 0)]);
    m.getOdometer.mockResolvedValue([
      { captured_at: "2026-12-10T08:00:00Z", mileage_in_km: 1000 },
      { captured_at: "2026-12-12T08:00:00Z", mileage_in_km: 1070 },
    ]);
    await render(<DrivingDashboard vehicleId="v1" dateRange={range} />);

    const t = text();
    expect(count("Per day")).toBe(1);
    expect(t).toContain("Odometer (km)");
    expect(t.indexOf("Per day")).toBeLessThan(t.indexOf("Odometer (km)"));
    expect(t.indexOf("Odometer (km)")).toBeLessThan(t.indexOf("Historical Data"));
    // every section gets the shell's period
    expect(m.getOdometer).toHaveBeenCalledWith("v1", 10000, FROM, TO);
    for (const call of m.getStatistics.mock.calls) expect(call.slice(3)).toEqual([FROM, TO]);
  });

  it("the odometer loads in parallel with the statistics and is not remounted when they arrive", async () => {
    // Both the summary and the odometer's forecast read getStatistics; hold every call.
    const pending: Array<(rows: unknown[]) => void> = [];
    m.getStatistics.mockImplementation(() => new Promise((r) => { pending.push(r); }));
    m.getOdometer.mockResolvedValue([
      { captured_at: "2026-12-10T08:00:00Z", mileage_in_km: 1000 },
      { captured_at: "2026-12-12T08:00:00Z", mileage_in_km: 1070 },
    ]);
    await render(<DrivingDashboard vehicleId="v1" dateRange={range} />);
    // Driving statistics still pending: the odometer section is mounted and already fetching.
    expect(m.getOdometer).toHaveBeenCalledTimes(1);
    expect(m.getStatistics).toHaveBeenCalledTimes(2);

    const rows = [dayRow("2026-12-12", 40, 0, 0), dayRow("2026-12-11", 30, 0, 0)];
    await act(async () => { pending.forEach((r) => r(rows)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(text()).toContain("Per day");
    expect(text().indexOf("Per day")).toBeLessThan(text().indexOf("Odometer (km)"));
    expect(m.getOdometer).toHaveBeenCalledTimes(1);
  });

  it("no drives and no readings: two quiet lines, no empty chart", async () => {
    m.getStatistics.mockResolvedValue([]);
    m.getOdometer.mockResolvedValue([]);
    await render(<DrivingDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toEqual([
      "Driving summary: needs at least one drive in this period",
      "Odometer: needs odometer readings in this period",
    ]);
    expect(host.querySelector(".recharts-responsive-container")).toBeNull();
  });
});

describe("Charging page", () => {
  it("sessions, cost and energy first, then one curve section with brackets and the 80-100 % time", async () => {
    m.getStatistics.mockResolvedValue([dayRow("2026-12-12", 0, 40, 1)]);
    m.getChargingEconomics.mockResolvedValue(economics([]));
    m.getChargingCurveIntegralsV2.mockResolvedValue(curve);
    await render(<ChargingDashboard vehicleId="v1" dateRange={range} />);

    const t = text();
    expect(t.indexOf("Sessions, cost & energy")).toBeLessThan(t.indexOf("Charging power vs SoC"));
    expect(t).toContain("Total Charges");
    expect(t).toContain("Plan cost");
    expect(count("Charging power vs SoC")).toBe(1);
    expect(count("Time 80–100 %")).toBe(1);
    expect(t).toContain("25 min spent from 80 to 100 %");
    expect(t).toContain("Energy & time by SoC bracket");
    // one curve request for the page, with the period
    expect(m.getChargingCurveIntegralsV2).toHaveBeenCalledTimes(1);
    expect(m.getChargingCurveIntegralsV2).toHaveBeenCalledWith("v1", { fromDate: FROM, toDate: TO });
    expect(collapsed()).toEqual([]);
  });

  it("no sessions and no curve: quiet lines instead of '—' tiles and empty charts", async () => {
    m.getStatistics.mockResolvedValue([]);
    m.getChargingEconomics.mockResolvedValue(economics([]));
    m.getChargingCurveIntegralsV2.mockResolvedValue({ ...curve, curve: [], brackets: [] });
    await render(<ChargingDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toEqual([
      "Charging sessions: needs a charging session in this period",
      "Charging curve: needs a DC session with power samples in this period",
    ]);
    expect(text()).not.toContain("Total Charges");
    expect(text()).not.toContain("Peak Power");
  });
});

describe("failed requests are said as failures, never as missing data", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.mocked(console.error).mockRestore();
  });
  const failAll = () => Object.values(m).forEach((fn) => fn.mockRejectedValue(new Error("503")));

  it("Driving", async () => {
    failAll();
    await render(<DrivingDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toEqual(["Driving summary: could not be loaded for this period.", "Odometer: could not be loaded for this period."]);
  });

  it("Climate", async () => {
    failAll();
    await render(<ClimateDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toEqual([
      "Climate penalty: could not be loaded for this period.",
      "HVAC isolation: could not be loaded for this period.",
      "Consumption by temperature: could not be loaded for this period.",
    ]);
  });

  it("Efficiency", async () => {
    failAll();
    await render(<EfficiencyDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toEqual([
      "Speed × temperature: could not be loaded for this period.",
      "Route efficiency: could not be loaded for this period.",
      "Elevation: could not be loaded for this period.",
    ]);
  });
});

describe("Charging curve failure", () => {
  it("a failed curve request says it could not load, not that a DC session is missing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.getStatistics.mockResolvedValue([dayRow("2026-12-12", 0, 40, 1)]);
    m.getChargingEconomics.mockResolvedValue(economics([]));
    m.getChargingCurveIntegralsV2.mockRejectedValue(new Error("503"));
    await render(<ChargingDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toEqual(["Charging curve: could not be loaded for this period."]);
    vi.mocked(console.error).mockRestore();
  });

  it.each([
    ["the statistics request fails", () => {
      m.getStatistics.mockRejectedValue(new Error("503"));
      m.getChargingEconomics.mockResolvedValue(economics([]));
    }],
    ["nothing charged and the economics request fails", () => {
      m.getStatistics.mockResolvedValue([]);
      m.getChargingEconomics.mockRejectedValue(new Error("504"));
    }],
  ])("sessions section: %s -> says it could not load, not 'needs a charging session'", async (_name, arrange) => {
    arrange();
    m.getChargingCurveIntegralsV2.mockResolvedValue(curve);
    await render(<ChargingDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toEqual(["Charging sessions: could not be loaded for this period."]);
    expect(text()).not.toContain("needs a charging session");
  });

  it("statistics answered empty while economics is still in flight: still loading, no failure line (review of #284)", async () => {
    m.getStatistics.mockResolvedValue([]);
    let answerEconomics: (v: unknown) => void = () => {};
    m.getChargingEconomics.mockReturnValue(new Promise((resolve) => { answerEconomics = resolve; }));
    m.getChargingCurveIntegralsV2.mockResolvedValue(curve);
    await render(<ChargingDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).not.toContain("Charging sessions: could not be loaded for this period.");
    expect(text()).not.toContain("needs a charging session");
    await act(async () => { answerEconomics(economics([])); });
    expect(collapsed()).toContain("Charging sessions: needs a charging session in this period");
  });
});

const climate = {
  vehicle_id: "v1", baseline_kwh_100km: 16, heating_avg_kwh_100km: 20, cooling_avg_kwh_100km: null,
  heating_penalty_kwh_100km: 4, cooling_penalty_kwh_100km: null, trips_heating: 6, trips_cooling: 0, trips_off: 4,
  min_trips_threshold: 3, summary: "Heating adds about 4 kWh/100 km.",
  by_temperature: [{ temperature: 2, states: { HEATING: { avg_kwh_100km: 20, trip_count: 6 }, OFF: { avg_kwh_100km: 16, trip_count: 4 } } }],
};
const predictive = (byTemp: Record<string, number | null>) => ({
  current_soc_pct: 70, current_temp_celsius: 4, target_distance_km: 50, estimated_range_km: 250, predicted_arrival_soc_pct: 58,
  confidence_pct: 80, baseline_consumption_kwh_100km: 17, energy_needed_kwh: 8.5, message: "You will arrive with charge to spare.",
  consumption_by_temp: { cold: null, mild: null, optimal: null, hot: null, ...byTemp },
});

describe("Climate page", () => {
  it("climate penalty, HVAC isolation and consumption by temperature, each with the period", async () => {
    m.getClimatePenalty.mockResolvedValue(climate);
    m.getHVACIsolation.mockResolvedValue({
      summary: "Cold weather costs more in the city.",
      metrics: [{ speed_profile: "city", avg_speed_desc: "< 50 km/h", cold_trips: 4, optimal_trips: 5, optimal_kwh_100km: 15, cold_kwh_100km: 19, hvac_cost_kwh_100km: 4, message: "Pre-heat while plugged in." }],
    });
    m.getPredictiveSoc.mockResolvedValue(predictive({ cold: 21, optimal: 15 }));
    await render(<ClimateDashboard vehicleId="v1" dateRange={range} />);

    const t = text();
    expect(t).toContain("Climate Penalty Breakdown");
    expect(t).toContain("Heating Penalty");
    expect(t).toContain("HVAC & Auxiliary Power Isolation");
    expect(t).toContain("Consumption by Temperature");
    expect(collapsed()).toEqual([]);
    expect(m.getClimatePenalty).toHaveBeenCalledWith("v1", { fromDate: FROM, toDate: TO });
    expect(m.getHVACIsolation).toHaveBeenCalledWith("v1", { fromDate: FROM, toDate: TO });
    expect(m.getPredictiveSoc).toHaveBeenCalledWith("v1", FROM, TO);
  });

  it("trips with a climate state but no temperature rows keep the penalty figures; only the chart collapses", async () => {
    m.getClimatePenalty.mockResolvedValue({ ...climate, by_temperature: [] });
    m.getHVACIsolation.mockResolvedValue({ summary: "", metrics: [] });
    m.getPredictiveSoc.mockResolvedValue(predictive({}));
    await render(<ClimateDashboard vehicleId="v1" dateRange={range} />);
    expect(text()).toContain("Climate Penalty Breakdown");
    expect(text()).toContain("Heating Penalty");
    expect(text()).not.toContain("Consumption by Outside Temperature & HVAC State");
    expect(collapsed()[0]).toBe("Consumption by outside temperature: needs trips with an outside temperature reading in this period");
  });

  it("empty period: three quiet lines", async () => {
    m.getClimatePenalty.mockResolvedValue({ ...climate, trips_heating: 0, trips_off: 0, by_temperature: [] });
    m.getHVACIsolation.mockResolvedValue({ summary: "", metrics: [] });
    m.getPredictiveSoc.mockResolvedValue(predictive({}));
    await render(<ClimateDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toHaveLength(3);
    expect(collapsed()[0]).toMatch(/^Climate penalty: needs /);
    expect(collapsed()[1]).toMatch(/^HVAC isolation: needs /);
    expect(collapsed()[2]).toMatch(/^Consumption by temperature: needs /);
    expect(text()).not.toContain("Heating Penalty");
  });
});

describe("Arrival SoC page", () => {
  it("shows only the planner; the temperature chart moved to Climate", async () => {
    m.getPredictiveSoc.mockResolvedValue(predictive({ cold: 21, optimal: 15 }));
    await render(<PredictiveSocDashboard vehicleId="v1" dateRange={range} />);
    expect(text()).toContain("Predictive Arrival SoC");
    expect(text()).not.toContain("Consumption by Temperature");
  });
});

describe("Efficiency page", () => {
  it("speed × temperature, routes and elevation as three titled sections, each with the period", async () => {
    m.getSpeedTempMatrix.mockResolvedValue({
      grid: [{ speed_category: "city", speed_label: "City", temp_category: "cold", temp_label: "Cold", avg_kwh_100km: 18, trip_count: 3 }],
      speed_categories: ["city"], temp_categories: ["cold"], matrix_values: [[18]], trip_counts: [[3]],
    });
    m.getRouteEfficiency.mockResolvedValue({
      total_routes: 1,
      routes: [{ route_key: "Place A->Place B", start_location: "Place A", end_location: "Place B", trip_count: 3, avg_kwh_100km: 16, min_kwh_100km: 15, max_kwh_100km: 17, avg_temp_celsius: 5, total_distance_km: 60, efficiency_score: 80 }],
    });
    m.getElevationPenalty.mockResolvedValue({
      trips: [{ trip_id: 1, start_date: "2026-12-10T08:00:00Z", distance_km: 20, start_elevation_m: 100, end_elevation_m: 300, elevation_change_m: 200, uphill_kwh_per_100km: 5, downhill_kwh_per_100km: -1, net_energy_kwh: 0.8 }],
      summary: { total_trips: 1, total_uphill_kwh: 1, total_downhill_kwh: 0.2, net_energy_kwh: 0.8 },
    });
    await render(<EfficiencyDashboard vehicleId="v1" dateRange={range} />);

    const headings = [...host.querySelectorAll("section[data-stat-section] > div > h2")].map((h) => h.textContent);
    expect(headings).toEqual(["Speed × temperature", "Route efficiency", "Elevation"]);
    expect(text()).toContain("Ideal Cruising Speed Matrix");
    expect(text()).toContain("Route Efficiency Profiling");
    expect(text()).toContain("Uphill vs Downhill Energy per Trip");
    expect(m.getSpeedTempMatrix.mock.calls[0][1]).toBe(`?from_date=${encodeURIComponent(FROM)}&to_date=${encodeURIComponent(TO)}`);
    expect(m.getRouteEfficiency).toHaveBeenCalledWith("v1", FROM, TO);
    expect(m.getElevationPenalty).toHaveBeenCalledWith("v1", FROM, TO);
  });

  it("empty period: three quiet lines, no wall of 'no data'", async () => {
    m.getSpeedTempMatrix.mockResolvedValue({ grid: [], speed_categories: [], temp_categories: [], matrix_values: [], trip_counts: [] });
    m.getRouteEfficiency.mockResolvedValue({ routes: [], total_routes: 0 });
    m.getElevationPenalty.mockResolvedValue({ trips: [], summary: { total_trips: 0, total_uphill_kwh: 0, total_downhill_kwh: 0, net_energy_kwh: 0 } });
    await render(<EfficiencyDashboard vehicleId="v1" dateRange={range} />);
    expect(collapsed()).toEqual([
      "Speed × temperature: needs trips with a measured consumption and outside temperature in this period",
      "Route efficiency: needs repeated trips between the same places in this period",
      "Elevation: needs trips with start and end elevation in this period",
    ]);
    expect(host.querySelectorAll(".glass, [class*='Panel']").length).toBe(0);
  });
});
