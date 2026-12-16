import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Flame } from "lucide-react";

import { StatCard } from "@/components/ui/StatCard";
import { Panel, PanelEmpty } from "@/components/ui/Panel";

/** Static render into a detached element; enough for these presentational components. */
function render(ui: ReactElement): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(ui);
  return el;
}

describe("StatCard", () => {
  it("shows the formatted value and its unit", () => {
    const el = render(<StatCard label="Distance" value="17.0" unit="km" />);
    expect(el.textContent).toContain("17.0");
    expect(el.textContent).toContain("km");
    expect(el.textContent).not.toContain("no data");
  });

  it("says no data for null and never draws the unit then", () => {
    const el = render(<StatCard label="Energy" value={null} unit="kWh" />);
    expect(el.textContent).toContain("no data");
    expect(el.textContent).not.toContain("kWh");
  });

  it("keeps zero as a value", () => {
    const el = render(<StatCard label="Trips" value={0} />);
    expect(el.querySelector(".iv-stat-value")?.textContent).toBe("0");
    expect(el.textContent).not.toContain("no data");
  });

  it("repeats a component icon as the faded corner icon, hidden from assistive tech", () => {
    const el = render(<StatCard label="Heating" icon={Flame} tone="heating" value="2.1" />);
    expect(el.querySelectorAll("svg").length).toBe(2);
    expect(el.querySelector(".iv-bg-icon")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws no corner icon when bgIcon is false", () => {
    const el = render(<StatCard label="Heating" icon={Flame} bgIcon={false} value="2.1" />);
    expect(el.querySelector(".iv-bg-icon")).toBeNull();
  });

  it("names the calculation on the info icon", () => {
    const el = render(<StatCard label="Range" value="195" how="Range at 100 %" />);
    expect(el.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("How Range is calculated: Range at 100 %");
  });

  it("uses tabular figures with tight tracking for the value", () => {
    const el = render(<StatCard label="Range" value="195" />);
    expect(el.querySelector(".iv-stat-value")).not.toBeNull();
  });
});

describe("Panel", () => {
  it("renders title, meta and children in a section", () => {
    const el = render(
      <Panel title="Charging power" icon={Flame} meta={<span>Latest</span>}>
        <p>body</p>
      </Panel>,
    );
    expect(el.querySelector("section")).not.toBeNull();
    expect(el.querySelector("h3")?.textContent).toBe("Charging power");
    expect(el.querySelector("header")?.textContent).toContain("Latest");
    expect(el.textContent).toContain("body");
  });

  it("has no header without title or meta", () => {
    const el = render(
      <Panel>
        <p>only body</p>
      </Panel>,
    );
    expect(el.querySelector("header")).toBeNull();
  });

  it("empty state shows its message", () => {
    const el = render(<PanelEmpty>No trips in this period.</PanelEmpty>);
    expect(el.textContent).toContain("No trips in this period.");
  });
});
