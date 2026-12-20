import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Car } from "lucide-react";

vi.mock("@/lib/locale", () => ({
  useLocale: () => ({
    formatTemp: (c: number) => `${c} °C`,
    formatDistance: (km: number) => `${km} km`,
    formatConsumption: (v: number | null) => (v == null ? "--" : `${v} kWh/100 km`),
    kwhPer100ToDisplay: (v: number) => v,
    consumptionLabel: "kWh/100 km",
  }),
}));
vi.mock("@/lib/api", () => ({ api: { getHVACCost: vi.fn() } }));

import { KpiCard } from "@/components/statistics/KpiCard";
import { ChargingMixCard, ColdWeatherCard, OverviewSection, TripTypesCard } from "@/components/statistics/OverviewDetailCards";
import { HVACCostCard, hvacTopMetric, useHVACTopMetric, type HVACMetric } from "@/components/statistics/HVACCostCard";
import { api } from "@/lib/api";
import { StatCard } from "@/components/ui/StatCard";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // Radix positions the popover with a ResizeObserver, which jsdom lacks.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

function render(ui: React.ReactNode) {
  act(() => root.render(ui));
}

const metric = (over: Partial<HVACMetric> = {}): HVACMetric => ({
  band: "-10-0°C",
  representative_temp_celsius: -5,
  avg_kwh_100km: 24,
  reference_kwh_100km: 18,
  hvac_cost_kwh_100km: 6,
  trip_count: 12,
  message: "",
  ...over,
});

