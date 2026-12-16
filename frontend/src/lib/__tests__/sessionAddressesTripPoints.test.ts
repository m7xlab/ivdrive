import { describe, expect, it, vi } from "vitest";

import { resolveSessionAddresses, type GeocodeClient } from "../sessionAddresses";

/**
 * Trips builds one point per trip start and destination without filtering, so a reconstructed
 * trip (odometer only, no route) passes explicit null coordinates (review of #272). The resolver
 * itself must skip them without keying, peeking or looking them up, and the rest of the batch must
 * still resolve.
 */
describe("resolveSessionAddresses with trip endpoints that have no position", () => {
  it("skips null coordinates and still resolves the other points", async () => {
    const coordKey = vi.fn((lat: number, lon: number) => `${lat.toFixed(4)},${lon.toFixed(4)}`);
    const peek = vi.fn(() => null);
    const lookup = vi.fn(async () => ({ display_name: "Gedimino pr. 9, Vilnius", retry_after_seconds: null }));
    const geo: GeocodeClient = { coordKey, peek, lookup };
    const tripPoint = (latitude: number | null, longitude: number | null) => ({
      place_name: null,
      place_manual: false,
      latitude,
      longitude,
    });
    const resolved = new Map<string, string>();

    const out = await resolveSessionAddresses(
      [tripPoint(null, null), tripPoint(54.68, null), tripPoint(54.68, 25.28), tripPoint(null, 25.28)],
      resolved,
      new Set(),
      geo,
    );

    expect(out.changed).toBe(true);
    expect(coordKey).toHaveBeenCalledTimes(1);
    expect(coordKey).toHaveBeenCalledWith(54.68, 25.28);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(resolved.get("54.6800,25.2800")).toBe("Gedimino pr. 9, Vilnius");
  });
});
