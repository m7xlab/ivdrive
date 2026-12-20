import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { CapabilitiesConsole } from "../CapabilitiesConsole";

// React 19 act() in a plain DOM test environment.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Synthetic capability ids, the shape the connector reports.
const caps = [
  { id: "AIR_CONDITIONING", statuses: [] },
  { id: "CHARGING", statuses: [] },
  { id: "PLUG_AND_CHARGE", statuses: ["LICENSE_EXPIRED"] },
  { id: "HONK_AND_FLASH", statuses: [] },
  { id: "DEPARTURE_TIMERS", statuses: [] },
  { id: "WEB_RADIO", statuses: ["DISABLED_BY_USER"] },
  { id: "SOMETHING_NEW", statuses: [] },
];

const originalMatchMedia = window.matchMedia;

function setReducedMotion(reduce: boolean | null) {
  if (reduce === null) {
    (window as unknown as { matchMedia?: unknown }).matchMedia = undefined;
    return;
  }
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduce") ? reduce : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.matchMedia = originalMatchMedia;
});

const render = (list: typeof caps | null = caps) =>
  act(() => root.render(<CapabilitiesConsole capabilities={list} />));
const tiles = () => Array.from(host.querySelectorAll<HTMLLIElement>("li[data-capability]"));
const tile = (id: string) => host.querySelector<HTMLLIElement>(`li[data-capability="${id}"]`)!;

describe("CapabilitiesConsole", () => {
  it("shows every feature straight away: no button, no collapsed section", () => {
    setReducedMotion(false);
    render();
    expect(tiles()).toHaveLength(caps.length);
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("details")).toBeNull();
    expect(host.textContent).toContain("Features & Capabilities");
    expect(host.querySelector("[data-readout]")?.textContent).toBe("5 of 7 active");
    expect(host.textContent).toContain("2 conditional");
    expect(tile("AIR_CONDITIONING").textContent).toContain("Air conditioning");
    expect(tile("HONK_AND_FLASH").textContent).toContain("Honk and flash");
  });

  it("amber features carry an amber LED and their reason, and sort first in their section", () => {
    setReducedMotion(false);
    render();
    const pnc = tile("PLUG_AND_CHARGE");
    expect(pnc.dataset.state).toBe("conditional");
    expect(pnc.querySelector("[data-reason]")?.textContent).toBe("Licence expired");
    expect(pnc.querySelector(".iv-led")?.getAttribute("data-tone")).toBe("amber");
    expect(pnc.title).toBe("Plug and charge: Licence expired");
    expect(tile("WEB_RADIO").querySelector("[data-reason]")?.textContent).toBe("Turned off by the user");

    // Found by attribute value: jsdom's selector engine trips over "&" inside an attribute selector.
    const energy = Array.from(host.querySelectorAll('[role="group"]')).find(
      (g) => g.getAttribute("aria-label") === "Charging & energy",
    )!;
    const ids = Array.from(energy.querySelectorAll("li")).map((li) => li.dataset.capability);
    expect(ids).toEqual(["PLUG_AND_CHARGE", "CHARGING"]);

    const ac = tile("AIR_CONDITIONING");
    expect(ac.dataset.state).toBe("active");
    expect(ac.querySelector("[data-reason]")).toBeNull();
    expect(ac.querySelector(".iv-led")?.getAttribute("data-tone")).toBe("green");
  });

  it("announces each tile's state once: the LED label, no duplicate hidden text (review of #286)", () => {
    setReducedMotion(false);
    render();
    for (const li of tiles()) {
      const labels = Array.from(li.querySelectorAll("[aria-label]")).map((el) => el.getAttribute("aria-label"));
      const hidden = Array.from(li.querySelectorAll(".sr-only")).map((el) => el.textContent);
      const said = [...labels, ...hidden].filter((t) => t === "Active" || t === "Conditional");
      expect(said).toHaveLength(1);
    }
  });

  it("staggers the tiles under full motion", () => {
    setReducedMotion(false);
    render();
    expect(host.querySelector(".iv-console")?.getAttribute("data-motion")).toBe("full");
    const delays = tiles().map((li) => li.style.getPropertyValue("--iv-delay"));
    expect(delays[0]).toBe("0ms");
    expect(new Set(delays).size).toBe(caps.length);
  });

  it("reduced motion: no stagger delays, the console is marked for a plain fade", () => {
    setReducedMotion(true);
    render();
    expect(host.querySelector(".iv-console")?.getAttribute("data-motion")).toBe("reduce");
    for (const li of tiles()) expect(li.style.getPropertyValue("--iv-delay")).toBe("");
    expect(tiles()).toHaveLength(caps.length);
  });

  it("where motion cannot be read, nothing is staggered either", () => {
    setReducedMotion(null);
    render();
    expect(host.querySelector(".iv-console")?.getAttribute("data-motion")).toBe("unknown");
    for (const li of tiles()) expect(li.style.getPropertyValue("--iv-delay")).toBe("");
  });

  it("renders nothing without capabilities", () => {
    render(null);
    expect(host.innerHTML).toBe("");
  });
});
