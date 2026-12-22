import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { user } = vi.hoisted(() => ({
  user: {
    user_id: "u1", email: "user@example.com", display_name: "User", vehicle_name: "Car",
    user_vehicle_id: "veh-1", is_superuser: false,
    tier_override: null, pdf_enabled_override: null, alerts_enabled_override: null,
    has_override: false, note: null, override_updated_at: null,
    effective_tier: "free", effective_pdf_enabled: false,
    eligibility: { eligible: false, reasons: [] },
    latest_soh_pct: null, latest_confidence: null, latest_computed_at: null,
    min_confidence_required: 0, battery_capacity_kwh: null, last_sent_at: null,
  },
}));

vi.mock("@/lib/api", () => ({
  api: {
    adminListBatteryTiers: vi.fn().mockResolvedValue([]),
    adminListBatteryUsers: vi.fn().mockResolvedValue([user]),
    adminListBatteryReports: vi.fn().mockResolvedValue([]),
    adminGetBatteryUsageSummary: vi.fn().mockResolvedValue(null),
  },
}));
vi.mock("@/components/ui/feedback", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
  useConfirm: () => () => Promise.resolve(true),
}));

import { BatteryPassportPanel } from "../BatteryPassportPanel";

let host: HTMLDivElement;
let root: Root;
let scrollSpy: ReturnType<typeof vi.fn>;
let focusSpy: ReturnType<typeof vi.fn>;
const realScroll = Element.prototype.scrollIntoView;
const realFocus = HTMLElement.prototype.focus;

beforeEach(() => {
  scrollSpy = vi.fn();
  Element.prototype.scrollIntoView = scrollSpy as unknown as typeof Element.prototype.scrollIntoView;
  focusSpy = vi.fn();
  HTMLElement.prototype.focus = focusSpy as unknown as typeof HTMLElement.prototype.focus;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Element.prototype.scrollIntoView = realScroll;
  HTMLElement.prototype.focus = realFocus;
});

const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const btn = (text: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

describe("Battery Passport Override editor (#297)", () => {
  it("opening Override scrolls the editor into view", async () => {
    await act(async () => { root.render(<BatteryPassportPanel />); });
    await flush();
    const override = btn("Override");
    expect(override).toBeTruthy();
    act(() => override!.click());
    expect(scrollSpy).toHaveBeenCalled();
    expect(focusSpy).toHaveBeenCalled();  // keyboard focus moves into the editor
    // the active editor renders with the cyan border
    expect(host.innerHTML).toContain("border-iv-cyan/40");
  });
});
