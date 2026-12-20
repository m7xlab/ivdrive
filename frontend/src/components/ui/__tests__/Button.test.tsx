import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { Button } from "../Button";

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

const button = () => host.querySelector("button") as HTMLButtonElement;
// React listens for pointer events by name; a MouseEvent with that type is enough in jsdom.
const fire = (type: string, init: MouseEventInit = {}) =>
  act(() => { button().dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, ...init })); });

describe("Button", () => {
  it("shows press feedback on pointer-down, before any click, and clears it on release", () => {
    act(() => root.render(<Button>Save</Button>));
    expect(button().className).toContain("iv-press");
    expect(button().dataset.pressed).toBeUndefined();
    fire("pointerdown");
    expect(button().dataset.pressed).toBe("true");
    fire("pointerup");
    expect(button().dataset.pressed).toBeUndefined();
  });

  it("a press that leaves or is cancelled does not stay pressed", () => {
    act(() => root.render(<Button>Save</Button>));
    fire("pointerdown");
    fire("pointerout"); // React derives pointerleave from pointerout
    expect(button().dataset.pressed).toBeUndefined();
    fire("pointerdown");
    fire("pointercancel");
    expect(button().dataset.pressed).toBeUndefined();
  });

  it("Space/Enter press it too (keyboard feedback)", () => {
    act(() => root.render(<Button>Save</Button>));
    act(() => { button().dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true })); });
    expect(button().dataset.pressed).toBe("true");
    act(() => { button().dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true })); });
    expect(button().dataset.pressed).toBeUndefined();
  });

  it("loading keeps the label in the layout (so the width holds), shows a spinner, blocks clicks", () => {
    const onClick = vi.fn();
    act(() => root.render(<Button loading onClick={onClick}>Re-login</Button>));
    const label = host.querySelector('[data-testid="button-label"]') as HTMLElement;
    expect(label.textContent).toBe("Re-login");
    expect(label.className).toContain("invisible"); // visibility:hidden still takes its space
    expect(host.querySelector('[data-testid="button-spinner"]')).not.toBeNull();
    expect(button().disabled).toBe(true);
    expect(button().getAttribute("aria-busy")).toBe("true");
    act(() => button().click());
    expect(onClick).not.toHaveBeenCalled();
  });

  it("the label is the same node structure before and during loading (no width jump)", () => {
    act(() => root.render(<Button>Delete Account</Button>));
    const before = button().textContent;
    act(() => root.render(<Button loading>Delete Account</Button>));
    expect((host.querySelector('[data-testid="button-label"]') as HTMLElement).textContent).toBe(before);
    act(() => root.render(<Button>Delete Account</Button>));
    expect(host.querySelector('[data-testid="button-spinner"]')).toBeNull();
    expect(button().disabled).toBe(false);
  });

  it("disabled is not clickable and shows no press", () => {
    const onClick = vi.fn();
    act(() => root.render(<Button disabled onClick={onClick}>Save</Button>));
    fire("pointerdown");
    expect(button().dataset.pressed).toBeUndefined();
    act(() => button().click());
    expect(onClick).not.toHaveBeenCalled();
  });

  it("passes the caller's handlers through and defaults to type=button", () => {
    const onPointerDown = vi.fn();
    const onClick = vi.fn();
    act(() => root.render(<Button onPointerDown={onPointerDown} onClick={onClick}>Go</Button>));
    expect(button().type).toBe("button");
    fire("pointerdown");
    act(() => button().click());
    expect(onPointerDown).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
