import { describe, expect, it, vi } from "vitest";

import { needsAddress, resolveSessionAddresses, settledPlaceLabel, syncFailedSet, type GeocodeClient } from "../sessionAddresses";

const key = (lat: number, lon: number) => `${lat.toFixed(4)},${lon.toFixed(4)}`;
const at = (lat: number, lon: number) => ({ place_name: null, place_manual: false, latitude: lat, longitude: lon });

function client(lookup: GeocodeClient["lookup"], peek: GeocodeClient["peek"] = () => null): GeocodeClient {
  return { coordKey: key, peek, lookup };
}

describe("needsAddress", () => {
  it("resolves an address only for a session without a place, not set by hand, with a position", () => {
    expect(needsAddress(at(54.68, 25.28))).toBe(true);
    expect(needsAddress({ ...at(54.68, 25.28), place_name: "Home" })).toBe(false);
    expect(needsAddress({ ...at(54.68, 25.28), place_manual: true })).toBe(false);   // manual "Unknown (no tariff)"
    expect(needsAddress({ place_name: null, place_manual: false, latitude: null, longitude: null })).toBe(false);
    expect(needsAddress({})).toBe(false);
  });
});

describe("resolveSessionAddresses", () => {
  it("stores a usable name and asks once per coordinate", async () => {
    const lookup = vi.fn(async () => ({ display_name: "Gedimino pr. 9, Vilnius", retry_after_seconds: null }));
    const resolved = new Map<string, string>();
    const failed = new Set<string>();
    const out = await resolveSessionAddresses([at(54.68, 25.28), at(54.68, 25.28)], resolved, failed, client(lookup));
    expect(out).toEqual({ changed: true, retryMs: 0 });
    expect(resolved.get(key(54.68, 25.28))).toBe("Gedimino pr. 9, Vilnius");
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("never asks for a placed, manual-unknown or position-less session, and uses the cache first", async () => {
    const lookup = vi.fn(async () => ({ display_name: "x" }));
    const peek = vi.fn((lat: number) => (lat === 1 ? "Cached street 1" : null));
    const resolved = new Map<string, string>();
    const out = await resolveSessionAddresses(
      [{ ...at(54.68, 25.28), place_name: "Home" }, { ...at(54.69, 25.29), place_manual: true }, { place_name: null }, at(1, 1)],
      resolved, new Set(), client(lookup, peek),
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(out.changed).toBe(true);
    expect(resolved.get(key(1, 1))).toBe("Cached street 1");
  });

  it("marks a thrown lookup as failed and does not ask again on the next run (review of #268)", async () => {
    const lookup = vi.fn(async () => { throw new Error("geocoder down"); });
    const resolved = new Map<string, string>();
    const failed = new Set<string>();
    const first = await resolveSessionAddresses([at(54.68, 25.28)], resolved, failed, client(lookup));
    expect(first).toEqual({ changed: false, retryMs: 0 });
    expect(failed.has(key(54.68, 25.28))).toBe(true);
    const second = await resolveSessionAddresses([at(54.68, 25.28)], resolved, failed, client(lookup));   // a refetch of the list
    expect(second).toEqual({ changed: false, retryMs: 0 });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("retries only when the server sends an explicit rate limit, and then once per hint", async () => {
    const lookup = vi.fn(async () => ({ display_name: "Location", retry_after_seconds: 8 }));
    const resolved = new Map<string, string>();
    const failed = new Set<string>();
    const out = await resolveSessionAddresses([at(54.68, 25.28), at(54.70, 25.30)], resolved, failed, client(lookup));
    expect(out).toEqual({ changed: false, retryMs: 8000 });
    expect(failed.size).toBe(0);   // a rate-limited coordinate is asked again on the retry run
    const noHint = vi.fn(async () => ({ display_name: "Location", retry_after_seconds: null }));
    const out2 = await resolveSessionAddresses([at(54.68, 25.28)], resolved, failed, client(noHint));
    expect(out2).toEqual({ changed: false, retryMs: 0 });
    expect(failed.has(key(54.68, 25.28))).toBe(true);   // no usable name and no hint: failed, not retried
  });

  it("does not ask a rate-limited coordinate again before the server's deadline, even on a refetch (review of #268)", async () => {
    let clock = 1_000_000;
    const now = () => clock;
    const lookup = vi.fn(async () => ({ display_name: "Location", retry_after_seconds: 8 }));
    const resolved = new Map<string, string>();
    const failed = new Set<string>();
    const deadlines = new Map<string, number>();
    const first = await resolveSessionAddresses([at(54.68, 25.28)], resolved, failed, client(lookup), () => true, deadlines, now);
    expect(first).toEqual({ changed: false, retryMs: 8000 });
    expect(deadlines.get(key(54.68, 25.28))).toBe(1_008_000);

    clock += 3000;   // the list refetched 3 s later: wait the remaining 5 s, no request
    const refetch = await resolveSessionAddresses([at(54.68, 25.28)], resolved, failed, client(lookup), () => true, deadlines, now);
    expect(refetch).toEqual({ changed: false, retryMs: 5000 });
    expect(lookup).toHaveBeenCalledTimes(1);

    clock += 5000;   // deadline passed: asked again, and this time it answers
    const ok = vi.fn(async () => ({ display_name: "Gedimino pr. 9, Vilnius" }));
    const after = await resolveSessionAddresses([at(54.68, 25.28)], resolved, failed, client(ok), () => true, deadlines, now);
    expect(after).toEqual({ changed: true, retryMs: 0 });
    expect(deadlines.has(key(54.68, 25.28))).toBe(false);
    expect(resolved.get(key(54.68, 25.28))).toBe("Gedimino pr. 9, Vilnius");
  });

  it("never shows a cached placeholder and caps an absurd rate-limit hint (review of #268)", async () => {
    const lookup = vi.fn(async () => ({ display_name: "Gedimino pr. 9, Vilnius" }));
    const resolved = new Map<string, string>();
    const out = await resolveSessionAddresses([at(54.68, 25.28)], resolved, new Set(), client(lookup, () => "Location"));
    expect(out.changed).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(1);   // the placeholder from the cache fell through to a real lookup
    expect(resolved.get(key(54.68, 25.28))).toBe("Gedimino pr. 9, Vilnius");

    const hostile = vi.fn(async () => ({ display_name: "Location", retry_after_seconds: 10_000_000 }));
    const deadlines = new Map<string, number>();
    const capped = await resolveSessionAddresses([at(1, 1)], new Map(), new Set(), client(hostile), () => true, deadlines, () => 0);
    expect(capped.retryMs).toBe(2 ** 31 - 1);
    expect(deadlines.get(key(1, 1))).toBe(2 ** 31 - 1);
  });

  it("schedules the next run at the earliest pending deadline, not the latest (review of #268)", async () => {
    let clock = 0;
    const now = () => clock;
    const hints: Record<string, number> = { [key(1, 1)]: 8, [key(2, 2)]: 20 };
    const lookup = vi.fn(async (lat: number, lon: number) => ({ display_name: "Location", retry_after_seconds: hints[key(lat, lon)] }));
    const deadlines = new Map<string, number>();
    const first = await resolveSessionAddresses([at(2, 2), at(1, 1)], new Map(), new Set(), client(lookup), () => true, deadlines, now);
    expect(first.retryMs).toBe(8000);   // the 8 s coordinate is not held back by the 20 s one
    clock = 8000;
    const ok = vi.fn(async () => ({ display_name: "Gedimino pr. 9, Vilnius" }));
    const resolved = new Map<string, string>();
    const second = await resolveSessionAddresses([at(2, 2), at(1, 1)], resolved, new Set(), client(ok), () => true, deadlines, now);
    expect(resolved.has(key(1, 1))).toBe(true);
    expect(resolved.has(key(2, 2))).toBe(false);
    expect(second.retryMs).toBe(12000);   // the 20 s coordinate still has 12 s to wait
  });

  it("stops when the list unmounts", async () => {
    const lookup = vi.fn(async () => ({ display_name: "x" }));
    const out = await resolveSessionAddresses([at(1, 1), at(2, 2)], new Map(), new Set(), client(lookup), () => false);
    expect(out).toEqual({ changed: false, retryMs: 0 });
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("settledPlaceLabel (review of #271)", () => {
  it("settles a failed lookup on the fallback instead of resolving forever", async () => {
    const lookup = vi.fn(async () => { throw new Error("geocoder down"); });
    const failed = new Set<string>();
    await resolveSessionAddresses([at(54.68, 25.28)], new Map(), failed, client(lookup));
    const k = key(54.68, 25.28);
    expect(settledPlaceLabel(undefined, failed.has(k))).toBe("Unknown place");
    expect(settledPlaceLabel(undefined, failed.has(k), "Charging stop")).toBe("Charging stop");
  });

  it("is null while pending and the name once resolved", () => {
    expect(settledPlaceLabel(undefined, false)).toBeNull();
    expect(settledPlaceLabel("Gedimino pr. 9", true)).toBe("Gedimino pr. 9");
  });
});

describe("syncFailedSet (review of #271)", () => {
  it("learns a failure written by a cancelled run even when the next run adds none", () => {
    const ref = new Set<string>(["a"]);          // the cancelled run wrote "a" and never mirrored it
    const state = new Set<string>();
    const next = syncFailedSet(state, ref);       // the next run finds nothing new: size unchanged since it started
    expect(next.has("a")).toBe(true);
    expect(next).not.toBe(state);
  });

  it("keeps the same object when nothing changed (no re-render)", () => {
    const state = new Set(["a", "b"]);
    expect(syncFailedSet(state, new Set(["b", "a"]))).toBe(state);
  });
});
