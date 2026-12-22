import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import { MyskodaLoginDialog, type MyskodaCredentials } from "../myskoda-login-dialog";
import { DIALOG_EXIT_MS } from "@/components/ui/Dialog";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const realMatchMedia = window.matchMedia;
let host: HTMLDivElement;
let root: Root;
let submitted: MyskodaCredentials[] = [];

/** Same wiring as the settings page: one open flag, close on Cancel/Escape/backdrop. */
function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" id="opener" onClick={() => setOpen(true)}>MyŠkoda login</button>
      <MyskodaLoginDialog open={open} loading={false} onClose={() => setOpen(false)} onSubmit={(c) => submitted.push(c)} />
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  submitted = [];
  // Full motion, so the dialog stays mounted through its exit like in a browser.
  window.matchMedia = ((query: string) => ({
    matches: !query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
});

const dialog = () => host.querySelector('[role="dialog"]') as HTMLElement | null;
const field = (label: string) => dialog()!.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
const button = (text: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const open = () => act(() => (host.querySelector("#opener") as HTMLButtonElement).click());
const fillAll = () => {
  type(field("MyŠkoda email"), "user@example.com");
  type(field("MyŠkoda password"), "synthetic-secret");
  type(field("S-PIN"), "1234");
};
const expectEmptyAfterReopen = () => {
  expect(dialog()).toBeNull();
  expect(host.innerHTML).not.toContain("synthetic-secret");
  open();
  expect(field("MyŠkoda email").value).toBe("");
  expect(field("MyŠkoda password").value).toBe("");
  expect(field("S-PIN").value).toBe("");
};

describe("MyŠkoda login dialog (review of #280: credential retention)", () => {
  it("Cancel: the typed e-mail, password and S-PIN are gone once the dialog has closed", () => {
    open();
    fillAll();
    act(() => button("Cancel").click());
    expect(dialog()!.dataset.state).toBe("closed"); // exit animation still showing the form
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS); });
    expectEmptyAfterReopen();
  });

  it("Escape: same", () => {
    open();
    fillAll();
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    act(() => { vi.advanceTimersByTime(DIALOG_EXIT_MS); });
    expectEmptyAfterReopen();
  });

  it("Re-login passes exactly what was typed", () => {
    open();
    fillAll();
    act(() => button("Re-login").click());
    expect(submitted).toEqual([{ username: "user@example.com", password: "synthetic-secret", spin: "1234" }]);
  });
});

describe("MyŠkoda login dialog: error surfacing (#246)", () => {
  function ErrHarness({ error }: { error: string | null }) {
    return <MyskodaLoginDialog open loading={false} error={error} onClose={() => {}} onSubmit={(c) => submitted.push(c)} />;
  }
  it("shows the error inside the dialog as an alert, not behind it", () => {
    act(() => root.render(<ErrHarness error="MyŠkoda refused the sign-in (HTTP 403)." />));
    const alert = dialog()!.querySelector('[role="alert"]') as HTMLElement;
    expect(alert).not.toBeNull();
    expect(alert.textContent).toContain("refused the sign-in");
  });
  it("renders no alert when there is no error", () => {
    act(() => root.render(<ErrHarness error={null} />));
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
  });
});
