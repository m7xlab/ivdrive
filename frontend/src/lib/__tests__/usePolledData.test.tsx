import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { isLiveWindow, usePolledData, type PolledData } from "../hooks/use-polled-data";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let last: PolledData<string> = { data: null, loading: true };
const states: PolledData<string>[] = [];

function record(s: PolledData<string>) {
  last = s;
  states.push(s);
}

function Probe({ k, fetcher, live }: { k: string; fetcher: () => Promise<string>; live: boolean }) {
  const result = usePolledData(k, fetcher, live, 1000);
  // Every committed render is recorded, so a loading flash during a refresh would show up here.
  useEffect(() => record(result));
  return null;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  states.length = 0;
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("usePolledData", () => {
  it("loads once, then refreshes in place without going back to loading", async () => {
    let n = 0;
    const fetcher = vi.fn(async () => `v${++n}`);
    act(() => root.render(<Probe k="a" fetcher={fetcher} live />));
    expect(last).toEqual({ data: null, loading: true });
    await tick();
    expect(last).toEqual({ data: "v1", loading: false });
    states.length = 0;
    await tick(1000);
    expect(last).toEqual({ data: "v2", loading: false });
    expect(states.every((s) => !s.loading)).toBe(true);
  });

  it("a failed refresh keeps the data; a failed first load gives null, not loading", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce("ok").mockRejectedValueOnce(new Error("x"));
    act(() => root.render(<Probe k="a" fetcher={fetcher} live />));
    await tick();
    await tick(1000);
    expect(last).toEqual({ data: "ok", loading: false });

    act(() => root.render(<Probe k="b" fetcher={() => Promise.reject(new Error("y"))} live={false} />));
    expect(last.loading).toBe(true);
    await tick();
    expect(last).toEqual({ data: null, loading: false });
  });

  it("a slow refresh that lands after a newer one does not overwrite it (review of #277)", async () => {
    const slow = deferred<string>();
    const fetcher = vi.fn()
      .mockResolvedValueOnce("first")
      .mockReturnValueOnce(slow.promise)   // refresh 1 stalls
      .mockResolvedValueOnce("newest");    // refresh 2 answers at once
    act(() => root.render(<Probe k="a" fetcher={fetcher} live />));
    await tick();
    await tick(1000);   // refresh 1 starts and stalls
    await tick(1000);   // refresh 2 answers
    expect(last).toEqual({ data: "newest", loading: false });
    await act(async () => { slow.resolve("stale"); await vi.advanceTimersByTimeAsync(0); });
    expect(last).toEqual({ data: "newest", loading: false });
  });

  it("a new key shows loading and ignores a late answer for the old key", async () => {
    const old = deferred<string>();
    act(() => root.render(<Probe k="a" fetcher={() => old.promise} live={false} />));
    act(() => root.render(<Probe k="b" fetcher={async () => "b-data"} live={false} />));
    await tick();
    expect(last).toEqual({ data: "b-data", loading: false });
    await act(async () => { old.resolve("a-data"); await vi.advanceTimersByTimeAsync(0); });
    expect(last).toEqual({ data: "b-data", loading: false });
  });

  it("does not poll a closed window", async () => {
    const fetcher = vi.fn(async () => "x");
    act(() => root.render(<Probe k="a" fetcher={fetcher} live={false} />));
    await tick(5000);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("isLiveWindow", () => {
  it("is live when the window ends now or later, or is open", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    expect(isLiveWindow(undefined, now)).toBe(true);
    expect(isLiveWindow("2026-12-17T12:00:00Z", now)).toBe(true);
    expect(isLiveWindow("2026-12-18T00:00:00Z", now)).toBe(true);
    expect(isLiveWindow("2026-12-16T00:00:00Z", now)).toBe(false);
  });
});
