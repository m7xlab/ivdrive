import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Car, Gauge, Route, Wind } from "lucide-react";

import { TabIndicator } from "../TabIndicator";
import { TabGroupBar } from "@/components/statistics/TabGroupBar";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no layout. Give every [data-tab-key] element a box: 100 px apart, 90 px wide, 32 tall.
const originals = new Map<string, PropertyDescriptor | undefined>();
const index = (el: HTMLElement) =>
  el.dataset.tabKey == null ? -1 : Array.from(el.parentElement!.querySelectorAll("[data-tab-key]")).indexOf(el);
const layout: Record<string, (el: HTMLElement) => number> = {
  offsetLeft: (el) => Math.max(0, index(el)) * 100,
  offsetTop: () => 4,
  offsetWidth: (el) => (index(el) >= 0 ? 90 : 0),
  offsetHeight: (el) => (index(el) >= 0 ? 32 : 0),
};

beforeAll(() => {
  for (const [prop, get] of Object.entries(layout)) {
    originals.set(prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop));
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get() { return get(this); } });
  }
});
afterAll(() => {
  for (const [prop, desc] of originals) if (desc) Object.defineProperty(HTMLElement.prototype, prop, desc);
});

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
});

const pill = (scope: ParentNode = host) => scope.querySelector('[data-testid="tab-indicator"]') as HTMLElement;

function Bar({ initial = "a" }: { initial?: string }) {
  const [active, setActive] = useState(initial);
  return (
    <div style={{ position: "relative" }}>
      <TabIndicator activeKey={active} />
      {["a", "b", "c"].map((k) => (
        <button type="button" key={k} data-tab-key={k} onClick={() => setActive(k)}>{k}</button>
      ))}
    </div>
  );
}

describe("TabIndicator", () => {
  it("sits under the selected tab on first paint without sliding in", () => {
    act(() => root.render(<Bar initial="b" />));
    expect(pill().style.transform).toBe("translate3d(100px, 4px, 0)");
    expect(pill().style.width).toBe("90px");
    expect(pill().style.opacity).toBe("1");
    expect(pill().dataset.animate).toBe("false");
  });

  it("slides to the newly selected tab", () => {
    act(() => root.render(<Bar />));
    expect(pill().style.transform).toBe("translate3d(0px, 4px, 0)");
    const third = host.querySelectorAll("button")[2];
    act(() => third.click());
    expect(pill().style.transform).toBe("translate3d(200px, 4px, 0)");
    expect(pill().dataset.animate).toBe("true");
  });

  it("is decorative: hidden from assistive tech and not clickable", () => {
    act(() => root.render(<Bar />));
    expect(pill().getAttribute("aria-hidden")).toBe("true");
    expect(pill().className).toContain("pointer-events-none");
  });
});

describe("statistics tab groups (TabGroupBar)", () => {
  const groupA = [
    { id: "trips", label: "Trips", icon: Route },
    { id: "movement", label: "Movement", icon: Car },
  ];
  const groupB = [
    { id: "driving", label: "Driving", icon: Gauge },
    { id: "hvac", label: "HVAC", icon: Wind },
  ];

  function Shell() {
    const [active, setActive] = useState("trips");
    return (
      <>
        <div data-group="a"><TabGroupBar tabs={groupA} activeTab={active} onSelect={setActive} /></div>
        <div data-group="b"><TabGroupBar tabs={groupB} activeTab={active} onSelect={setActive} /></div>
      </>
    );
  }
  const group = (g: string) => host.querySelector(`[data-group="${g}"]`) as HTMLElement;

  it("moves the pill within a group and hands it over between groups", () => {
    act(() => root.render(<Shell />));
    expect(pill(group("a")).style.transform).toBe("translate3d(0px, 4px, 0)");
    expect(pill(group("b")).style.opacity).toBe("0");

    act(() => (group("a").querySelectorAll("button")[1] as HTMLButtonElement).click());
    expect(pill(group("a")).style.transform).toBe("translate3d(100px, 4px, 0)");
    expect(pill(group("a")).dataset.animate).toBe("true");

    act(() => (group("b").querySelectorAll("button")[1] as HTMLButtonElement).click());
    expect(pill(group("a")).style.opacity).toBe("0");
    // Fades out where it was: box and position untouched (review of #280).
    expect(pill(group("a")).style.transform).toBe("translate3d(100px, 4px, 0)");
    expect(pill(group("a")).style.width).toBe("90px");
    // Appears in place in the other group: no flight across the page.
    expect(pill(group("b")).style.transform).toBe("translate3d(100px, 4px, 0)");
    expect(pill(group("b")).dataset.animate).toBe("false");
    expect(group("b").querySelectorAll("button")[1].getAttribute("aria-current")).toBe("page");
  });
});
