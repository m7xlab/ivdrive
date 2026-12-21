import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import { ProviderCombobox } from "../ProviderCombobox";
import { cleanProviderName, filterProviders, matchingProvider, providerKey, type UserProvider } from "@/lib/providerNames";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROVIDERS: UserProvider[] = [
  { provider_key: "providera", name: "ProviderA", sessions_count: 12, last_used: "2026-12-01T10:00:00Z" },
  { provider_key: "home", name: "Home", sessions_count: 5, last_used: "2026-12-10T10:00:00Z" },
  { provider_key: "providerb", name: "ProviderB", sessions_count: 1, last_used: null },
];

let host: HTMLDivElement;
let root: Root;
let changes: string[];

function Harness({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <form onSubmit={(e) => e.preventDefault()}>
      <label htmlFor="p">Provider</label>
      <ProviderCombobox
        id="p"
        value={value}
        providers={PROVIDERS}
        onChange={(v) => {
          changes.push(v);
          setValue(v);
        }}
      />
    </form>
  );
}

beforeEach(() => {
  changes = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const input = () => host.querySelector<HTMLInputElement>('[role="combobox"]')!;
const listbox = () => host.querySelector<HTMLElement>('[role="listbox"]')!;
const options = () => Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
const optionTexts = () => options().map((o) => o.textContent);

function typeInto(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function key(el: HTMLElement, k: string) {
  const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}

describe("providerNames", () => {
  it("cleans and keys names like the backend", () => {
    expect(cleanProviderName("  Provider \t A ")).toBe("Provider A");
    expect(cleanProviderName("   ")).toBe("");
    // The backend's (Python str.split) whitespace: NEL and the separators U+001C-U+001F collapse,
    // a BOM (U+FEFF) is not whitespace there and is kept (review of #291).
    const ch = (n: number) => String.fromCharCode(n);
    expect(cleanProviderName(`A${ch(0x85)}B${ch(0x1e)}${ch(0x1f)}C${ch(0xa0)}`)).toBe("A B C");
    expect(cleanProviderName(`${ch(0x1c)}${ch(0x85)}`)).toBe("");
    expect(cleanProviderName(`${ch(0xfeff)}A`)).toBe(`${ch(0xfeff)}A`);
    expect(providerKey(" Provider-A ")).toBe("providera");
    expect(matchingProvider("provider a", PROVIDERS)?.name).toBe("ProviderA");
    expect(matchingProvider("ProviderC", PROVIDERS)).toBeNull();
    expect(filterProviders("prov", PROVIDERS).map((p) => p.name)).toEqual(["ProviderA", "ProviderB"]);
  });
});

describe("ProviderCombobox", () => {
  it("is a labelled combobox whose list shows the providers, most used first, with counts", () => {
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().getAttribute("aria-autocomplete")).toBe("list");
    expect(input().getAttribute("aria-controls")).toBe(listbox().id);
    act(() => input().focus());
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(listbox().hidden).toBe(false);
    expect(optionTexts()).toEqual(["ProviderA12 charges", "Home5 charges", "ProviderB1 charge"]);
  });

  it("filters as you type", () => {
    typeInto(input(), "ho");
    expect(optionTexts()).toEqual(["Home5 charges", "Add ‘ho’"]);
    typeInto(input(), "provider");
    expect(optionTexts()).toEqual(["ProviderA12 charges", "ProviderB1 charge", "Add ‘provider’"]);
  });

  it("moves with the arrow keys and picks with Enter, without submitting the form", () => {
    act(() => input().focus());
    key(input(), "ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    key(input(), "ArrowDown");
    key(input(), "ArrowDown");
    key(input(), "ArrowDown");              // wraps to the first
    key(input(), "ArrowUp");                // and back to the last
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[2].id);
    const enter = key(input(), "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(changes.at(-1)).toBe("ProviderB");
    expect(input().value).toBe("ProviderB");
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("Escape closes the list only and does not reach the dialog", () => {
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    act(() => input().focus());
    const esc = key(input(), "Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(outer).not.toHaveBeenCalled();
    document.removeEventListener("keydown", outer);
  });

  it("offers Add 'X' for a new provider and picks it", () => {
    typeInto(input(), "  New   Place ");
    const add = options().at(-1)!;
    expect(add.textContent).toBe("Add ‘New Place’");
    act(() => add.click());
    expect(changes.at(-1)).toBe("New Place");
    expect(input().value).toBe("New Place");
  });

  it("warns when the typed name is a spelling of an existing provider, and can switch to it", () => {
    typeInto(input(), "provider a");
    expect(optionTexts()).toEqual(["ProviderA12 charges"]);      // no Add: it is that provider
    const hint = host.querySelector('[role="status"]')!;
    expect(hint.textContent).toContain("Looks like ProviderA (12 charges).");
    // It promises nothing about saving: an unchanged legacy spelling is kept on save (review of #291).
    expect(hint.textContent).not.toMatch(/saved/i);
    expect(input().getAttribute("aria-describedby")).toBe(hint.querySelector("p")!.id);
    const use = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Use ProviderA")!;
    act(() => use.click());
    expect(input().value).toBe("ProviderA");
    expect(host.querySelector('[role="status"]')!.textContent).toBe("");
  });
});
