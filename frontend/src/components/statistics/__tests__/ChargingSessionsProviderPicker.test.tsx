import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const createChargingSession = vi.fn();
const updateChargingSession = vi.fn();
const mergeChargingProviders = vi.fn();
const getChargingProviders = vi.fn();
const getAnalyticsChargingSessions = vi.fn();

vi.mock("@/lib/api", () => ({
  ApiError: class ApiError extends Error {
    status = 0;
  },
  api: {
    getAnalyticsChargingSessions: (...a: unknown[]) => getAnalyticsChargingSessions(...a),
    getChargingProviders: (...a: unknown[]) => getChargingProviders(...a),
    createChargingSession: (...a: unknown[]) => createChargingSession(...a),
    updateChargingSession: (...a: unknown[]) => updateChargingSession(...a),
    mergeChargingProviders: (...a: unknown[]) => mergeChargingProviders(...a),
    getChargingPlans: () => Promise.resolve([]),
    getGeofences: () => Promise.resolve([]),
    suggestChargingSessionCost: () => Promise.resolve({ plan_id: null }),
    coordKey: (a: number, b: number) => `${a},${b}`,
    peekReverseGeocode: () => null,
    reverseGeocode: () => Promise.resolve(null),
  },
}));
vi.mock("@/lib/locale", () => ({
  useLocale: () => ({
    currency: "EUR",
    fromEur: (x: number | null) => x,
    toEur: (x: number | null) => x,
    formatMoneyFromEur: (x: number | null) => `${x}`,
  }),
}));
vi.mock("@/components/ui/feedback", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import { ChargingSessionsDashboard } from "../ChargingSessionsDashboard";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION = {
  id: 7, session_start: "2026-12-01T08:00:00Z", session_end: "2026-12-01T09:00:00Z", start_level: 20, end_level: 80,
  energy_kwh: 40, actual_cost_eur: 10, provider_name: "Old Name", charging_plan_id: null, place_manual: false,
};

let host: HTMLDivElement;
let root: Root;

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(async () => {
  getAnalyticsChargingSessions.mockResolvedValue([SESSION]);
  getChargingProviders.mockResolvedValue([
    { provider_key: "providera", name: "ProviderA", sessions_count: 9, last_used: null },
    { provider_key: "home", name: "Home", sessions_count: 3, last_used: null },
  ]);
  createChargingSession.mockResolvedValue({ status: "success" });
  updateChargingSession.mockResolvedValue({ status: "success" });
  mergeChargingProviders.mockResolvedValue({ name: "ProviderA", sessions_updated: 3 });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<ChargingSessionsDashboard vehicleId="v1" />));
  await flush();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === text)!;
const provider = () => host.querySelector<HTMLInputElement>("#cs-provider-name")!;
const submit = async () => {
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await flush();
};

describe("Charging session provider picker", () => {
  it("a new charge sends the provider picked from the list", async () => {
    expect(getChargingProviders).toHaveBeenCalledWith("v1");
    act(() => button("Add charge").click());
    setValue(host.querySelector<HTMLInputElement>("#cs-start")!, "2026-12-02T10:00");
    setValue(provider(), "ho");
    act(() => {
      provider().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    act(() => {
      provider().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(provider().value).toBe("Home");
    await submit();
    expect(createChargingSession).toHaveBeenCalledTimes(1);
    expect(createChargingSession.mock.calls[0][1].provider_name).toBe("Home");
  });

  it("an edit sends the cleaned new name, and an emptied field clears it", async () => {
    // Saving other fields leaves the provider out, so the server never re-spells it (review of #291).
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Delete charge"]')!.previousElementSibling!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await flush();
    expect(provider().value).toBe("Old Name");
    setValue(host.querySelector<HTMLInputElement>("#cs-cost-eur")!, "12");
    await submit();
    expect(updateChargingSession.mock.calls[0][2]).not.toHaveProperty("provider_name");
    expect(updateChargingSession.mock.calls[0][2].actual_cost_eur).toBe(12);
    updateChargingSession.mockClear();

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Delete charge"]')!.previousElementSibling!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await flush();
    setValue(provider(), "  Brand   New ");
    await submit();
    expect(updateChargingSession.mock.calls[0][2].provider_name).toBe("Brand New");

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Delete charge"]')!.previousElementSibling!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await flush();
    setValue(provider(), "   ");
    await submit();
    expect(updateChargingSession.mock.calls[1][2].provider_name).toBe("");
  });

  it("merges one provider into another after a confirm", async () => {
    act(() => button("Merge providers").click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-labelledby")).toBe("provider-merge-title");
    const [from, into] = Array.from(dialog.querySelectorAll<HTMLSelectElement>("select"));
    act(() => {
      from.value = "home";
      from.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => {
      into.value = "providera";
      into.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => button("Continue").click());
    expect(dialog.textContent).toContain("Rename 3 charges from Home to ProviderA?");
    expect(mergeChargingProviders).not.toHaveBeenCalled();
    await act(async () => button("Merge").click());
    await flush();
    expect(mergeChargingProviders).toHaveBeenCalledWith("v1", "Home", "ProviderA");
    expect(getChargingProviders).toHaveBeenCalledTimes(2);       // refreshed after the merge
  });
});
