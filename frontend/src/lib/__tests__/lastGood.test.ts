import { describe, expect, it } from "vitest";

import { keepLastGood, type LastGoodSlot } from "../lastGood";

describe("keepLastGood (review of #277)", () => {
  it("a failed refresh keeps the previous answer for the same view", async () => {
    const slot: LastGoodSlot<string> = { key: null, value: null };
    expect(await keepLastGood(Promise.resolve("econ-1"), slot, "week")).toBe("econ-1");
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "week")).toBe("econ-1");
  });

  it("a failure on a first load, or after the view changed, is null, never another period's data", async () => {
    const slot: LastGoodSlot<string> = { key: null, value: null };
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "week")).toBeNull();
    await keepLastGood(Promise.resolve("econ-week"), slot, "week");
    expect(await keepLastGood(Promise.reject(new Error("502")), slot, "month")).toBeNull();
  });
});
