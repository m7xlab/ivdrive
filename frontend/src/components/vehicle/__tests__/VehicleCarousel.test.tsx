import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { VehicleCarousel } from "../VehicleCarousel";

// React 19 act() in a plain DOM test environment.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const renders = [
  { url: "/a.png", viewType: "UNMODIFIED_EXTERIOR_FRONT" },
  { url: "/b.png", viewType: "EXTERIOR_SIDE" },
  { url: "/c.png", viewType: "INTERIOR_SIDE" },
];

// jsdom has no Element.scrollTo; the gallery calls it to keep the active thumbnail in view.
if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<VehicleCarousel renders={renders} />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const gallery = () => host.querySelector('[aria-roledescription="carousel"]') as HTMLElement;
const nextButton = () => host.querySelector('button[aria-label="Next image"]') as HTMLButtonElement;
const counter = () => gallery().textContent ?? "";
const pointer = (el: Element, type: string, clientX = 0) =>
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX })); });

describe("VehicleCarousel (review of #271)", () => {
  it("a drag that starts on an arrow advances exactly once (the click), not also as a swipe", () => {
    pointer(nextButton(), "pointerdown", 300);
    pointer(gallery(), "pointerup", 200);   // 100 px to the left: a swipe if the press had started one
    act(() => nextButton().click());
    expect(counter()).toContain("2 / 3");
  });

  it("a swipe on the image advances one image; a cancelled gesture does nothing", () => {
    pointer(gallery(), "pointerdown", 300);
    pointer(gallery(), "pointerup", 200);
    expect(counter()).toContain("2 / 3");
    pointer(gallery(), "pointerdown", 300);
    pointer(gallery(), "pointercancel");
    pointer(gallery(), "pointerup", 100);   // the stale start was cleared
    expect(counter()).toContain("2 / 3");
  });

  it("arrow keys navigate and wrap; the caption follows the image", () => {
    act(() => { gallery().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
    expect(counter()).toContain("3 / 3");
    expect(counter()).toContain("Interior side");
  });
});
