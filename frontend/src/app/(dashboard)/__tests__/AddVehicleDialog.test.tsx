import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// The dashboard page with its data and auth layers stubbed: only the Add Vehicle dialog matters here.
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: { display_name: "Test" } }) }));
vi.mock("@/lib/locale", () => ({ useLocale: () => ({ distanceLabel: "km", displayToKm: (v: number) => v }) }));
vi.mock("@/lib/api", () => ({ api: { addVehicle: vi.fn() } }));
vi.mock("@/lib/hooks/use-vehicles", () => ({
  useVehicles: () => ({ data: [], isLoading: false, refetch: () => {} }),
  useVehicleStatus: () => ({ data: null, isLoading: false }),
  useDeleteVehicle: () => ({ mutateAsync: async () => {} }),
}));
vi.mock("@/components/vehicle-card", () => ({ VehicleCard: () => null, CardSkeleton: () => null }));
vi.mock("@/components/auth-banner", () => ({
  AuthReauthBanner: () => null,
  AuthMethodPill: () => null,
  ConnectorErrorPill: () => null,
}));

import DashboardPage from "../page";
import { api } from "@/lib/api";
import { DIALOG_EXIT_MS } from "@/components/ui/Dialog";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const realMatchMedia = window.matchMedia;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  // Full motion, so the dialog really stays mounted for its exit.
  window.matchMedia = ((query: string) => ({
    matches: !query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<DashboardPage />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
});

const dialog = () => host.querySelector('[role="dialog"]') as HTMLElement | null;
const buttonByText = (scope: ParentNode, text: string) =>
  Array.from(scope.querySelectorAll("button")).find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
/** Type into a controlled input the way React sees it. */
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const openDialog = () => act(() => buttonByText(host, "Add Vehicle").click());
const inputs = () => Array.from(dialog()!.querySelectorAll("input")) as HTMLInputElement[];

describe("Add Vehicle dialog (review of #280: credential retention)", () => {
  it("drops the typed VIN and MyŠkoda password once the dialog has finished closing", () => {
    openDialog();
    const vin = inputs()[0];
    const password = inputs().find((i) => i.type === "password")!;
    type(vin, "TMBZZZ1Z2A3B4C5D6");
    type(password, "synthetic-secret");
    expect(password.value).toBe("synthetic-secret");

    act(() => buttonByText(dialog()!, "Cancel").click());
    // During the exit the panel is still there (that is the animation)...
    expect(dialog()!.dataset.state).toBe("closed");
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS); });
    // ...after it, the inputs are gone and nothing typed is left in the DOM.
    expect(dialog()).toBeNull();
    expect(host.querySelector('input[type="password"]')).toBeNull();
    expect(host.innerHTML).not.toContain("synthetic-secret");

    // Reopening shows an empty form: the state was dropped, not just hidden.
    openDialog();
    expect(inputs()[0].value).toBe("");
    expect(inputs().find((i) => i.type === "password")!.value).toBe("");
  });

  it("while the add request runs, Cancel and the X cannot close the dialog (review of #280)", async () => {
    let finish!: () => void;
    vi.mocked(api.addVehicle).mockImplementation(() => new Promise<never>((resolve) => { finish = resolve as () => void; }));
    openDialog();
    const byPlaceholder = (p: string) => dialog()!.querySelector(`input[placeholder="${p}"]`) as HTMLInputElement;
    type(byPlaceholder("Vehicle Identification Number"), "TMBZZZ1Z2A3B4C5D6");
    type(byPlaceholder("Skoda Connect email"), "user@example.com");
    type(byPlaceholder("Skoda Connect password"), "synthetic-secret");
    await act(async () => { dialog()!.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(api.addVehicle).toHaveBeenCalledTimes(1);

    const cancel = buttonByText(dialog()!, "Cancel");
    const close = dialog()!.querySelector('button[aria-label="Close"]') as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    expect(close.disabled).toBe(true);
    act(() => { cancel.click(); close.click(); });
    expect(dialog()!.dataset.state).toBe("open");

    await act(async () => { finish(); });
    expect(buttonByText(dialog()!, "Cancel").disabled).toBe(false);
  });

  it("closing with Escape drops the form too", () => {
    openDialog();
    type(inputs()[0], "TMBZZZ1Z2A3B4C5D6");
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS); });
    openDialog();
    expect(inputs()[0].value).toBe("");
  });
});
