import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import { FeedbackProvider, useConfirm, useToast } from "../feedback";
import { DIALOG_EXIT_MS } from "../Dialog";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const realMatchMedia = window.matchMedia;
function stubFullMotion() {
  window.matchMedia = ((query: string) => ({
    matches: !query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

type Api = { toast: ReturnType<typeof useToast>; confirm: ReturnType<typeof useConfirm> };
let api: Api;
function Probe({ onReady }: { onReady: (a: Api) => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  useEffect(() => onReady({ toast, confirm }));
  return null;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  stubFullMotion();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<FeedbackProvider><Probe onReady={(a) => { api = a; }} /></FeedbackProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
});

const toasts = () => Array.from(host.querySelectorAll<HTMLElement>(".iv-toast"));

describe("feedback motion", () => {
  it("a dismissed toast leaves along its entry path, then is removed", () => {
    act(() => api.toast.success("Saved"));
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0].dataset.state).toBe("open");
    act(() => (host.querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement).click());
    expect(toasts()[0].dataset.state).toBe("closed");
    act(() => { vi.advanceTimersByTime(200); });
    expect(toasts()).toHaveLength(0);
  });

  it("dismissing a toast cancels its lifetime timer; nothing stays armed (review of #280)", () => {
    act(() => api.toast.success("Saved"));
    expect(vi.getTimerCount()).toBe(1); // the 4.5 s lifetime
    act(() => (host.querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement).click());
    expect(vi.getTimerCount()).toBe(1); // only the exit now
    act(() => { vi.advanceTimersByTime(200); });
    expect(toasts()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("unmounting the provider clears every pending toast timer (review of #280)", () => {
    act(() => api.toast.info("One"));
    act(() => api.toast.info("Two"));
    act(() => (host.querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement).click());
    expect(vi.getTimerCount()).toBe(2);
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
    root = createRoot(host); // afterEach unmounts again
  });

  it("toasts expire by themselves through the same exit", () => {
    act(() => api.toast.info("Hello"));
    act(() => { vi.advanceTimersByTime(4500); });
    expect(toasts()[0].dataset.state).toBe("closed");
    act(() => { vi.advanceTimersByTime(200); });
    expect(toasts()).toHaveLength(0);
  });

  it("the confirm dialog resolves, keeps its text during the exit, then unmounts", async () => {
    let answer: Promise<boolean> | undefined;
    act(() => { answer = api.confirm({ title: "Delete trip?", confirmText: "Delete", variant: "danger" }); });
    const dialog = () => host.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(dialog()!.textContent).toContain("Delete trip?");
    const confirmBtn = Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Delete")!;
    act(() => confirmBtn.click());
    await expect(answer!).resolves.toBe(true);
    expect(dialog()!.dataset.state).toBe("closed");
    expect(dialog()!.textContent).toContain("Delete trip?");
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS); });
    expect(dialog()).toBeNull();
  });

  it("a confirm opened during the previous one's exit takes over in place (review of #280)", async () => {
    let first: Promise<boolean> | undefined;
    let second: Promise<boolean> | undefined;
    act(() => { first = api.confirm({ title: "Delete trip?" }); });
    const dialog = () => host.querySelector('[role="dialog"]') as HTMLElement | null;
    act(() => (Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Cancel")!).click());
    await expect(first!).resolves.toBe(false);
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS / 2); });
    act(() => { second = api.confirm({ title: "Delete charge?" }); });
    expect(dialog()!.dataset.state).toBe("open");
    expect(dialog()!.textContent).toContain("Delete charge?");
    expect(dialog()!.textContent).not.toContain("Delete trip?");
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS * 2); });
    expect(dialog()).not.toBeNull(); // the late exit timer of the first one does not close it
    act(() => (Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Confirm")!).click());
    await expect(second!).resolves.toBe(true);
  });
});