describe("info button", () => {
  it("sits at the bottom of a KPI card, as a button, not a hover-only title", () => {
    render(<KpiCard title="Distance" bgIcon={<Car size={72} />} value="120" unit="km" context="based on 4 trips" how="Sum of trip distances." />);
    const card = host.querySelector('[data-testid="kpi-card"]')!;
    const button = card.querySelector('button[data-testid="info-tip"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.getAttribute("aria-label")).toBe("How Distance is calculated");
    expect(button.className).toContain("bottom-2");
    expect(button.className).toContain("right-2");
    // It comes after the value and the context, not in the header next to the corner icon.
    expect(card.lastElementChild).toBe(button);
    expect(card.querySelector("[title]")).toBeNull();
  });

  it("opens the explanation on a tap or click and closes on Escape", () => {
    render(<KpiCard title="Trips" value="4" how="Trips that started in the period." />);
    const button = host.querySelector('button[data-testid="info-tip"]') as HTMLButtonElement;
    expect(document.querySelector('[data-testid="info-tip-content"]')).toBeNull();
    act(() => button.click());
    const content = document.querySelector('[data-testid="info-tip-content"]');
    expect(content?.textContent).toBe("Trips that started in the period.");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("is reachable with the keyboard", () => {
    render(<KpiCard title="Trips" value="4" how="x" />);
    const button = host.querySelector('button[data-testid="info-tip"]') as HTMLButtonElement;
    expect(button.type).toBe("button");
    expect(button.tabIndex).toBe(0);
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
  });

  it("stays a hover title at the top for other StatCard callers", () => {
    render(<StatCard label="Range" value="195" how="Range at 100 %" />);
    expect(host.querySelector('button[data-testid="info-tip"]')).toBeNull();
    expect(host.querySelector('[title="Range at 100 %"]')).not.toBeNull();
  });

  it("is on every detail card, in the footer at the bottom right", () => {
    render(
      <>
        <ChargingMixCard total={8} acPercent={75} dcPercent={25} />
        <ColdWeatherCard penaltyPct={18} coldTrips={10} warmTrips={6} coldEff={21} warmEff={17.8} />
        <HVACCostCard metric={metric()} />
        <TripTypesCard trips={16} shortPct={50} mediumPct={44} longPct={6} />
      </>,
    );
    for (const id of ["detail-charging-mix", "detail-cold-weather", "detail-hvac-cost", "detail-trip-types"]) {
      const card = host.querySelector(`[data-testid="${id}"]`)!;
      expect(card, id).not.toBeNull();
      const footer = card.lastElementChild!;
      const button = footer.querySelector('button[data-testid="info-tip"]');
      expect(button, id).not.toBeNull();
      expect(footer.lastElementChild).toBe(button);
    }
  });
});

describe("detail cards", () => {
  it("say what each one counts", () => {
    render(<ColdWeatherCard penaltyPct={18} coldTrips={10} warmTrips={6} coldEff={21} warmEff={17.8} />);
    expect(host.textContent).toContain("+18%");
    expect(host.textContent).toContain("16 trips compared");
    expect(host.textContent).not.toContain("no data");
  });

  it("HVAC shows the costliest band and nothing when no band costs anything", () => {
    expect(hvacTopMetric(null)).toBeNull();
    expect(hvacTopMetric({ metrics: [metric({ hvac_cost_kwh_100km: 0 })], reference_band: "", reference_kwh_100km: null, summary: "" })).toBeNull();
    const top = hvacTopMetric({
      metrics: [metric({ band: "0-10°C", hvac_cost_kwh_100km: 2 }), metric({ band: "<-10°C", hvac_cost_kwh_100km: 7 })],
      reference_band: "",
      reference_kwh_100km: 18,
      summary: "",
    });
    expect(top?.band).toBe("<-10°C");
  });
});

describe("useHVACTopMetric", () => {
  const getHVACCost = api.getHVACCost as unknown as ReturnType<typeof vi.fn>;
  const ok = { metrics: [metric()], reference_band: "", reference_kwh_100km: 18, summary: "" };
  let seen: ReturnType<typeof useHVACTopMetric>[] = [];

  function Probe({ id, enabled }: { id: string; enabled: boolean }) {
    seen.push(useHVACTopMetric(id, enabled));
    return null;
  }
  const last = () => seen[seen.length - 1];
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    seen = [];
    getHVACCost.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.mocked(console.error).mockRestore();
  });

  it("does not fetch until the tab is open, then fetches once per vehicle", async () => {
    getHVACCost.mockResolvedValue(ok);
    render(<Probe id="v1" enabled={false} />);
    await flush();
    expect(getHVACCost).not.toHaveBeenCalled();
    expect(last()).toEqual({ loading: true, failed: false, metric: null });

    render(<Probe id="v1" enabled />);
    await flush();
    expect(getHVACCost).toHaveBeenCalledTimes(1);
    expect(last().loading).toBe(false);
    expect(last().metric?.band).toBe("-10-0°C");

    // Closing and reopening the tab does not fetch the same vehicle again.
    render(<Probe id="v1" enabled={false} />);
    render(<Probe id="v1" enabled />);
    await flush();
    expect(getHVACCost).toHaveBeenCalledTimes(1);

    render(<Probe id="v2" enabled />);
    expect(last().loading).toBe(true);
    await flush();
    expect(getHVACCost).toHaveBeenCalledTimes(2);
    expect(getHVACCost).toHaveBeenLastCalledWith("v2");
  });

  it("reports a failed request, does not cache it, and retries when the tab opens again", async () => {
    getHVACCost.mockRejectedValueOnce(new Error("503"));
    render(<Probe id="v1" enabled />);
    await flush();
    expect(last()).toEqual({ loading: false, failed: true, metric: null });
    // No retry loop while the tab stays open.
    await flush();
    expect(getHVACCost).toHaveBeenCalledTimes(1);

    getHVACCost.mockResolvedValueOnce(ok);
    render(<Probe id="v1" enabled={false} />);
    render(<Probe id="v1" enabled />);
    await flush();
    expect(getHVACCost).toHaveBeenCalledTimes(2);
    expect(last().failed).toBe(false);
    expect(last().metric?.band).toBe("-10-0°C");
  });
});

describe("OverviewSection", () => {
  const card = (key: string) => ({ key, node: <div>{key}</div> });

  it("renders nothing when no card is visible", () => {
    render(<OverviewSection id="details" title="Details" cols={{ base: 1, md: 2, xl: 4 }} cards={[]} />);
    expect(host.innerHTML).toBe("");
  });

  it("spans the cards so every row is full (5 cards: 3 + 2 on wide screens)", () => {
    render(<OverviewSection id="driving" title="Driving" cols={{ base: 2, md: 3, xl: 4 }} cards={["a", "b", "c", "d", "e"].map(card)} />);
    const section = host.querySelector('[data-testid="overview-section-driving"]')!;
    expect(section.querySelector("h3")?.textContent).toBe("Driving");
    expect(section.getAttribute("aria-labelledby")).toBe("overview-section-driving");
    const cells = Array.from(section.querySelectorAll("[data-card]"));
    expect(cells.map((c) => c.getAttribute("data-card"))).toEqual(["a", "b", "c", "d", "e"]);
    expect(cells.map((c) => c.className.match(/xl:col-span-\d+/)?.[0])).toEqual([
      "xl:col-span-4", "xl:col-span-4", "xl:col-span-4", "xl:col-span-6", "xl:col-span-6",
    ]);
  });
});
