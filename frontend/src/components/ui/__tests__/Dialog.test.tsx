import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { Dialog, DIALOG_EXIT_MS } from "../Dialog";
import { REDUCED_FADE_MS } from "@/lib/motion/preference";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** jsdom has no matchMedia; install one answering prefers-reduced-motion. */
function stubMotion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduce") ? reduce : !reduce,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}
const realMatchMedia = window.matchMedia;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
});

const dialog = () => host.querySelector('[role="dialog"]') as HTMLElement | null;
const render = (open: boolean, onClose = () => {}, dismissible = true) =>
  act(() =>
    root.render(
      <Dialog open={open} onClose={onClose} dismissible={dismissible} labelledBy="t">
        <h2 id="t">Delete Vehicle</h2>
        <button type="button">Cancel</button>
      </Dialog>,
    ),
  );

describe("Dialog", () => {
  it("opens as a labelled modal dialog in the open state", () => {
    render(true);
    expect(dialog()).not.toBeNull();
    expect(dialog()!.getAttribute("aria-modal")).toBe("true");
    expect(dialog()!.getAttribute("aria-labelledby")).toBe("t");
    expect(dialog()!.dataset.state).toBe("open");
    expect(dialog()!.className).toContain("iv-dialog");
  });

  it("plays its exit along the same path before unmounting (full motion)", () => {
    stubMotion(false);
    render(true);
    render(false);
    // Still there, in the closed state (scales back to 0.96 and fades), and ignoring the pointer.
    expect(dialog()!.dataset.state).toBe("closed");
    expect((host.firstElementChild as HTMLElement).className).toContain("pointer-events-none");
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS - 1); });
    expect(dialog()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(dialog()).toBeNull();
  });

  it("reopening during the exit turns it around instead of finishing the exit", () => {
    stubMotion(false);
    render(true);
    render(false);
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS / 2); });
    render(true);
    expect(dialog()!.dataset.state).toBe("open");
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS * 2); });
    expect(dialog()).not.toBeNull();
  });

  it("reduced motion: a short cross-fade exit", () => {
    stubMotion(true);
    render(true);
    render(false);
    expect(dialog()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(REDUCED_FADE_MS); });
    expect(dialog()).toBeNull();
  });

  it("onExited fires once, after the exit has finished (review of #280)", () => {
    stubMotion(false);
    const onExited = vi.fn();
    const show = (open: boolean) =>
      act(() => root.render(<Dialog open={open} onExited={onExited} label="x"><p>x</p></Dialog>));
    show(true);
    show(false);
    expect(onExited).not.toHaveBeenCalled(); // still exiting
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS); });
    expect(onExited).toHaveBeenCalledTimes(1);
    show(false);
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("no matchMedia (preference unknown): closes at once", () => {
    render(true);
    render(false);
    expect(dialog()).toBeNull();
  });

  it("Escape and the backdrop close it, unless it is busy", () => {
    const onClose = vi.fn();
    render(true, onClose);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    act(() => { (host.querySelector('[data-testid="dialog-backdrop"]') as HTMLElement).click(); });
    expect(onClose).toHaveBeenCalledTimes(2);

    const busy = vi.fn();
    render(true, busy, false);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    act(() => { (host.querySelector('[data-testid="dialog-backdrop"]') as HTMLElement).click(); });
    expect(busy).not.toHaveBeenCalled();
  });

  it("keeps Tab inside the panel while open (review of #280)", () => {
    const behind = document.createElement("button");
    behind.textContent = "Delete (page behind)";
    document.body.appendChild(behind);
    act(() =>
      root.render(
        <Dialog open onClose={() => {}} labelledBy="t">
          <h2 id="t">Delete Vehicle</h2>
          <button type="button" id="first">Cancel</button>
          <button type="button" id="last">Delete</button>
        </Dialog>,
      ),
    );
    const tab = (shiftKey = false) => {
      const ev = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      act(() => { document.dispatchEvent(ev); });
      return ev.defaultPrevented;
    };
    const first = host.querySelector("#first") as HTMLButtonElement;
    const last = host.querySelector("#last") as HTMLButtonElement;

    last.focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(first); // wraps forward
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(last); // wraps backward
    // Between the ends the browser moves focus itself.
    first.focus();
    expect(tab()).toBe(false);
    // Focus that escaped to the page behind is pulled back in.
    behind.focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(first);
    behind.remove();
  });

  it("with two dialogs open, only the topmost reacts to Escape and Tab (review of #280)", () => {
    const outerClose = vi.fn();
    const innerClose = vi.fn();
    const both = (innerOpen: boolean) =>
      act(() =>
        root.render(
          <>
            <Dialog open onClose={outerClose} label="Edit trip">
              <button type="button" id="outer-a">Save</button>
              <button type="button" id="outer-b">Delete</button>
            </Dialog>
            <Dialog open={innerOpen} onClose={innerClose} label="Confirm">
              <button type="button" id="inner-a">Cancel</button>
              <button type="button" id="inner-b">Confirm</button>
            </Dialog>
          </>,
        ),
      );
    const key = (k: string) => act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });

    both(false);
    both(true); // the confirm opens on top of the trip editor
    key("Escape");
    expect(innerClose).toHaveBeenCalledTimes(1);
    expect(outerClose).not.toHaveBeenCalled(); // what was typed in the editor survives

    (host.querySelector("#inner-b") as HTMLButtonElement).focus();
    key("Tab");
    expect(document.activeElement?.id).toBe("inner-a"); // wrapped inside the top dialog only

    both(false); // the confirm closes: the editor is topmost again
    key("Escape");
    expect(outerClose).toHaveBeenCalledTimes(1);
  });

  it("a wrapped Tab lets the browser scroll the target into view (review of #280)", () => {
    act(() =>
      root.render(
        <Dialog open onClose={() => {}} label="Help">
          <button type="button" id="top">Close</button>
          <a href="#keys" id="bottom">Open MyŠkoda API keys</a>
        </Dialog>,
      ),
    );
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    (host.querySelector("#bottom") as HTMLElement).focus();
    focusSpy.mockClear();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); });
    expect(document.activeElement?.id).toBe("top");
    expect(focusSpy).toHaveBeenCalledTimes(1);
    // No { preventScroll: true }: a target scrolled out of a tall panel comes into view.
    expect(focusSpy.mock.calls[0][0]).toBeUndefined();
    focusSpy.mockRestore();
  });

  it("does not trap Tab once closed", () => {
    render(true);
    render(false);
    const ev = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    act(() => { document.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(false);
  });

  it("moves focus into the dialog and back to the opener on close", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    render(true);
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    render(false);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
