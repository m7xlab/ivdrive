import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { StatCard } from "../StatCard";
import { COUNT_UP_MS } from "@/lib/motion/countUp";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function stubMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduce") ? reduce : !reduce,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}
const realMatchMedia = window.matchMedia;

// A controllable animation clock.
let frames: FrameRequestCallback[] = [];
function runFrame(at: number) {
  const due = frames;
  frames = [];
  act(() => { for (const cb of due) cb(at); });
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  window.matchMedia = realMatchMedia;
});

const counting = () => host.querySelector('[data-testid="stat-count-up"]');
const valueText = () => (host.querySelector(".iv-stat-value") as HTMLElement).textContent;
const card = (value: string | null) => act(() => root.render(<StatCard label="Distance" value={value} unit="km" />));

describe("StatCard count-up", () => {
  it("counts the first value up from zero and lands on the exact text", () => {
    stubMotion(false);
    card("1,234.5");
    expect(counting()).not.toBeNull();
    // The final value is in the DOM for width and screen readers; the visible digits start at 0.
    const visible = counting()!.querySelector('[aria-hidden="true"]')!;
    expect(visible.textContent).toBe("0.0");
    expect(counting()!.querySelector(".sr-only")!.textContent).toBe("1,234.5");
    runFrame(0);
    runFrame(COUNT_UP_MS / 4);
    const mid = Number(visible.textContent!.replace(/,/g, ""));
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1234.5);
    runFrame(COUNT_UP_MS);
    expect(counting()).toBeNull();
    expect(valueText()).toBe("1,234.5");
  });

  it("never counts on a refresh: a later value is shown as is", () => {
    stubMotion(false);
    card("100");
    runFrame(0);
    runFrame(COUNT_UP_MS);
    card("120");
    expect(counting()).toBeNull();
    expect(valueText()).toBe("120");
  });

  it("a refresh landing mid-count stops the count and shows the new value", () => {
    stubMotion(false);
    card("100");
    runFrame(0);
    runFrame(100);
    card("130");
    expect(counting()).toBeNull();
    expect(valueText()).toBe("130");
  });

  it("waits for real data: loading (no value) then the first value counts", () => {
    stubMotion(false);
    card(null);
    expect(counting()).toBeNull();
    card("42");
    expect(counting()).not.toBeNull();
  });

  it("is off under reduced motion", () => {
    stubMotion(true);
    card("1,234");
    expect(counting()).toBeNull();
    expect(valueText()).toBe("1,234");
  });

  it("is off where the preference cannot be read (no matchMedia)", () => {
    card("1,234");
    expect(counting()).toBeNull();
    expect(valueText()).toBe("1,234");
  });

  it("leaves non-numeric values alone and can be switched off", () => {
    stubMotion(false);
    card("1h 20m");
    expect(counting()).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(<StatCard label="x" value="55" countUp={false} />));
    expect(counting()).toBeNull();
  });
});
