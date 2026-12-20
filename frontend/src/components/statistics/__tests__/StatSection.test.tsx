import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { isSectionEmpty, SectionCollapsed, sectionFailedLine, sectionNeedsLine, StatSection } from "../StatSection";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

describe("empty-section collapse", () => {
  it("says what the section needs in one line", () => {
    expect(sectionNeedsLine("Charging curve", "a DC session with power samples in this period")).toBe(
      "Charging curve: needs a DC session with power samples in this period",
    );
  });

  it("says a failed load as a failure, not as missing data", () => {
    expect(sectionFailedLine("Charging sessions")).toBe("Charging sessions: could not be loaded for this period.");
    expect(sectionFailedLine("Charging sessions")).not.toContain("needs");
  });

  it("treats no response, or every collection empty, as empty", () => {
    expect(isSectionEmpty(null)).toBe(true);
    expect(isSectionEmpty(undefined, [1])).toBe(true);
    expect(isSectionEmpty({}, [])).toBe(true);
    expect(isSectionEmpty({}, [], null, undefined)).toBe(true);
    expect(isSectionEmpty({}, [], [1])).toBe(false);
    expect(isSectionEmpty({})).toBe(false);
  });

  it("renders a single quiet line with the muted token, no chart and no tiles", () => {
    act(() => root.render(<SectionCollapsed title="Elevation" needs="trips with start and end elevation in this period" />));
    const line = host.querySelector("[data-section-collapsed]");
    expect(line?.tagName).toBe("P");
    expect(line?.className).toContain("text-iv-muted");
    expect(host.textContent).toBe("Elevation: needs trips with start and end elevation in this period");
    expect(host.querySelector(".recharts-wrapper, .recharts-responsive-container")).toBeNull();
  });

  it("titles a section with a heading", () => {
    act(() => root.render(<StatSection id="x" title="Route efficiency"><p>body</p></StatSection>));
    const section = host.querySelector('section[data-stat-section="x"]');
    expect(section?.getAttribute("aria-label")).toBe("Route efficiency");
    expect(section?.querySelector("h2")?.textContent).toBe("Route efficiency");
  });
});
